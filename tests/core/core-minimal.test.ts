import { describe, expect, it, vi } from 'vitest';
import {
  action,
  createMachine,
  final,
  guard,
  immediate,
  interpret,
  invokeFn,
  invokeMachine,
  reduce,
  state,
  transition,
} from '../../src/minimal.js';

describe('signal-fsm/minimal (strict zero-signal core)', () => {
  it('Handles transitions, guards, reducers, actions, and onChange callbacks', () => {
    const sideEffects: number[] = [];
    const machine = createMachine(
      'idle',
      {
        idle: state(
          transition(
            'INC',
            'active',
            guard((_ctx, ev?: { step?: number }) => (ev?.step ?? 1) > 0),
            reduce((ctx, ev?: { step?: number }) => ({ count: ctx.count + (ev?.step ?? 1) })),
            action((ctx) => sideEffects.push(ctx.count)),
          ),
        ),
        active: state(
          transition('DONE', 'finished'),
          transition('RESET', 'idle', reduce(() => ({ count: 0 }))),
        ),
        finished: final(),
      },
      () => ({ count: 0 }),
    );

    const onChange = vi.fn();
    const svc = interpret(machine, { onChange });

    expect(svc.current()).toBe('idle');
    expect(svc.context()).toEqual({ count: 0 });
    expect(svc.matches('idle')).toBe(true);
    expect(svc.isFinal()).toBe(false);

    svc.send('INC', { step: 0 }); // blocked by guard
    expect(svc.current()).toBe('idle');
    expect(onChange).not.toHaveBeenCalled();

    svc.send('INC', { step: 3 });
    expect(svc.current()).toBe('active');
    expect(svc.context()).toEqual({ count: 3 });
    expect(sideEffects).toEqual([3]);
    expect(onChange).toHaveBeenCalledTimes(1);

    svc.send('DONE');
    expect(svc.current()).toBe('finished');
    expect(svc.isFinal()).toBe(true);
  });

  it('Evaluates synchronous immediate chains without intermediate glitches', () => {
    const seen: string[] = [];
    const machine = createMachine('start', {
      start: state(transition('GO', 'hop1')),
      hop1: state(immediate('hop2')),
      hop2: state(immediate('end')),
      end: final(),
    });

    const svc = interpret(machine, { onChange: (s) => seen.push(s.current()) });
    svc.send('GO');

    expect(svc.current()).toBe('end');
    expect(svc.isFinal()).toBe(true);
    expect(seen).toEqual(['end']);
  });

  it('Handles async Promise invokeFn and stale-epoch cancellation', async () => {
    const machine = createMachine(
      'idle',
      {
        idle: state(transition('FETCH', 'loading')),
        loading: invokeFn(
          () => Promise.resolve(42),
          transition(
            'done',
            'loaded',
            reduce((_ctx, ev: { data: number }) => ({ value: ev.data })),
          ),
          transition('CANCEL', 'idle'),
        ),
        loaded: final(),
      },
      () => ({ value: 0 }),
    );

    const svc = interpret(machine);
    svc.send('FETCH');
    svc.send('CANCEL'); // Leaves loading before Promise settles
    await Promise.resolve();
    expect(svc.current()).toBe('idle');
    expect(svc.context().value).toBe(0);

    svc.send('FETCH');
    await Promise.resolve();
    expect(svc.current()).toBe('loaded');
    expect(svc.context().value).toBe(42);
  });

  it('Handles nested child machines via invokeMachine and dispose()', () => {
    const child = createMachine('step1', {
      step1: state(transition('NEXT', 'done')),
      done: final(),
    });
    const parent = createMachine('idle', {
      idle: state(transition('START', 'running')),
      running: invokeMachine(child, transition('done', 'complete')),
      complete: final(),
    });

    const svc = interpret(parent);
    svc.send('START');
    expect(svc.current()).toBe('running');
    expect(svc.child()?.current()).toBe('step1');

    svc.child()?.send('NEXT');
    expect(svc.child()).toBeUndefined();
    expect(svc.current()).toBe('complete');

    svc.dispose();
    expect(svc.isDisposed).toBe(true);
  });

  it('Delegates unhandled parent events to active child machine', () => {
    const child = createMachine('step1', {
      step1: state(transition('NEXT', 'done')),
      done: final(),
    });
    const parent = createMachine('idle', {
      idle: state(transition('START', 'running')),
      running: invokeMachine(child, transition('done', 'complete')),
      complete: final(),
    });

    const svc = interpret(parent);
    svc.send('START');
    expect(svc.current()).toBe('running');
    expect(svc.child()?.current()).toBe('step1');

    (svc.send as (ev: string) => void)('NEXT');
    expect(svc.child()).toBeUndefined();
    expect(svc.current()).toBe('complete');
  });
});
