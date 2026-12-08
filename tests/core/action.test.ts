import { describe, expect, it } from 'vitest';
import {
  action,
  final,
  reduce,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine } from '@signal-fsm/core/compat';
import { effect, interpret, signal } from '@signal-fsm/signals';

describe('Action', () => {
  it('Can be used to do side-effects without changing context reference', () => {
    let count = 0;
    const orig = { ok: true };
    const machine = createMachine(
      {
        one: state(transition('ping', 'two', action(() => count++))),
        two: final(),
      },
      () => orig,
    );

    const service = interpret(machine);
    service.send('ping');

    expect(service.context()).toBe(orig);
    expect(count).toBe(1);
  });

  it('Discards the return value', () => {
    const orig = { ok: true };
    const machine = createMachine(
      {
        one: state(transition('ping', 'two', action(() => -1))),
        two: final(),
      },
      () => orig,
    );

    const service = interpret(machine);
    service.send('ping');

    expect(service.context()).toBe(orig);
  });

  it('Mutates external and context-embedded signals atomically inside batch()', () => {
    const externalLog = signal<string[]>([]);
    const countSignal = signal(0);

    const machine = createMachine(
      {
        idle: state(
          transition(
            'BUMP',
            'active',
            action<{ count: typeof countSignal }>((ctx) => {
              ctx.count(ctx.count() + 1);
              externalLog([...externalLog(), 'bumped']);
            }),
            reduce((ctx) => ({ ...ctx, label: 'updated' })),
          ),
        ),
        active: final(),
      },
      () => ({ count: countSignal, label: 'init' }),
    );

    const service = interpret(machine);
    const observations: Array<{ state: string; count: number; label: string; logLen: number }> = [];

    const stop = effect(() => {
      observations.push({
        state: service.current(),
        count: service.context().count(),
        label: service.context().label,
        logLen: externalLog().length,
      });
    });

    service.send('BUMP');

    // Effect observed initial state and ONE atomic post-transition state (no intermediate tear)
    expect(observations).toEqual([
      { state: 'idle', count: 0, label: 'init', logLen: 0 },
      { state: 'active', count: 1, label: 'updated', logLen: 1 },
    ]);
    stop();
  });
});
