import { describe, expect, it } from 'vitest';
import {
  NO_OUTPUT,
  action,
  final,
  guard,
  immediate,
  output,
  reduce,
  state,
  transduce,
  transition,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import {
  computed,
  effect,
  interpret,
  signal,
  untrack,
} from '@signal-fsm/signals';
import {
  NO_OUTPUT as MINIMAL_NO_OUTPUT,
  createMachine as createMinimalMachine,
  interpret as interpretMinimal,
  output as minimalOutput,
  reduce as minimalReduce,
  state as minimalState,
  transduce as minimalTransduce,
  transition as minimalTransition,
} from '@signal-fsm/minimal';
import { createInterpreter } from '@signal-fsm/core/adapter';
import { toSvelteStore } from '@signal-fsm/svelte';

describe('Transducer outputs & send() return values', () => {
  it('returns NO_OUTPUT on transitions without output/transduce and null when no transition fires', () => {
    const machine = createMachine({
      idle: state(
        transition('GO', 'active', guard<{ allow: boolean }>((c) => c.allow)),
      ),
      active: final(),
    }, { allow: false });

    const svc = interpret(machine);
    expect(svc.outputs()).toBe(NO_OUTPUT);

    // Blocked by guard -> null
    expect(svc.send('GO')).toBeNull();
    // Unhandled event -> null
    expect(svc.send('UNKNOWN' as never)).toBeNull();
    expect(svc.outputs()).toBe(NO_OUTPUT);

    const svc2 = interpret(machine, { initialContext: { allow: true } });
    const res = svc2.send('GO');
    expect(res).toBe(NO_OUTPUT);
    expect(res).toEqual([]);
  });

  it('evaluates output() and transduce() in declaration order alongside reduce() and action()', () => {
    const log: string[] = [];
    const machine = createMachine(
      {
        idle: state(
          transition(
            'RUN',
            'done',
            reduce<{ count: number }>((c) => ({ count: c.count + 1 })),
            output<{ count: number }>((c: { count: number }) => `out1:${c.count}`),
            action<{ count: number }>((c) => {
              log.push(`action:${c.count}`);
              return 'ignored-action-return';
            }),
            transduce<{ count: number }, { delta: number }, string>((c, ev) => ({
              context: { count: c.count + ev.delta },
              outputs: [`out2:${c.count + ev.delta}`, 'out3'],
            })),
            output('static-out'),
          ),
        ),
        done: final(),
      },
      () => ({ count: 1 }),
    );

    const svc = interpret(machine);
    const observed: string[][] = [];
    const stop = effect(() => {
      observed.push([...svc.outputs()]);
    });

    const emitted = svc.send('RUN', { delta: 5 });

    expect(emitted).toEqual(['out1:2', 'out2:7', 'out3', 'static-out']);
    expect(svc.context()).toEqual({ count: 7 });
    expect(svc.outputs()).toEqual(['out1:2', 'out2:7', 'out3', 'static-out']);
    expect(log).toEqual(['action:2']);
    expect(observed).toEqual([[], ['out1:2', 'out2:7', 'out3', 'static-out']]);
    stop();
  });

  it('concatenates outputs across synchronous immediate and child done hops', () => {
    const child = createMachine({
      start: state(immediate('finish', output('child-imm'))),
      finish: final(),
    });

    const parent = createMachine({
      idle: state(
        transition('START', 'step1', output('t1')),
      ),
      step1: state(
        immediate('runningChild', output('imm1')),
      ),
      runningChild: invoke(
        child,
        transition('done', 'settled', output('parent-done')),
      ),
      settled: final(),
    });

    const svc = interpret(parent);
    const emitted = svc.send('START');

    expect(svc.current()).toBe('settled');
    expect(emitted).toEqual(['t1', 'imm1', 'parent-done']);
    expect(svc.outputs()).toEqual(['t1', 'imm1', 'parent-done']);
  });

  it('exposes outputs in subscribe() snapshots', () => {
    const machine = createMachine({
      a: state(transition('NEXT', 'b', output('hello'))),
      b: final(),
    });

    const svc = interpret(machine);
    const snaps: Array<{ current: string; outputs: readonly unknown[] }> = [];
    const unsub = toSvelteStore(svc).subscribe((s) => {
      snaps.push({ current: s.current, outputs: s.outputs });
    });

    svc.send('NEXT');
    unsub();

    expect(snaps).toEqual([
      { current: 'a', outputs: [] },
      { current: 'b', outputs: ['hello'] },
    ]);
  });

  it('supports outputs in minimal and adapter interpreters identically', () => {
    const minMachine = createMinimalMachine('idle', {
      idle: minimalState(
        minimalTransition(
          'INC',
          'done',
          minimalReduce<{ n: number }>((c) => ({ n: c.n + 1 })),
          minimalOutput<{ n: number }>((c: { n: number }) => `min:${c.n}`),
          minimalTransduce<{ n: number }>((c) => ({
            context: { n: c.n * 10 },
            outputs: `tr:${c.n * 10}`,
          })),
        ),
      ),
      done: final(),
    }, () => ({ n: 2 }));

    const minSvc = interpretMinimal(minMachine);
    expect(minSvc.outputs()).toBe(MINIMAL_NO_OUTPUT);
    expect(minSvc.send('NOPE' as never)).toBeNull();
    expect(minSvc.send('INC')).toEqual(['min:3', 'tr:30']);
    expect(minSvc.outputs()).toEqual(['min:3', 'tr:30']);
    expect(minSvc.context()).toEqual({ n: 30 });

    const interpretAdapter = createInterpreter({
      signal: <T>(v: T) => {
        const s = signal(v);
        return { get: () => s(), peek: () => s.peek(), set: (n: T) => s(n) };
      },
      computed: <T>(fn: () => T) => {
        const c = computed(fn);
        return { get: () => c(), peek: () => c.peek() };
      },
      effect,
      batch: (fn) => fn(),
      untrack,
    });

    const adpSvc = interpretAdapter(minMachine);
    expect(adpSvc.outputs()).toBe(NO_OUTPUT);
    expect(adpSvc.send('INC')).toEqual(['min:3', 'tr:30']);
    expect(adpSvc.outputs()).toEqual(['min:3', 'tr:30']);
  });

  it('preserves falsy transducer outputs (0, false, "", null) while skipping undefined', () => {
    const machine = createMachine({
      idle: state(
        transition(
          'EMIT',
          'idle',
          transduce((c) => ({ context: c, outputs: 0 })),
          transduce((c) => ({ context: c, outputs: false })),
          transduce((c) => ({ context: c, outputs: '' })),
          transduce((c) => ({ context: c, outputs: null })),
          transduce((c) => ({ context: c, outputs: undefined })),
        ),
      ),
    });

    const svc = interpret(machine);
    const emitted = svc.send('EMIT');

    expect(emitted).toEqual([0, false, '', null]);
    expect(svc.outputs()).toEqual([0, false, '', null]);
  });
});

