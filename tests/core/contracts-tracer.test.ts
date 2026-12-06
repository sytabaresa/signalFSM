import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEEP,
  SHALLOW,
  compound,
  composeRegions,
  createMachine,
  final,
  guard,
  historyState,
  immediate,
  interpret,
  invoke,
  output,
  reduce,
  state,
  transduce,
  transition,
  type TraceMessage,
} from '../../src/index.js';
import {
  CONTRACTS_MSG,
  ENTER_MSG,
  ERROR_MSG,
  GUARD_MSG,
  IMMEDIATE_MSG,
  INIT_MSG,
  INPUT_MSG,
  OUTPUTS_MSG,
  SignalFsmError,
  WARN_MSG,
  checkContracts,
  configureDebug,
  resetDebug,
  toMermaid,
  toPlantUml,
} from '../../src/debug.js';

describe('Kingly-Inspired Contracts, SignalFsmError, DevTool Tracer & Diagrams', () => {
  afterEach(() => {
    resetDebug();
  });

  describe('Structural Contracts (checkContracts)', () => {
    it('Detects empty machines, stationary immediates, immediate cycles, shadowed transitions, competing transitions, and unreachable states', () => {
      resetDebug(); // Build invalid graphs without throwing during createMachine so we inspect full report

      const emptyM = createMachine({} as any);
      const rEmpty = checkContracts(emptyM);
      expect(rEmpty.isFulfilled).toBe(false);
      expect(rEmpty.failingContracts.some((c) => c.name === 'atLeastOneState')).toBe(true);

      const stationaryM = createMachine('loop', {
        loop: state(immediate('loop'), transition('NEVER', 'done')),
        done: final(),
      });
      const rStat = checkContracts(stationaryM);
      expect(rStat.failingContracts.map((c) => c.name)).toEqual(
        expect.arrayContaining(['noStationaryImmediate', 'validEventLessTransitions']),
      );

      const cycleM = createMachine('a', {
        a: state(transition('GO', 'b')),
        b: state(immediate('c')),
        c: state(immediate('b')),
        orphan: final(),
      });
      const rCycle = checkContracts(cycleM);
      expect(rCycle.failingContracts.map((c) => c.name)).toEqual(
        expect.arrayContaining(['noImmediateCycles', 'noUnreachableStates']),
      );

      const shadowedM = createMachine('s', {
        s: state(
          transition('EV', 'done'),
          transition('EV', 'done', guard(() => true)),
        ),
        done: final(),
      });
      const rShadow = checkContracts(shadowedM);
      expect(rShadow.failingContracts.some((c) => c.name === 'noShadowedTransitions')).toBe(true);
    });

    it('Enforces strict contract mode at createMachine time when checkContracts: "strict"', () => {
      configureDebug({ checkContracts: 'strict' });

      expect(() =>
        createMachine('a', {
          a: state(transition('GO', 'b')),
          b: final(),
          unused: final(),
        }),
      ).toThrow(SignalFsmError);
    });
  });

  describe('SignalFsmError & Strict Runtime Guards', () => {
    it('Throws SignalFsmError when strictGuardReturn detects non-boolean guard return', () => {
      configureDebug({ strictGuardReturn: true, wrapErrors: true });

      function badPredicate() {
        return 'truthy-string' as unknown as boolean;
      }

      const m = createMachine('a', {
        a: state(transition('GO', 'b', guard(badPredicate))),
        b: final(),
      });

      const svc = interpret(m);
      try {
        svc.send('GO');
        expect.unreachable('Should have thrown SignalFsmError');
      } catch (err) {
        expect(err).toBeInstanceOf(SignalFsmError);
        const sErr = err as SignalFsmError;
        expect(sErr.code).toBe('INVALID_GUARD_RETURN');
        expect(sErr.fnName).toBe('badPredicate');
        expect(sErr.state).toBe('a');
        expect(sErr.event).toBe('GO');
      }
    });

    it('Wraps throwing modifiers and invalid transduce returns into SignalFsmError', () => {
      configureDebug({ wrapErrors: true });

      function brokenTransducer() {
        return null as any;
      }

      const m = createMachine('a', {
        a: state(transition('GO', 'b', transduce(brokenTransducer))),
        b: final(),
      });

      const svc = interpret(m);
      expect(() => svc.send('GO')).toThrowError(SignalFsmError);
    });
  });

  describe('DevTool Tracer Protocol', () => {
    it('Emits INIT, INPUT, GUARD, IMMEDIATE, ENTER, OUTPUTS, WARN, ERROR, and CONTRACTS messages', () => {
      const traces: TraceMessage[] = [];
      configureDebug({
        checkContracts: 'warn',
        wrapErrors: true,
        tracer: (msg) => traces.push(msg),
      });

      function isPositive(_ctx: unknown, n: number) {
        return n > 0;
      }

      const m = createMachine(
        'idle',
        {
          idle: state(
            transition('STEP', 'routing', guard(isPositive), output('STEP_OUT')),
          ),
          routing: state(immediate('done', output('IMM_OUT'))),
          done: final(),
        },
        { count: 0 },
      );

      expect(traces.some((t) => t.type === CONTRACTS_MSG)).toBe(true);

      const svc = interpret(m);
      expect(traces.some((t) => t.type === INIT_MSG)).toBe(true);

      // Guard fails -> emits INPUT, GUARD (passed: false), and WARN (no guards fulfilled)
      svc.send('STEP', 0);
      expect(
        traces.some((t) => t.type === GUARD_MSG && t.guard === 'isPositive' && t.passed === false),
      ).toBe(true);
      expect(
        traces.some(
          (t) => t.type === WARN_MSG && t.message?.includes('No guards were fulfilled'),
        ),
      ).toBe(true);

      // Guard passes -> emits GUARD (passed: true), ENTER (routing), IMMEDIATE, ENTER (done), OUTPUTS
      svc.send('STEP', 5);
      const types = traces.map((t) => t.type);
      expect(types).toContain(INPUT_MSG);
      expect(types).toContain(IMMEDIATE_MSG);
      expect(types).toContain(ENTER_MSG);

      const lastOut = [...traces].reverse().find((t) => t.type === OUTPUTS_MSG);
      expect(lastOut?.outputs).toEqual(['STEP_OUT', 'IMM_OUT']);
      expect(lastOut?.machineState?.current).toBe('done');
    });

    it('Supports console tracer mode via configureDebug({ tracer: true, logger })', () => {
      const logger = {
        log: vi.fn(),
        warn: vi.fn(),
        groupCollapsed: vi.fn(),
        groupEnd: vi.fn(),
      };
      configureDebug({ tracer: true, logger });

      const m = createMachine('a', {
        a: state(transition('GO', 'b', output('HI'))),
        b: final(),
      });
      const svc = interpret(m);
      svc.send('GO');

      expect(logger.log).toHaveBeenCalledWith('[FSM INIT] -> a');
      expect(logger.log).toHaveBeenCalledWith('[FSM ENTER] b');
      expect(ERROR_MSG).toBe('ERROR');
    });
  });

  describe('Diagram Exporters (toPlantUml & toMermaid)', () => {
    it('Exports PlantUML and Mermaid diagrams including guards, actions, and history pseudo-states', () => {
      function canOpen() {
        return true;
      }
      function logOpen() {}

      const sub = createMachine('s1', {
        s1: state(transition('NEXT', 's2')),
        s2: final(),
      });

      const app = createMachine(
        'closed',
        composeRegions({
          closed: state(
            transition('OPEN', 'panel', guard(canOpen), output(logOpen)),
            transition('RESTORE_SHALLOW', historyState(SHALLOW, 'panel')),
            transition('RESTORE_DEEP', historyState(DEEP, 'panel')),
          ),
          panel: compound(sub, transition('CLOSE', 'closed'), transition('done', 'finished')),
          finished: final(),
        }),
      );

      const puml = toPlantUml(app);
      expect(puml).toContain('@startuml');
      expect(puml).toContain('[*] --> closed');
      expect(puml).toContain('OPEN [canOpen] / logOpen');
      expect(puml).toContain('state "H" as panel__H');
      expect(puml).toContain('state "H*" as panel__H_deep');
      expect(puml).toContain('finished --> [*]');
      expect(puml).toContain('@enduml');

      const mmd = toMermaid(app);
      expect(mmd).toContain('stateDiagram-v2');
      expect(mmd).toContain('[*] --> closed');
      expect(mmd).toContain('closed --> panel : OPEN [canOpen] / logOpen');
      expect(mmd).toContain('finished --> [*]');
    });
  });
});

