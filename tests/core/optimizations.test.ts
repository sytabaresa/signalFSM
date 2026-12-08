import { describe, expect, it } from 'vitest';
import {
  action,
  final,
  guard,
  immediate,
  reduce,
  state,
  transition,
  watch,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import {
  batch,
  computed,
  effect,
  interpret,
  signal,
  type WritableSignal,
} from '@signal-fsm/signals';

describe('Zero-Set micro-signals: dynamic unlinking, re-entrant flush, and deep diamonds', () => {
  it('Dynamically unlinks stale branch dependencies via swap-pop without Set', () => {
    const flag = signal(true);
    const a = signal(1);
    const b = signal(100);

    let runs = 0;
    const seen: number[] = [];
    const stop = effect(() => {
      runs++;
      seen.push(flag() ? a() : b());
    });

    expect(seen).toEqual([1]);
    a(2);
    expect(seen).toEqual([1, 2]);
    expect(runs).toBe(2);

    // Switch branch to `b` -> `a` must be unlinked
    flag(false);
    expect(seen).toEqual([1, 2, 100]);
    expect(runs).toBe(3);

    a(3);
    a(4);
    expect(runs).toBe(3); // `a` no longer triggers effect

    b(200);
    expect(seen).toEqual([1, 2, 100, 200]);
    expect(runs).toBe(4);
    stop();
  });

  it('Handles re-entrant signal writes inside effect flush and return-only cleanups', () => {
    const source = signal(0);
    const derived = signal(0);
    const log: string[] = [];

    const stop1 = effect(() => {
      const v = source();
      derived(v * 10);
      return () => log.push(`clean1:${v}`);
    });

    const stop2 = effect(() => {
      log.push(`derived:${derived()}`);
    });

    expect(log).toEqual(['derived:0']);

    source(1);
    expect(log).toEqual(['derived:0', 'clean1:0', 'derived:10']);

    stop1();
    stop2();
    expect(log).toEqual(['derived:0', 'clean1:0', 'derived:10', 'clean1:1']);
  });

  it('Resolves multi-layer diamond DAGs glitch-free', () => {
    const a = signal(1);
    const b = computed(() => a() + 1);
    const c = computed(() => a() * 2);
    const d = computed(() => b() + c());
    const e = computed(() => b() * c());
    const root = computed(() => d() + e());

    const snapshots: number[] = [];
    const stop = effect(() => {
      snapshots.push(root());
    });

    expect(snapshots).toEqual([8]); // a=1 -> b=2,c=2 -> d=4,e=4 -> root=8

    a(3); // b=4,c=6 -> d=10,e=24 -> root=34
    expect(snapshots).toEqual([8, 34]);

    batch(() => {
      a(4);
      a(5); // b=6,c=10 -> d=16,e=60 -> root=76
    });
    expect(snapshots).toEqual([8, 34, 76]);
    stop();
  });
});

describe('Complex structs & nested stateful compositions', () => {
  interface OrderItem {
    sku: string;
    qty: number;
    price: number;
  }

  interface ComplexOrderCtx {
    orderId: string;
    items: OrderItem[];
    tags: Map<string, string>;
    metrics: {
      attempts: number;
      auditLog: string[];
    };
    liveDiscount: WritableSignal<number>;
  }

  it('Handles deeply structured context, interleaved steps, inline watch, and nested child machines', () => {
    const discount = signal(0);
    const paymentChild = createMachine(
      {
        authorizing: state(
          immediate('captured', action((ctx: { trace: string[] }) => ctx.trace.push('child:captured'))),
        ),
        captured: final(),
      },
      (init: { trace: string[] }) => ({ trace: init.trace }),
    );

    const orderMachine = createMachine(
      {
        draft: state(
          watch(
            (ctx) => ctx.liveDiscount() > 0.5,
            'flagged',
            reduce((ctx) => ({
              ...ctx,
              metrics: { ...ctx.metrics, auditLog: [...ctx.metrics.auditLog, 'high-discount'] },
            })),
          ),
          transition(
            'ADD_ITEM',
            'draft',
            guard((ctx, ev: { item: OrderItem }) => ev.item.qty > 0),
            reduce((ctx, ev: { item: OrderItem }) => ({
              ...ctx,
              items: [...ctx.items, ev.item],
            })),
            action((ctx, ev: { item: OrderItem }) => {
              ctx.tags.set(ev.item.sku, 'added');
              ctx.metrics.auditLog.push(`add:${ev.item.sku}`);
            }),
          ),
          transition(
            'NOOP_AUDIT',
            'draft',
            action((ctx) => {
              ctx.metrics.attempts += 1;
            }),
          ),
          transition(
            'SUBMIT',
            'paying',
            guard((ctx) => ctx.items.length > 0),
          ),
        ),
        paying: invoke(
          (ctx: ComplexOrderCtx) =>
            createMachine(
              paymentChild.states,
              () => ({ trace: ctx.metrics.auditLog }),
            ),
          transition(
            'done',
            'confirmed',
            reduce((ctx, ev: { data: { trace: string[] } }) => ({
              ...ctx,
              metrics: { ...ctx.metrics, auditLog: ev.data.trace },
            })),
          ),
        ),
        confirmed: final(),
        flagged: final(),
      },
      (): ComplexOrderCtx => ({
        orderId: 'ORD-1',
        items: [],
        tags: new Map(),
        metrics: { attempts: 0, auditLog: [] },
        liveDiscount: discount,
      }),
    );

    const svc = interpret(orderMachine);
    const initialCtx = svc.context();

    // Action-only transition preserves exact context reference
    svc.send('NOOP_AUDIT');
    expect(svc.context()).toBe(initialCtx);
    expect(svc.context().metrics.attempts).toBe(1);

    // Guard blocks invalid qty
    svc.send('ADD_ITEM', { item: { sku: 'BAD', qty: 0, price: 10 } });
    expect(svc.context().items).toHaveLength(0);

    // Valid item runs reduce -> action in order
    svc.send('ADD_ITEM', { item: { sku: 'SKU-1', qty: 2, price: 25 } });
    expect(svc.context().items).toHaveLength(1);
    expect(svc.context().tags.get('SKU-1')).toBe('added');
    expect(svc.context().metrics.auditLog).toEqual(['add:SKU-1']);

    // Child machine executes immediate -> final synchronously on SUBMIT
    svc.send('SUBMIT');
    expect(svc.current()).toBe('confirmed');
    expect(svc.isFinal()).toBe(true);
    expect(svc.context().metrics.auditLog).toEqual(['add:SKU-1', 'child:captured']);

    // Also verify inline watch on a fresh instance
    const svc2 = interpret(orderMachine);
    discount(0.6);
    expect(svc2.current()).toBe('flagged');
    expect(svc2.context().metrics.auditLog).toEqual(['high-discount']);
  });
});

