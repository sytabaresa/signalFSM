import { debugHooks, isMachine } from './machine.js';
import type {
  CompiledTransition,
  ContractReport,
  ContractViolation,
  DebugHooks,
  GuardFunction,
  MachineDef,
  StatesMap,
  TraceMessage,
  TransitionModifier,
} from './types.js';

/** Configuration options for {@link configureDebug}. */
export interface DebugOptions {
  /** Validate machine contracts at `createMachine` time (`true` throws on errors, `'warn'` logs warnings). */
  validateMachine?: boolean | 'warn';
  /** Throw an `Error` when `send(...)` receives an event unhandled in the active state. */
  throwOnUnhandledEvent?: boolean;
  /** Log state transitions to `logger`, or supply a custom `onEnter` hook. */
  onEnter?: DebugHooks['onEnter'] | boolean;
  /** Override the maximum consecutive immediate/invoke steps before throwing a loop error. */
  maxImmediateSteps?: number;
  /** Custom logger implementing `log`, `warn`, `groupCollapsed`, and `groupEnd`. */
  logger?: Pick<Console, 'log' | 'warn' | 'groupCollapsed' | 'groupEnd'>;
  /** Verify guard predicates return a strict `boolean` (throws {@link SignalFsmError} otherwise). */
  strictGuardReturn?: boolean;
  /** Wrap exceptions thrown inside guards, reducers, actions, outputs, or transducers in {@link SignalFsmError}. */
  wrapErrors?: boolean;
  /** Structured DevTool tracer receiving {@link TraceMessage} events. */
  tracer?: DebugHooks['tracer'] | boolean;
}

/**
 * Structured diagnostic error thrown or emitted by `@signal-fsm/core/debug`.
 */
export class SignalFsmError extends Error {
  readonly code: string;
  readonly when?: string;
  readonly state?: string;
  readonly event?: string | null;
  readonly payload?: unknown;
  readonly context?: unknown;
  readonly info?: unknown;
  readonly probableCause?: string;
  readonly cause?: unknown;

  constructor(
    message: string,
    details: {
      code: string;
      when?: string;
      state?: string;
      event?: string | null;
      payload?: unknown;
      context?: unknown;
      info?: unknown;
      probableCause?: string;
      cause?: unknown;
    },
  ) {
    super(message);
    this.name = 'SignalFsmError';
    this.code = details.code;
    this.when = details.when;
    this.state = details.state;
    this.event = details.event;
    this.payload = details.payload;
    this.context = details.context;
    this.info = details.info;
    this.probableCause = details.probableCause;
    this.cause = details.cause;
  }
}

function isUnguarded(t: CompiledTransition): boolean {
  for (let i = 0; i < t.m.length; i++) {
    if (t.m[i]!.k === 0) return false;
  }
  return true;
}

function modifierKindLabel(k: TransitionModifier['k']): string {
  switch (k) {
    case 0:
      return 'guard';
    case 1:
      return 'reduce';
    case 2:
      return 'action';
    case 6:
      return 'output';
    case 7:
      return 'transduce';
  }
}

/**
 * Built-in structural contract rules inspired by Kingly's `fsmContracts`.
 * Validates state graph integrity, unreachable states, shadowed transitions, immediate cycles, and invoke contracts.
 */
export const fsmContracts = {
  check(initial: string, states: StatesMap): ContractViolation[] {
    const violations: ContractViolation[] = [];
    const stateNames = Object.keys(states);

    // 1. atLeastOneState
    if (stateNames.length === 0) {
      violations.push({
        name: 'atLeastOneState',
        severity: 'error',
        message: 'Machine must define at least one state.',
      });
      return violations;
    }

    // 2. validStateNames
    for (const name of stateNames) {
      if (name === '') {
        violations.push({
          name: 'validStateNames',
          severity: 'error',
          state: name,
          message: 'State name cannot be empty string "".',
        });
      }
    }

    // 3. isInitialStateDeclared
    if (!(initial in states)) {
      violations.push({
        name: 'isInitialStateDeclared',
        severity: 'error',
        state: initial,
        message: `Initial state [${initial}] is not a known state.`,
      });
    }

    // Track incoming edges for reachability & unguarded immediate graph for cycles
    const reachable = new Set<string>();
    if (initial in states) reachable.add(initial);
    const unguardedImmEdges = new Map<string, string[]>();

    for (const stateName of stateNames) {
      const stateDef = states[stateName]!;

      // Transitions
      for (const evName of Object.keys(stateDef.transitions)) {
        const candidates = stateDef.transitions[evName]!;
        let seenUnguarded = false;
        for (const t of candidates) {
          // 4. allTargetStatesDeclared
          if (!(t.to in states)) {
            violations.push({
              name: 'allTargetStatesDeclared',
              severity: 'error',
              state: stateName,
              event: evName,
              target: t.to,
              message: `Cannot transition from ${stateName} to unknown state: ${t.to}`,
            });
          } else {
            reachable.add(t.to);
          }

          // 8. noShadowedTransitions
          if (seenUnguarded) {
            violations.push({
              name: 'noShadowedTransitions',
              severity: 'warn',
              state: stateName,
              event: evName,
              target: t.to,
              message: `Transition on "${evName}" to "${t.to}" in state "${stateName}" is shadowed by an earlier unguarded transition.`,
            });
          }
          if (isUnguarded(t)) {
            seenUnguarded = true;
          }
        }
      }

      // Immediates
      let hasUnguardedImm = false;
      let seenUnguardedImm = false;
      for (const imm of stateDef.immediates) {
        if (!(imm.to in states)) {
          violations.push({
            name: 'allTargetStatesDeclared',
            severity: 'error',
            state: stateName,
            target: imm.to,
            message: `Cannot transition from ${stateName} to unknown state: ${imm.to}`,
          });
        } else {
          reachable.add(imm.to);
        }

        if (seenUnguardedImm) {
          violations.push({
            name: 'noShadowedTransitions',
            severity: 'warn',
            state: stateName,
            target: imm.to,
            message: `Immediate transition to "${imm.to}" in state "${stateName}" is shadowed by an earlier unguarded immediate transition.`,
          });
        }

        if (isUnguarded(imm)) {
          hasUnguardedImm = true;
          seenUnguardedImm = true;
          // 5. noStationaryImmediate
          if (imm.to === stateName) {
            violations.push({
              name: 'noStationaryImmediate',
              severity: 'error',
              state: stateName,
              target: imm.to,
              message: `Unguarded stationary immediate transition from "${stateName}" to itself will loop infinitely.`,
            });
          }
          let list = unguardedImmEdges.get(stateName);
          if (!list) {
            list = [];
            unguardedImmEdges.set(stateName, list);
          }
          list.push(imm.to);
        }
      }

      // 7. noCompetingWithUnguardedImmediate
      if (
        hasUnguardedImm &&
        (Object.keys(stateDef.transitions).length > 0 ||
          stateDef.watchers.length > 0 ||
          stateDef.invokeKind !== 0)
      ) {
        violations.push({
          name: 'noCompetingWithUnguardedImmediate',
          severity: 'warn',
          state: stateName,
          message: `State "${stateName}" has an unguarded immediate transition alongside transitions, watchers, or invoke, which will be bypassed.`,
        });
      }

      // 10. validInvokeContracts
      if (stateDef.invokeKind === 1) {
        if (stateDef.transitions['error'] === undefined) {
          violations.push({
            name: 'validInvokeContracts',
            severity: 'warn',
            state: stateName,
            message: `When using invoke [current state: ${stateName}] with Promise-returning function, you need to add 'error' transition. Otherwise, signalFSM will silently discard rejected errors.`,
          });
        }
      } else if (stateDef.invokeKind === 2 && isMachine(stateDef.invokeSource)) {
        if (stateDef.transitions['done'] !== undefined) {
          const childStates = stateDef.invokeSource.states;
          const hasFinal = Object.keys(childStates).some((k) => childStates[k]!.final);
          if (!hasFinal) {
            violations.push({
              name: 'validInvokeContracts',
              severity: 'warn',
              state: stateName,
              event: 'done',
              message: `State "${stateName}" handles 'done' for invoked child machine, but the child machine has no final() state.`,
            });
          }
        }
      }
    }

    // 6. noImmediateCycles (DFS on unguarded immediate edges)
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const detectCycle = (node: string, path: string[]): void => {
      if (visited.has(node)) return;
      visiting.add(node);
      const nexts = unguardedImmEdges.get(node);
      if (nexts) {
        for (const next of nexts) {
          if (next === node) continue; // already reported as noStationaryImmediate
          if (visiting.has(next)) {
            const cycleStart = path.indexOf(next);
            const cycle = [...path.slice(cycleStart), next].join(' -> ');
            violations.push({
              name: 'noImmediateCycles',
              severity: 'error',
              state: node,
              target: next,
              message: `Unguarded immediate cycle detected: ${cycle}`,
            });
          } else if (!visited.has(next) && next in states) {
            detectCycle(next, [...path, next]);
          }
        }
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const node of unguardedImmEdges.keys()) {
      if (!visited.has(node)) detectCycle(node, [node]);
    }

    // 9. noUnreachableStates (BFS from initial)
    if (initial in states) {
      const seen = new Set<string>([initial]);
      const queue = [initial];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const def = states[cur];
        if (!def) continue;
        for (const ev of Object.keys(def.transitions)) {
          for (const t of def.transitions[ev]!) {
            if (t.to in states && !seen.has(t.to)) {
              seen.add(t.to);
              queue.push(t.to);
            }
          }
        }
        for (const imm of def.immediates) {
          if (imm.to in states && !seen.has(imm.to)) {
            seen.add(imm.to);
            queue.push(imm.to);
          }
        }
      }
      for (const name of stateNames) {
        if (!seen.has(name)) {
          violations.push({
            name: 'noUnreachableStates',
            severity: 'warn',
            state: name,
            message: `State "${name}" is unreachable from initial state "${initial}".`,
          });
        }
      }
    }

    return violations;
  },
};

/**
 * Evaluate all structural contracts on a compiled {@link MachineDef}.
 * @param machine - Compiled machine definition.
 * @returns A {@link ContractReport} with `isFulfilled` and `failingContracts`.
 */
export function checkContracts(machine: MachineDef<any, any, any>): ContractReport {
  const failingContracts = fsmContracts.check(machine.initial, machine.states);
  const isFulfilled = failingContracts.every((v) => v.severity !== 'error');
  const report: ContractReport = { isFulfilled, failingContracts };
  debugHooks.tracer?.({ type: 'CONTRACTS', report });
  return report;
}

/**
 * Validate machine graph integrity at `createMachine` time.
 * Throws on `'error'`-severity violations (preserving core error messages) and warns on `'warn'` violations.
 */
function defaultValidateMachine(
  initial: string,
  states: StatesMap,
  warnOnly = false,
): void {
  const violations = fsmContracts.check(initial, states);
  const report: ContractReport = {
    isFulfilled: violations.every((v) => v.severity !== 'error'),
    failingContracts: violations,
  };
  debugHooks.tracer?.({ type: 'CONTRACTS', report });

  for (const v of violations) {
    if (v.severity === 'error' && !warnOnly) {
      throw new Error(v.message);
    }
    console.warn(v.message);
  }
}

function makeUnhandledHandler(throwOnUnhandled: boolean) {
  return (eventName: string, currentStateName: string): void => {
    const msg = `No transitions for event ${eventName} from the current state [${currentStateName}]`;
    debugHooks.tracer?.({
      type: 'WARN',
      code: 'UNHANDLED_EVENT',
      state: currentStateName,
      event: eventName,
      message: msg,
    });
    if (throwOnUnhandled) {
      throw new Error(msg);
    }
  };
}

/**
 * Create a structured `onEnter` debug hook that logs state transitions, context diffs, and events.
 * @param logger - Console-compatible logger (defaults to `console`).
 * @returns An `onEnter` hook function.
 */
export function createConsoleLogger(
  logger: Pick<Console, 'log' | 'groupCollapsed' | 'groupEnd'> = console,
): NonNullable<DebugHooks['onEnter']> {
  return (
    machine: MachineDef<any, any, any>,
    to: string,
    state: unknown,
    prevState: unknown,
    event: unknown,
  ) => {
    logger.log(`Enter state ${to}`);
    logger.groupCollapsed('Details:');
    logger.log('Machine', machine);
    logger.log('Current context', state);
    logger.log('Previous context', prevState);
    if (typeof event === 'string') {
      logger.log(`Event ${event}`);
    } else if (typeof event === 'object' && event !== null) {
      logger.log('Event', event);
    }
    logger.groupEnd();
  };
}

/**
 * Create a structured DevTool tracer that formats {@link TraceMessage} events to `logger`.
 * @param logger - Console-compatible logger (defaults to `console`).
 * @returns A tracer callback compatible with `configureDebug({ tracer })`.
 */
export function createConsoleTracer(
  logger: Pick<Console, 'log' | 'warn'> = console,
): NonNullable<DebugHooks['tracer']> {
  return (msg: TraceMessage) => {
    switch (msg.type) {
      case 'INIT':
        logger.log(`[INIT] state="${msg.state}"`, msg.context);
        break;
      case 'INPUT':
        logger.log(`[INPUT] state="${msg.state}" event="${msg.event}"`, msg.payload);
        break;
      case 'GUARD':
        logger.log(
          `[GUARD] ${msg.guardName} (${msg.state} -> ${msg.to}): ${msg.passed ? 'PASS' : 'FAIL'}`,
        );
        break;
      case 'IMMEDIATE':
        logger.log(`[IMMEDIATE] ${msg.from} -> ${msg.to}`);
        break;
      case 'ENTER':
        logger.log(`[ENTER] -> "${msg.to}"`, msg.context);
        break;
      case 'OUTPUTS':
        if (msg.outputs.length > 0) {
          logger.log(`[OUTPUTS] state="${msg.state}"`, msg.outputs);
        }
        break;
      case 'WARN':
        logger.warn(`[WARN:${msg.code}] ${msg.message}`);
        break;
      case 'ERROR':
        logger.warn(`[ERROR] state="${msg.state ?? '?'}"`, msg.error);
        break;
      case 'CONTRACTS':
        if (!msg.report.isFulfilled || msg.report.failingContracts.length > 0) {
          logger.warn('[CONTRACTS]', msg.report.failingContracts);
        }
        break;
    }
  };
}

/**
 * Enable grouped console logging for every state transition across all running machines.
 * @param logger - Console-compatible logger (defaults to `console`).
 */
export function enableLogging(
  logger: Pick<Console, 'log' | 'groupCollapsed' | 'groupEnd'> = console,
): void {
  debugHooks.onEnter = createConsoleLogger(logger);
}

let activeStrictGuard = false;
let activeWrapErrors = false;
let activeThrowOnUnhandled = false;

function syncDebugExecutionHooks(): void {
  const needsEvalGuard = activeStrictGuard || activeWrapErrors || Boolean(debugHooks.tracer);
  debugHooks.evalGuard = needsEvalGuard
    ? (
        fn: GuardFunction<any, any>,
        ctx: unknown,
        ev: unknown,
        stateName: string,
        eventName: string | null,
        to: string,
      ): boolean => {
        const guardName = fn.name || '(anonymous)';
        let result: unknown;
        try {
          result = fn(ctx, ev);
        } catch (err) {
          const wrapped = activeWrapErrors
            ? new SignalFsmError(
                `Guard "${guardName}" threw in state "${stateName}"${eventName ? ` on event "${eventName}"` : ''}: ${err instanceof Error ? err.message : String(err)}`,
                {
                  code: 'GUARD_THREW',
                  when: 'guard',
                  state: stateName,
                  event: eventName,
                  payload: ev,
                  context: ctx,
                  info: { guardName, to },
                  probableCause: `Exception thrown inside guard predicate "${guardName}".`,
                  cause: err,
                },
              )
            : err;
          debugHooks.tracer?.({
            type: 'ERROR',
            error: wrapped instanceof Error ? wrapped : new Error(String(wrapped)),
            state: stateName,
            event: eventName ?? undefined,
            context: ctx,
          });
          throw wrapped;
        }

        if (activeStrictGuard && typeof result !== 'boolean') {
          const err = new SignalFsmError(
            `Guard "${guardName}" in state "${stateName}" returned non-boolean value (${typeof result}).`,
            {
              code: 'INVALID_GUARD_RETURN',
              when: 'guard',
              state: stateName,
              event: eventName,
              payload: ev,
              context: ctx,
              info: { guardName, to, returned: result },
              probableCause: `Guard predicate "${guardName}" must return a strict boolean.`,
            },
          );
          debugHooks.tracer?.({
            type: 'ERROR',
            error: err,
            state: stateName,
            event: eventName ?? undefined,
            context: ctx,
          });
          throw err;
        }

        const passed = Boolean(result);
        debugHooks.tracer?.({
          type: 'GUARD',
          state: stateName,
          event: eventName,
          to,
          guardName,
          passed,
        });
        return passed;
      }
    : undefined;

  debugHooks.runModifier = activeWrapErrors
    ? (
        mod: TransitionModifier<any, any, any>,
        ctx: unknown,
        ev: unknown,
        stateName: string,
        eventName: string | null,
      ): unknown => {
        try {
          return mod.f(ctx, ev);
        } catch (err) {
          const kind = modifierKindLabel(mod.k);
          const fnName = mod.f.name || '(anonymous)';
          const wrapped = new SignalFsmError(
            `${kind} "${fnName}" threw in state "${stateName}"${eventName ? ` on event "${eventName}"` : ''}: ${err instanceof Error ? err.message : String(err)}`,
            {
              code: 'MODIFIER_THREW',
              when: kind,
              state: stateName,
              event: eventName,
              payload: ev,
              context: ctx,
              info: { kind, fnName },
              probableCause: `Exception thrown inside ${kind} modifier "${fnName}".`,
              cause: err,
            },
          );
          debugHooks.tracer?.({
            type: 'ERROR',
            error: wrapped,
            state: stateName,
            event: eventName ?? undefined,
            context: ctx,
          });
          throw wrapped;
        }
      }
    : undefined;

  debugHooks.onAllGuardsFailed = debugHooks.tracer
    ? (eventName: string, currentState: string, payload: unknown) => {
        debugHooks.tracer?.({
          type: 'WARN',
          code: 'ALL_GUARDS_FAILED',
          state: currentState,
          event: eventName,
          payload,
          message: `All guards failed for event "${eventName}" in state "${currentState}".`,
        });
      }
    : undefined;

  debugHooks.onUnhandledEvent =
    activeThrowOnUnhandled || debugHooks.tracer
      ? makeUnhandledHandler(activeThrowOnUnhandled)
      : undefined;
}

/**
 * Configure global {@link debugHooks} for validation, unhandled events, transition logging, tracing, and loop guards.
 * @param options - Partial debug configuration.
 */
export function configureDebug(options: DebugOptions = {}): void {
  if (options.validateMachine === true) {
    debugHooks.onCreate = (initial, states) => defaultValidateMachine(initial, states, false);
  } else if (options.validateMachine === 'warn') {
    debugHooks.onCreate = (initial, states) => defaultValidateMachine(initial, states, true);
  } else if (options.validateMachine === false) {
    debugHooks.onCreate = undefined;
  }

  if (options.throwOnUnhandledEvent === true) {
    activeThrowOnUnhandled = true;
  } else if (options.throwOnUnhandledEvent === false) {
    activeThrowOnUnhandled = false;
  }

  if (options.onEnter === true) {
    debugHooks.onEnter = createConsoleLogger(options.logger);
  } else if (options.onEnter === false) {
    debugHooks.onEnter = undefined;
  } else if (typeof options.onEnter === 'function') {
    debugHooks.onEnter = options.onEnter;
  }

  if (options.maxImmediateSteps !== undefined) {
    debugHooks.maxImmediateSteps = options.maxImmediateSteps;
  }

  if (options.strictGuardReturn !== undefined) {
    activeStrictGuard = options.strictGuardReturn;
  }

  if (options.wrapErrors !== undefined) {
    activeWrapErrors = options.wrapErrors;
  }

  if (options.tracer === true) {
    debugHooks.tracer = createConsoleTracer(options.logger);
  } else if (options.tracer === false) {
    debugHooks.tracer = undefined;
  } else if (typeof options.tracer === 'function') {
    debugHooks.tracer = options.tracer;
  }

  syncDebugExecutionHooks();
}

/**
 * Reset all global {@link debugHooks} back to `undefined`.
 */
export function resetDebug(): void {
  activeStrictGuard = false;
  activeWrapErrors = false;
  activeThrowOnUnhandled = false;
  debugHooks.onCreate = undefined;
  debugHooks.onEnter = undefined;
  debugHooks.onUnhandledEvent = undefined;
  debugHooks.onAllGuardsFailed = undefined;
  debugHooks.evalGuard = undefined;
  debugHooks.runModifier = undefined;
  debugHooks.tracer = undefined;
  debugHooks.maxImmediateSteps = undefined;
}

// Activate strict graph validation and unhandled-event checks on side-effect import
configureDebug({
  validateMachine: true,
  throwOnUnhandledEvent: true,
});
