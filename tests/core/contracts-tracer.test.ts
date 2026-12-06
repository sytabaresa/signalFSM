import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  action,
  debugHooks,
  final,
  guard,
  immediate,
  output,
  reduce,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import { interpret } from '@signal-fsm/signals';
import type { TraceMessage } from '@signal-fsm/core';
import {
  SignalFsmError,
  checkContracts,
  configureDebug,
  createConsoleTracer,
  resetDebug,
} from '@signal-fsm/core/debug';

describe('Contracts, SignalFsmError & Tracer in debug.ts', () => {
  afterEach(() => {
    resetDebug();
  });

  it('checkContracts detects stationary immediates, cycles, shadowed & competing transitions, unreachable states, and invoke issues', () => {
    configureDebug({ validateMachine: false });
    const bad = createMachine('start', {
      start: state(
        immediate('a'),
        transition('GO', 'a'),
      ),
      a: state(immediate('b')),
      b: state(immediate('a')),
      selfLoop: state(immediate('selfLoop')),
      shadow: state(
        transition('EV', 'done'),
        transition('EV', 'done', guard(() => true)),
      ),
      asyncNoErr: invoke(() => Promise.resolve(1), transition('done', 'done')),
      childNoFinal: invoke(
        createMachine({ loop: state(transition('PING', 'loop')) }),
        transition('done', 'done'),
      ),
      done: final(),
    });

    const report = checkContracts(bad);
    expect(report.isFulfilled).toBe(false);
    const names = report.failingContracts.map((c) => c.name);
    expect(names).toContain('noCompetingWithUnguardedImmediate');
    expect(names).toContain('noImmediateCycles');
    expect(names).toContain('noStationaryImmediate');
    expect(names).toContain('noShadowedTransitions');
    expect(names).toContain('noUnreachableStates');
    expect(names).toContain('validInvokeContracts');
  });

  it('strictGuardReturn throws SignalFsmError when a guard returns non-boolean', () => {
    configureDebug({ strictGuardReturn: true });

    function badGuard() {
      return 'truthy' as unknown as boolean;
    }

    const machine = createMachine({
      idle: state(transition('GO', 'done', guard(badGuard))),
      done: final(),
    });

    const svc = interpret(machine);
    expect(() => svc.send('GO')).toThrow(SignalFsmError);
    try {
      svc.send('GO');
    } catch (err) {
      expect(err).toBeInstanceOf(SignalFsmError);
      const fsmErr = err as SignalFsmError;
      expect(fsmErr.code).toBe('INVALID_GUARD_RETURN');
      expect(fsmErr.state).toBe('idle');
      expect(fsmErr.event).toBe('GO');
    }
  });

  it('wrapErrors wraps throwing modifiers and guards in SignalFsmError', () => {
    configureDebug({ wrapErrors: true });

    function boomReduce() {
      throw new Error('boom!');
    }

    const machine = createMachine({
      idle: state(transition('GO', 'done', reduce(boomReduce))),
      done: final(),
    });

    const svc = interpret(machine);
    expect(() => svc.send('GO')).toThrow(SignalFsmError);
    try {
      svc.send('GO');
    } catch (err) {
      const fsmErr = err as SignalFsmError;
      expect(fsmErr.code).toBe('MODIFIER_THREW');
      expect(fsmErr.when).toBe('reduce');
      expect(fsmErr.state).toBe('idle');
      expect(fsmErr.event).toBe('GO');
      expect(fsmErr.cause).toBeInstanceOf(Error);
    }
  });

  it('emits structured TraceMessage events across INIT, INPUT, GUARD, IMMEDIATE, ENTER, OUTPUTS, WARN, and CONTRACTS', () => {
    const messages: TraceMessage[] = [];
    configureDebug({
      validateMachine: true,
      throwOnUnhandledEvent: false,
      tracer: (msg) => messages.push(msg),
    });

    function allowPositive(ctx: { n: number }) {
      return ctx.n > 0;
    }

    const machine = createMachine(
      {
        idle: state(
          transition('GO', 'mid', guard(allowPositive), output('going')),
        ),
        mid: state(
          immediate('done', output('finished')),
        ),
        done: final(),
      },
      (init?: { n?: number }) => ({ n: init?.n ?? 0 }),
    );

    const svc = interpret(machine);
    // Guard fails -> WARN ALL_GUARDS_FAILED
    expect(svc.send('GO')).toBeNull();
    // Unhandled event -> WARN UNHANDLED_EVENT
    expect(svc.send('NOPE' as never)).toBeNull();

    // Now with passing guard
    const svc2 = interpret(machine, { initialContext: { n: 1 } });
    expect(svc2.send('GO')).toEqual(['going', 'finished']);

    const types = messages.map((m) => m.type);
    expect(types).toContain('CONTRACTS');
    expect(types).toContain('INIT');
    expect(types).toContain('INPUT');
    expect(types).toContain('GUARD');
    expect(types).toContain('IMMEDIATE');
    expect(types).toContain('ENTER');
    expect(types).toContain('OUTPUTS');
    expect(types).toContain('WARN');

    const warns = messages.filter((m) => m.type === 'WARN');
    expect(warns.map((w) => w.code)).toEqual(['ALL_GUARDS_FAILED', 'UNHANDLED_EVENT']);
  });

  it('createConsoleTracer logs structured trace messages and resetDebug clears all hooks', () => {
    const logger = { log: vi.fn(), warn: vi.fn() };
    const tracer = createConsoleTracer(logger);
    configureDebug({ tracer });

    const machine = createMachine({
      a: state(transition('GO', 'b', output('ok'))),
      b: final(),
    });
    const svc = interpret(machine);
    svc.send('GO');

    expect(logger.log).toHaveBeenCalled();

    resetDebug();
    expect(debugHooks.onCreate).toBeUndefined();
    expect(debugHooks.onEnter).toBeUndefined();
    expect(debugHooks.onUnhandledEvent).toBeUndefined();
    expect(debugHooks.onAllGuardsFailed).toBeUndefined();
    expect(debugHooks.evalGuard).toBeUndefined();
    expect(debugHooks.runModifier).toBeUndefined();
    expect(debugHooks.tracer).toBeUndefined();
  });
});
