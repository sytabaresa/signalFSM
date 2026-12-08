import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  final,
  guard,
  immediate,
  reduce,
  setDebugHook,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import { interpret } from '@signal-fsm/signals';
import { configureDebug, enableLogging, resetDebug } from '@signal-fsm/core/debug';

// Note: importing src/debug.ts activates validateMachine + throwOnUnhandledEvent.
// We reset after each test and re-configure explicitly inside tests so order is isolated.

describe('signal-fsm/debug & logging', () => {
  afterEach(() => {
    resetDebug();
  });

  it('Errors for transitions to states that do not exist', () => {
    configureDebug({ validateMachine: true });

    expect(() =>
      createMachine({
        one: state(transition('go', 'two')),
      }),
    ).toThrow(/unknown state/);
  });

  it('Does not error for transitions to states when state exists', () => {
    configureDebug({ validateMachine: true });

    expect(() =>
      createMachine({
        one: state(transition('go', 'two')),
        two: final(),
      }),
    ).not.toThrow();
  });

  it('Errors if an invalid initial state is provided', () => {
    configureDebug({ validateMachine: true });

    expect(() =>
      createMachine('oops' as 'one', {
        one: final(),
      }),
    ).toThrow(/Initial state \[oops\] is not a known state/);
  });

  it('Errors when no transitions for event from the current state', () => {
    configureDebug({ validateMachine: true, throwOnUnhandledEvent: true });

    const machine = createMachine('one', {
      one: final(),
    });
    const service = interpret(machine);
    expect(() => service.send('go' as never)).toThrow(
      /No transitions for event go from the current state \[one\]/,
    );
  });

  it('Warns when function invoke lacks an error transition', () => {
    configureDebug({ validateMachine: true });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    createMachine({
      loading: invoke(() => Promise.resolve(1), transition('done', 'doneState')),
      doneState: final(),
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
  });

  it('Calls onEnter hook when the state changes', () => {
    const machine = createMachine(
      {
        one: state(
          transition(
            'go',
            'two',
            reduce((ctx) => ({ ...ctx, x: 1 })),
          ),
        ),
        two: final(),
      },
      () => ({ x: 0, y: 0 }),
    );

    const service = interpret(machine);
    const onEnterSpy = vi.fn();
    configureDebug({ onEnter: onEnterSpy });

    service.send('go');

    expect(onEnterSpy).toHaveBeenCalledTimes(1);
    expect(onEnterSpy).toHaveBeenCalledWith(
      machine,
      'two',
      { x: 1, y: 0 },
      { x: 0, y: 0 },
      undefined,
    );
  });

  it('enableLogging logs transitions to provided logger', () => {
    const logger = {
      log: vi.fn(),
      groupCollapsed: vi.fn(),
      groupEnd: vi.fn(),
    };
    enableLogging(logger);

    const machine = createMachine({
      one: state(transition('go', 'two')),
      two: final(),
    });
    const service = interpret(machine);
    service.send('go');

    expect(logger.log).toHaveBeenCalledWith('Enter state two');
    expect(logger.groupCollapsed).toHaveBeenCalledWith('Details:');
    expect(logger.groupEnd).toHaveBeenCalledTimes(1);
  });

  it('configureDebug respects explicit false and 0 overrides', () => {
    const onEnterSpy = vi.fn();
    const tracerSpy = vi.fn();

    configureDebug({
      validateMachine: true,
      throwOnUnhandledEvent: true,
      onEnter: onEnterSpy,
      strictGuardReturn: true,
      tracer: tracerSpy,
      maxImmediateSteps: 5,
    });

    configureDebug({
      validateMachine: false,
      throwOnUnhandledEvent: false,
      onEnter: false,
      strictGuardReturn: false,
      tracer: false,
      maxImmediateSteps: 0,
    });

    // validateMachine: false should allow unreachable / invalid transitions without throwing
    const m = createMachine({
      one: state(
        transition('go', 'two', guard(() => 1 as unknown as boolean)),
      ),
      two: final(),
    });
    const service = interpret(m);

    // throwOnUnhandledEvent: false should not throw
    expect(() => service.send('UNKNOWN' as never)).not.toThrow();

    // strictGuardReturn: false should allow truthy non-boolean (1); onEnter/tracer: false should not fire
    service.send('go');
    expect(service.current()).toBe('two');
    expect(onEnterSpy).not.toHaveBeenCalled();
    expect(tracerSpy).not.toHaveBeenCalled();

    // maxImmediateSteps: 0 should throw on the first immediate step
    const immMachine = createMachine({
      start: state(immediate('end')),
      end: final(),
    });
    expect(() => interpret(immMachine)).toThrow(/Infinite immediate loop/);
  });
});

