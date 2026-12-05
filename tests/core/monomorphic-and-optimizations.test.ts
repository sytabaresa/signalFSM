import { describe, expect, it } from 'vitest';
import {
  action,
  batch,
  computed,
  createMachine,
  effect,
  final,
  guard,
  immediate,
  interpret,
  invoke,
  reduce,
  signal,
  state,
  transition,
  watch,
  type WritableSignal,
} from '../../src/index.js';
import {
  createMachine as createMinimalMachine,
  interpret as interpretMinimal,
  isMachine,
  state as minimalState,
  transition as minimalTransition,
} from '../../src/minimal.js';
import { interpret as interpretSignals } from '../../src/interpret.js';
import { watchEvent } from '../../src/machine.js';

describe('Monomorphic invariants & applied optimizations', () => {
  it('Passes raw payload directly in direct send(type, payload) with zero wrapper allocation', () => {
    const received: unknown[] = [];
    const rawPayload = { id: 99, nested: { ok: true } };

    const machine = createMinimalMachine('idle', {
      idle: minimalState(
        minimalTransition(
          'PING',
          'idle',
          action((_ctx, ev) => received.push(ev)),
        ),
      ),
    });

    const svc = interpretMinimal(machine);
    svc.send('PING');
    svc.send('PING', 42);
    svc.send('PING', rawPayload);

    expect(received[0]).toBeUndefined();
    expect(received[1]).toBe(42);
    // Exact object reference preserved (no { type, ...payload } copy)
    expect(received[2]).toBe(rawPayload);
  });

  it('Shares EMPTY array sentinel across plain states (zero unused array allocations)', () => {
    const s1 = minimalState(minimalTransition('A', 'b'));
    const s2 = minimalState(minimalTransition('B', 'a'));
    const s3 = final();

    expect(s1.immediates).toBe(s2.immediates);
    expect(s1.immediates).toBe(s3.immediates);
    expect(s1.watchers).toBe(s2.watchers);
    expect(s1.watchers).toBe(s3.watchers);
    expect(s1.immediates).toHaveLength(0);
    expect(s1.watchers).toHaveLength(0);
  });

  it('Identifies machines via portable _m tag without Symbol.for', () => {
    const m = createMinimalMachine('a', { a: final() });
    expect(isMachine(m)).toBe(true);
    expect((m as unknown as { _m: number })._m).toBe(1);
    expect(Object.getOwnPropertySymbols(m)).toHaveLength(0);
    expect(isMachine({ states: {} })).toBe(false);
    expect(isMachine(null)).toBe(false);
  });

  it('createMachine (minimal) honors explicit initial state even when not first key', () => {
    const m = createMinimalMachine('second', {
      first: minimalState(minimalTransition('GO', 'second')),
      second: minimalState(minimalTransition('GO', 'third')),
      third: final(),
    });

    const svc = interpretMinimal(m);
    expect(svc.current()).toBe('second');
    svc.send('GO');
    expect(svc.current()).toBe('third');
    expect(svc.isFinal()).toBe(true);
  });

  it('watchEvent triggers directly through state transitions table in interpret', () => {
    const trigger = signal(false);
    const m = createMinimalMachine('waiting', {
      waiting: minimalState(
        watchEvent(() => trigger(), 'GO'),
        minimalTransition('GO', 'done'),
      ),
      done: final(),
    });

    const svc = interpretSignals(m);
    expect(svc.current()).toBe('waiting');
    trigger(true);
    expect(svc.current()).toBe('done');
    svc.dispose();
  });

  it('Preserves raw context containing { event } key via InterpretOptions', () => {
    const m = createMinimalMachine(
      'idle',
      { idle: final() },
      (initial: { event: string }) => ({ event: initial.event }),
    );

    const svc = interpretMinimal(m, {
      initialContext: { event: 'user-payload-not-option' },
    });
    expect(svc.context()).toEqual({ event: 'user-payload-not-option' });
  });
});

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
          (ctx) =>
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

describe('Monomorphic source diagnostics', () => {
  it('Core minimal and signal functions contain zero Set, Symbol.for, or AbortController references', () => {
    const sources = [
      interpretMinimal.toString(),
      createMinimalMachine.toString(),
      minimalState.toString(),
      signal.toString(),
      effect.toString(),
      computed.toString(),
    ].join('\n');

    expect(sources).not.toMatch(/\bnew Set\b/);
    expect(sources).not.toContain('Symbol.for');
    expect(sources).not.toContain('AbortController');
  });
});
