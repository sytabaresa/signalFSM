import { describe, expect, it, vi } from 'vitest';
import {
  final,
  reduce,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import { effect, interpret } from '@signal-fsm/signals';

describe('States', () => {
  it('Basic state change with onChange and reactive effect', () => {
    const machine = createMachine({
      one: state(transition('ping', 'two')),
      two: state(transition('pong', 'one')),
    });

    const onChange = vi.fn();
    const service = interpret(machine, { onChange });

    const seen: string[] = [];
    const stop = effect(() => {
      seen.push(service.current());
    });

    expect(service.current()).toBe('one');
    expect(service.current.peek()).toBe('one');
    expect(service.matches('one')).toBe(true);

    service.send('ping');
    expect(service.current()).toBe('two');
    expect(service.matches('two')).toBe(true);

    service.send('pong');
    expect(service.current()).toBe('one');

    expect(onChange).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(['one', 'two', 'one']);
    stop();
  });

  it('Data can be passed into the initial context', () => {
    const machine = createMachine(
      {
        one: state(),
      },
      (ev: { foo: string }) => ({ foo: ev.foo }),
    );

    const service = interpret(machine, {
      initialContext: { foo: 'bar' },
    });

    expect(service.context().foo).toBe('bar');
    expect(service.context.peek().foo).toBe('bar');
  });

  it('Supports plain object contextInit cloned per service instance', () => {
    const machine = createMachine(
      {
        one: state(
          transition(
            'inc',
            'one',
            reduce((ctx) => ({ ...ctx, count: ctx.count + 1 })),
          ),
        ),
      },
      { count: 0 },
    );

    const s1 = interpret(machine);
    const s2 = interpret(machine);

    s1.send('inc');
    expect(s1.context().count).toBe(1);
    expect(s2.context().count).toBe(0);
  });

  it('First argument sets the initial state', () => {
    const m1 = createMachine('two', {
      one: state(transition('next', 'two')),
      two: state(transition('next', 'three')),
      three: state(),
    });

    const s1 = interpret(m1);
    expect(s1.current()).toBe('two');
    expect(s1.isFinal()).toBe(false);

    const m2 = createMachine('two', {
      one: state(transition('next', 'two')),
      two: final(),
    });
    const s2 = interpret(m2);
    expect(s2.current()).toBe('two');
    expect(s2.isFinal()).toBe(true);
  });

  it('Child machines receive the event used to invoke them', () => {
    const child = createMachine(
      {
        doneState: final(),
      },
      (_ctx: unknown, ev: { count: number }) => ({ count: ev.count }),
    );

    const parent = createMachine({
      start: state(transition('next', 'next')),
      next: invoke(
        child,
        transition(
          'done',
          'end',
          reduce((ctx, ev: { data: { count: number } }) => ({
            ...ctx,
            ...ev.data,
          })),
        ),
      ),
      end: final(),
    });

    const service = interpret(parent);
    service.send('next', { count: 14 });
    expect(service.context().count).toBe(14);
    expect(service.current()).toBe('end');
  });
});

