import { expectTypeOf } from 'expect-type';
import { describe, expect, it } from 'vitest';
import {
  DEEP,
  SHALLOW,
  createMachine,
  final,
  historyState,
  interpret,
  invoke,
  output,
  reduce,
  state,
  transduce,
  transition,
  type ContextOf,
  type OutputOf,
  type PureMachine,
  type ReadonlySignal,
  type Service,
  type StateOf,
} from '../../src/index.js';

describe('TypeScript type inference', () => {
  it('send(event, payload?) types event names strictly and allows any payload', () => {
    const machine = createMachine({
      one: state(transition('go-two', 'two')),
      two: state(transition('go-one', 'one')),
      three: final(),
    });

    type SendParams = Parameters<Service<typeof machine>['send']>;
    expectTypeOf<SendParams[0]>().toEqualTypeOf<'go-one' | 'go-two'>();
    expectTypeOf<SendParams[1]>().toEqualTypeOf<any>();

    expectTypeOf<StateOf<typeof machine>>().toEqualTypeOf<'one' | 'two' | 'three'>();
  });

  it('infers multiple transitions from one state', () => {
    const machine = createMachine({
      one: state(transition('go-two', 'two'), transition('go-three', 'three')),
      two: state(transition('go-one', 'one')),
      three: final(),
    });

    type SendParam = Parameters<Service<typeof machine>['send']>[0];
    expectTypeOf<SendParam>().toEqualTypeOf<'go-one' | 'go-two' | 'go-three'>();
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

  it('infers OutputOf<M>, PureMachine<M>, and historyState template literal types', () => {
    const m = createMachine(
      {
        idle: state(
          transition('A', 'working', output({ command: 'CMD_A' as const })),
        ),
        working: state(
          transition(
            'B',
            'done',
            transduce((ctx) => ({
              context: { count: ctx.count + 1 },
              outputs: [{ command: 'CMD_B' as const }],
            })),
          ),
        ),
        done: final(),
      },
      { count: 0 },
    );

    expectTypeOf<OutputOf<typeof m>>().toEqualTypeOf<
      { readonly command: 'CMD_A' } | { readonly command: 'CMD_B' }
    >();

    const pure = interpret(m, { mode: 'pure' });
    expectTypeOf(pure).toEqualTypeOf<PureMachine<typeof m>>();

    const sh = historyState(SHALLOW, 'workspace');
    const dp = historyState(DEEP, 'workspace');
    expectTypeOf(sh).toEqualTypeOf<'workspace.$H'>();
    expectTypeOf(dp).toEqualTypeOf<'workspace.$H*'>();
  });
});

