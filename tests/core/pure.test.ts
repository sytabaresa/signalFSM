import { describe, expect, it, vi } from 'vitest';
import {
  NO_OUTPUT,
  action,
  createMachine,
  createPureMachine,
  final,
  guard,
  immediate,
  initialSnapshot,
  interpret,
  interpretPure,
  invoke,
  output,
  reduce,
  state,
  transduce,
  transition,
  transitionStep,
  type SignalAdapter,
} from '../../src/index.js';

describe('Pure / Stateless Machine Interface', () => {
  it('initialSnapshot and transitionStep are referentially transparent and never mutate inputs', () => {
    const counter = createMachine(
      'idle',
      {
        idle: state(
          transition(
            'ADD',
            'active',
            guard((_ctx, n: number) => n > 0),
            reduce((ctx, n: number) => ({ count: ctx.count + n })),
            output((ctx) => ({ type: 'ADDED', total: ctx.count })),
          ),
        ),
        active: state(
          transition(
            'ADD',
            'active',
            reduce((ctx, n: number) => ({ count: ctx.count + n })),
          ),
          transition('FINISH', 'done', output('FINISHED')),
        ),
        done: final(),
      },
      { count: 0 },
    );

    const s0 = initialSnapshot(counter);
    expect(s0.transitioned).toBe(true);
    expect(s0.state).toEqual({ current: 'idle', context: { count: 0 }, isFinal: false });
    expect(s0.outputs).toBe(NO_OUTPUT);

    // Blocked guard -> returns null outputs and exact previous snapshot
    const blocked = transitionStep(counter, s0.state, 'ADD', 0);
    expect(blocked.transitioned).toBe(false);
    expect(blocked.outputs).toBeNull();
    expect(blocked.state).toBe(s0.state);

    // Valid transition -> produces new snapshot, leaving s0 untouched
    const s1 = transitionStep(counter, s0.state, 'ADD', 5);
    expect(s1.transitioned).toBe(true);
    expect(s1.state).toEqual({ current: 'active', context: { count: 5 }, isFinal: false });
    expect(s1.outputs).toEqual([{ type: 'ADDED', total: 5 }]);
    expect(s0.state.context.count).toBe(0);

    // Deterministic replay from s0.state produces identical result
    const s1Replay = transitionStep(counter, s0.state, 'ADD', 5);
    expect(s1Replay).toEqual(s1);

    // Transition with zero outputs returns shared NO_OUTPUT
    const s2 = transitionStep(counter, s1.state, 'ADD', 3);
    expect(s2.outputs).toBe(NO_OUTPUT);
    expect(s2.state.context.count).toBe(8);

    const s3 = transitionStep(counter, s2.state, 'FINISH');
    expect(s3.state.isFinal).toBe(true);
    expect(s3.outputs).toEqual(['FINISHED']);
  });

  it('interpretPure / createPureMachine supports Kingly compute(event, payload, state | null) convention', () => {
    const machine = createMachine(
      'boot',
      {
        boot: state(immediate('ready', output('BOOTED'))),
        ready: state(
          transition(
            'RUN',
            'done',
            transduce((ctx, step: number) => ({
              context: { value: ctx.value + step },
              outputs: [`RAN:${ctx.value + step}`],
            })),
          ),
        ),
        done: final(),
      },
      { value: 10 },
    );

    const compute = createPureMachine(machine);
    expect(compute.machine).toBe(machine);

    // Passing `null` initializes from `boot` (-> `ready` emitting 'BOOTED') AND runs 'RUN'
    const first = compute('RUN', 5, null);
    expect(first.transitioned).toBe(true);
    expect(first.state).toEqual({ current: 'done', context: { value: 15 }, isFinal: true });
    expect(first.outputs).toEqual(['BOOTED', 'RAN:15']);

    // Explicit .initial() + .step() separation
    const init = compute.initial({ value: 20 });
    expect(init.state.current).toBe('ready');
    expect(init.outputs).toEqual(['BOOTED']);

    const next = compute.step(init.state, 'RUN', 7);
    expect(next.state.context.value).toBe(27);
    expect(next.outputs).toEqual(['RAN:27']);
  });

  it('Skips imperative action() in pure mode by default, unless { runActions: true }', () => {
    const spy = vi.fn();
    const machine = createMachine('a', {
      a: state(transition('GO', 'b', action(spy), output('PURE_OUT'))),
      b: final(),
    });

    const strictPure = interpretPure(machine);
    const res1 = strictPure('GO', undefined, null);
    expect(res1.outputs).toEqual(['PURE_OUT']);
    expect(spy).not.toHaveBeenCalled();

    const optInPure = interpretPure(machine, { runActions: true });
    optInPure('GO', undefined, null);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('Steps static nested invoke(childMachine) and synchronous done chains purely', () => {
    const child = createMachine(
      'c1',
      {
        c1: state(
          transition(
            'NEXT',
            'c2',
            reduce((ctx: { step: number }) => ({ step: ctx.step + 1 })),
            output('CHILD_STEP'),
          ),
        ),
        c2: state(transition('COMPLETE', 'cDone', output('CHILD_DONE'))),
        cDone: final(),
      },
      (init: { step?: number }) => ({ step: init?.step ?? 1 }),
    );

    const parent = createMachine(
      'idle',
      {
        idle: state(transition('START', 'working', output('PARENT_START'))),
        working: invoke(
          child,
          transition(
            'done',
            'finished',
            reduce((_ctx, ev: { data: { step: number } }) => ({ totalSteps: ev.data.step })),
            output('PARENT_DONE'),
          ),
        ),
        finished: final(),
      },
      { totalSteps: 0 },
    );

    const pure = interpretPure(parent);
    const s0 = pure.initial();
    const s1 = pure.step(s0.state, 'START');
    expect(s1.state.current).toBe('working');
    expect(s1.state.child?.current).toBe('c1');
    expect(s1.outputs).toEqual(['PARENT_START']);

    // Delegate child event purely without mutating s1
    const s2 = pure.step(s1.state as any, 'NEXT' as any);
    expect(s1.state.child?.current).toBe('c1');
    expect(s2.state.child?.current).toBe('c2');
    expect(s2.outputs).toEqual(['CHILD_STEP']);

    // Child reaches final -> parent synchronously transitions via 'done'
    const s3 = pure.step(s2.state as any, 'COMPLETE' as any);
    expect(s3.state.current).toBe('finished');
    expect(s3.state.child).toBeUndefined();
    expect(s3.state.isFinal).toBe(true);
    expect(s3.state.context.totalSteps).toBe(2);
    expect(s3.outputs).toEqual(['CHILD_DONE', 'PARENT_DONE']);
  });

  it('Supports catchErrors: true in pure mode (Kingly error-as-value style)', () => {
    const faulty = createMachine('idle', {
      idle: state(
        transition(
          'BOOM',
          'done',
          reduce<Record<string, unknown>>(() => {
            throw new Error('reducer exploded');
          }),
        ),
      ),
      done: final(),
    });

    const safePure = interpretPure(faulty, { catchErrors: true });
    const init = safePure.initial();
    const res = safePure.step(init.state, 'BOOM');

    expect(res.transitioned).toBe(false);
    expect(res.outputs).toBeNull();
    expect(res.state).toBe(init.state);
    expect(res.error).toBeInstanceOf(Error);
    expect(res.error?.message).toContain('reducer exploded');
  });

  it('Polymorphic interpret() adapts across pure, minimal, and custom adapter scenarios', () => {
    const m = createMachine(
      'idle',
      {
        idle: state(
          transition(
            'GO',
            'done',
            reduce((c) => ({ n: c.n + 1 })),
            output('OK'),
          ),
        ),
        done: final(),
      },
      { n: 0 },
    );

    // 1. mode: 'pure'
    const pureFn = interpret(m, { mode: 'pure' });
    const pRes = pureFn('GO', undefined, null);
    expect(pRes.state.current).toBe('done');
    expect(pRes.outputs).toEqual(['OK']);

    // 2. mode: 'minimal'
    const minChanges: string[] = [];
    const minSvc = interpret(m, {
      mode: 'minimal',
      onChange: (s) => minChanges.push(s.current()),
    });
    expect('subscribe' in minSvc).toBe(false);
    expect(minSvc.send('GO')).toEqual(['OK']);
    expect(minChanges).toEqual(['done']);

    // 3. custom SignalAdapter
    const customAdapter: SignalAdapter = {
      signal<U>(initial: U) {
        let v: U = initial;
        return {
          get: () => v,
          peek: () => v,
          set: (next: U) => {
            v = next;
          },
        };
      },
      computed<T>(fn: () => T) {
        return { get: fn, peek: fn };
      },
      effect(fn) {
        const clean = fn();
        return typeof clean === 'function' ? clean : () => {};
      },
      batch: (fn) => fn(),
      untrack: (fn) => fn(),
    };
    const adpSvc = interpret(m, { adapter: customAdapter });
    expect(adpSvc.send('GO')).toEqual(['OK']);
    expect(adpSvc.current()).toBe('done');
    expect(adpSvc.outputs()).toEqual(['OK']);
  });
});

