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
import { signal } from '@signal-fsm/signals';
import { interpretWasm, loadSignalFsmWasm } from '@signal-fsm/wasm';
import { toSvelteStore } from '@signal-fsm/svelte';

describe('@signal-fsm/wasm (Clang C99 -> Wasm + Browser Full Expansion)', () => {
  it('Lifts 32/64 limit in Wasm multi-word bitmask signal runtime (110 subscribers + batching)', async () => {
    const wasm = await loadSignalFsmWasm();
    const rt = wasm.createSignalRuntime(128);
    expect(rt.wordCount).toBe(4);
    expect(rt.capacity).toBe(128);

    const a = rt.createSignal(1);
    const b = rt.createSignal(10);
    const results = new Array<number>(110).fill(0);
    let runs = 0;

    const stops = Array.from({ length: 110 }, (_, i) =>
      rt.effect(() => {
        results[i] = a.get() + b.get();
        runs++;
      }),
    );

    expect(runs).toBe(110);
    expect(results.every((v) => v === 11)).toBe(true);

    runs = 0;
    rt.batch(() => {
      a.set(5);
      b.set(20);
      expect(runs).toBe(0);
    });

    expect(runs).toBe(110);
    expect(results.every((v) => v === 25)).toBe(true);

    // Dispose subscriber #95 (word 2, bit 31)
    stops[95]!();
    runs = 0;
    a.set(7);
    expect(runs).toBe(109);
    expect(results[95]).toBe(25);
    expect(results[109]).toBe(27);

    stops.forEach((stop, i) => {
      if (i !== 95) stop();
    });
  });

  it('Compiles and runs full Browser FSM (guards, reducers, immediate, watch, AbortController invoke, child)', async () => {
    const wasm = await loadSignalFsmWasm();
    const online = signal(true);
    let aborted = false;

    const childMachine = createMachine({
      step1: state(transition('DONE_STEP', 'done')),
      done: final(),
    });

    const machine = createMachine(
      {
        idle: state(
          watch(() => !online(), 'offline'),
          transition(
            'GO',
            'check',
            guard((_ctx, ev: { n: number }) => ev.n > 0),
            reduce((ctx: { total: number }, ev: { n: number }) => ({ total: ctx.total + ev.n })),
          ),
        ),
        check: state(
          immediate(
            'fetching',
            guard((ctx: { total: number }) => ctx.total >= 10),
            action((ctx: { total: number }) => {
              ctx.total += 1;
            }),
          ),
          transition('NEXT', 'fetching'),
        ),
        fetching: invoke(
          (_ctx, _ev, meta) =>
            new Promise((resolve) => {
              meta.signal.addEventListener('abort', () => {
                aborted = true;
              });
              setTimeout(() => resolve('ok'), 30);
            }),
          transition('CANCEL', 'childState'),
          transition('done', 'done'),
        ),
        childState: invoke(childMachine, transition('done', 'done')),
        offline: final(),
        done: final(),
      },
      { total: 0 },
    );

    const svc = interpretWasm(wasm, machine);
    const seen: string[] = [];
    const unsub = toSvelteStore(svc).subscribe((snap) => seen.push(snap.current));

    expect(svc.current()).toBe('idle');

    // Guard blocks n <= 0
    svc.send('GO', { n: 0 });
    expect(svc.current()).toBe('idle');

    // Fires GO -> check -> immediate -> fetching
    svc.send('GO', { n: 10 });
    expect(svc.current()).toBe('fetching');
    expect(svc.context().total).toBe(11);

    // Cancel fetching -> aborts AbortSignal & enters child machine
    svc.send('CANCEL');
    expect(aborted).toBe(true);
    expect(svc.current()).toBe('childState');

    // Finish child machine -> parent transitions to final 'done'
    svc.child()?.send('DONE_STEP');
    expect(svc.current()).toBe('done');
    expect(svc.isFinal()).toBe(true);
    expect(seen).toEqual(['idle', 'fetching', 'childState', 'done']);

    unsub();
    svc.dispose();

    // Test reactive watch() on a second instance
    const svc2 = interpretWasm(wasm, machine);
    online(false);
    expect(svc2.current()).toBe('offline');
    svc2.dispose();
  });
});

