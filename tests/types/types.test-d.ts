import { expectTypeOf } from 'expect-type';
import { describe, expect, it } from 'vitest';
import {
  createMachine,
  final,
  interpret,
  invoke,
  reduce,
  state,
  transition,
  type ContextOf,
  type ReadonlySignal,
  type Service,
  type StateOf,
} from '../../src/index.js';

describe('TypeScript type inference', () => {
  it('send(event) types string and object events strictly', () => {
    const machine = createMachine({
      one: state(transition('go-two', 'two')),
      two: state(transition('go-one', 'one')),
      three: final(),
    });

    type SendParam = Parameters<Service<typeof machine>['send']>[0];
    type StringParams = Extract<SendParam, string>;
    expectTypeOf<StringParams>().toEqualTypeOf<'go-one' | 'go-two'>();

    type ObjectParams = Extract<SendParam, { type: string }>;
    expectTypeOf<ObjectParams['type']>().toEqualTypeOf<'go-one' | 'go-two'>();

    expectTypeOf<StateOf<typeof machine>>().toEqualTypeOf<'one' | 'two' | 'three'>();
  });

  it('infers multiple transitions from one state', () => {
    const machine = createMachine({
      one: state(transition('go-two', 'two'), transition('go-three', 'three')),
      two: state(transition('go-one', 'one')),
      three: final(),
    });

    type SendParam = Parameters<Service<typeof machine>['send']>[0];
    type StringParams = Extract<SendParam, string>;
    expectTypeOf<StringParams>().toEqualTypeOf<'go-one' | 'go-two' | 'go-three'>();

    type ObjectParams = Extract<SendParam, { type: string }>;
    expectTypeOf<ObjectParams['type']>().toEqualTypeOf<'go-one' | 'go-two' | 'go-three'>();
  });

  it('infers context and ReadonlySignal types accurately', () => {
    const machine = createMachine(
      {
        idle: state(
          transition(
            'INC',
            'active',
            reduce((ctx) => ({ ...ctx, count: ctx.count + 1 })),
          ),
        ),
        active: final(),
      },
      { count: 0, label: 'init' },
    );

    expectTypeOf<ContextOf<typeof machine>>().toEqualTypeOf<{
      count: number;
      label: string;
    }>();

    const s = interpret(machine);
    expectTypeOf(s.current).toEqualTypeOf<ReadonlySignal<'idle' | 'active'>>();
    expectTypeOf(s.context).toEqualTypeOf<
      ReadonlySignal<{ count: number; label: string }>
    >();
  });

  it('types nested invoked child machines and their send() signatures', () => {
    const stopwalk = createMachine({
      walk: state(transition('startBlinking', 'blink')),
      blink: state(transition('finishBlinking', 'dontWalk')),
      dontWalk: final(),
    });

    const stoplight = createMachine({
      green: state(transition('next', 'yellow')),
      yellow: state(transition('next', 'red')),
      red: invoke(stopwalk, transition('done', 'green')),
    });

    const s = interpret(stoplight);

    expect(s.current()).toBe('green');
    s.send('next');
    expect(s.current()).toBe('yellow');
    s.send('next');
    expect(s.current()).toBe('red');
    expect(s.child()?.current()).toBe('walk');
    s.child()?.send('startBlinking');
    expect(s.child()?.current()).toBe('blink');
    s.child()?.send('finishBlinking');
    expect(s.child()).toBeUndefined();
    expect(s.current()).toBe('green');

    type ParentEvent = Extract<
      Parameters<Service<typeof stoplight>['send']>[0],
      string
    >;
    expectTypeOf<ParentEvent>().toEqualTypeOf<'next' | 'done'>();

    type ChildEvent = Extract<
      Parameters<Service<typeof stopwalk>['send']>[0],
      string
    >;
    expectTypeOf<ChildEvent>().toEqualTypeOf<'startBlinking' | 'finishBlinking'>();
  });
});

