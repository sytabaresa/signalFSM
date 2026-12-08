import { describe, expect, it } from 'vitest';
import {
  action,
  final,
  reduce,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine } from '@signal-fsm/core/compat';
import { interpret, signal } from '@signal-fsm/signals';

describe('Reduce', () => {
  it('Runs stacked reducers in order', () => {
    const machine = createMachine(
      {
        one: state(
          transition(
            'ping',
            'two',
            reduce((ctx) => ({ ...ctx, one: 1 })),
            reduce((ctx) => ({ ...ctx, two: 2 })),
          ),
        ),
        two: final(),
      },
      () => ({ one: 0, two: 0 }),
    );

    const service = interpret(machine);
    service.send('ping');

    const { one, two } = service.context();
    expect(one).toBe(1);
    expect(two).toBe(2);
  });

  it('If no reducers, the context remains', () => {
    const machine = createMachine(
      {
        one: state(transition('go', 'two')),
        two: final(),
      },
      () => ({ one: 1, two: 2 }),
    );

    const service = interpret(machine);
    service.send('go');
    expect(service.context()).toEqual({ one: 1, two: 2 });
  });

  it('Event is the second argument', () => {
    let seenEvent: unknown;
    const machine = createMachine(
      {
        one: state(
          transition(
            'go',
            'two',
            reduce((ctx, ev) => {
              seenEvent = ev;
              return { ...ctx, worked: true };
            }),
          ),
        ),
        two: final(),
      },
      () => ({ worked: false }),
    );

    const service = interpret(machine);
    service.send('go');
    expect(seenEvent).toBeUndefined();
    expect(service.context().worked).toBe(true);
  });

  it('Supports payload shorthand send(event, payload)', () => {
    const machine = createMachine(
      {
        idle: state(
          transition(
            'ADD',
            'idle',
            reduce((ctx, ev: { amount: number }) => ({
              count: ctx.count + ev.amount,
            })),
          ),
        ),
      },
      { count: 10 },
    );

    const service = interpret(machine);
    service.send('ADD', { amount: 5 });
    expect(service.context().count).toBe(15);
  });

  it('Reducers can read live external signals and interleave with actions in declaration order', () => {
    const taxRate = signal(0.2);
    const trace: string[] = [];

    const machine = createMachine(
      {
        cart: state(
          transition(
            'CHECKOUT',
            'paid',
            reduce((ctx, ev: { subtotal: number }) => {
              trace.push('r1');
              return { ...ctx, total: ev.subtotal * (1 + taxRate()) };
            }),
            action((ctx) => {
              trace.push(`a:${ctx.total}`);
            }),
            reduce((ctx) => {
              trace.push('r2');
              return { ...ctx, finalized: true };
            }),
          ),
        ),
        paid: final(),
      },
      { total: 0, finalized: false },
    );

    const service = interpret(machine);
    service.send('CHECKOUT', { subtotal: 100 });

    expect(trace).toEqual(['r1', 'a:120', 'r2']);
    expect(service.context()).toEqual({ total: 120, finalized: true });
  });
});

