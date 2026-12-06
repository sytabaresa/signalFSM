import { setDebugHook } from './machine.js';
import {
  InvokeKind,
  ModifierKind,
  type CompiledTransition,
  type ContractReport,
  type ContractViolation,
  type DebugHooks,
  type GuardFunction,
  type MachineDef,
  type StatesMap,
  type TraceMessage,
  type TransitionModifier,
} from './types.js';

/** Global mutable debug hooks registry populated by `@signal-fsm/core/debug`. */
export const debugHooks: DebugHooks = {};

function dispatchDebug(kind: string, ...args: any[]): any {
  switch (kind) {
    case 'max':
      return debugHooks.maxImmediateSteps;
    case 'create':
      return debugHooks.onCreate?.(args[0], args[1]);
    case 'guard':
      return debugHooks.evalGuard
        ? debugHooks.evalGuard(args[0], args[1], args[2], args[3], args[4], args[5])
        : args[0](args[1], args[2]);
    case 'mod':
      return debugHooks.runModifier
        ? debugHooks.runModifier(args[0], args[1], args[2], args[3], args[4])
        : args[0].f(args[1], args[2]);
    case 'init':
      return debugHooks.tracer?.({ type: 'INIT', state: args[0], context: args[1], event: args[2] });
    case 'enter':
      debugHooks.onEnter?.(args[0], args[1], args[2], args[3], args[4]);
      return debugHooks.tracer?.({
        type: 'ENTER',
        to: args[1],
        context: args[2],
        prevContext: args[3],
        event: args[4],
      });
    case 'imm':
      return debugHooks.tracer?.({
        type: 'IMMEDIATE',
        from: args[0],
        to: args[1],
        context: args[2],
      });
    case 'out':
      return debugHooks.tracer?.({
        type: 'OUTPUTS',
        state: args[0],
        context: args[1],
        outputs: args[2],
      });
    case 'in':
      return debugHooks.tracer?.({
        type: 'INPUT',
        state: args[0],
        event: args[1],
        payload: args[2],
        context: args[3],
      });
    case 'fail':
      return debugHooks.onAllGuardsFailed?.(args[0], args[1], args[2]);
    case 'unhandled':
      return debugHooks.onUnhandledEvent?.(args[0], args[1]);
  }
}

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

function isUnguarded(t: { readonly m: TransitionModifier<any, any, any>[] }): boolean {
  for (const mod of t.m) {
    if (mod.k === ModifierKind.Guard) return false;
  }
  return true;
}

function modifierKindLabel(k: ModifierKind): string {
  switch (k) {
    case ModifierKind.Guard:
      return 'guard';
    case ModifierKind.Reduce:
      return 'reduce';
    case ModifierKind.Action:
      return 'action';
    case ModifierKind.Output:
      return 'output';
    case ModifierKind.Transduce:
      return 'transduce';
  }
}

function checkTransitionList(
  list: ReadonlyArray<{ readonly to: string; readonly m: TransitionModifier<any, any, any>[] }>,
  stateName: string,
  evName: string | undefined,
  states: StatesMap,
  violations: ContractViolation[],
  onUnguarded?: (t: { readonly to: string; readonly m: TransitionModifier<any, any, any>[] }) => void,
): boolean {
  let hasUnguarded = false;
  let seenUnguarded = false;
  for (const t of list) {
    if (!(t.to in states)) {
      violations.push({
        name: 'allTargetStatesDeclared',
        severity: 'error',
        state: stateName,
        event: evName,
        target: t.to,
        message: `Cannot transition from ${stateName} to unknown state: ${t.to}`,
      });
    }
    if (seenUnguarded) {
      violations.push({
        name: 'noShadowedTransitions',
        severity: 'warn',
        state: stateName,
        event: evName,
        target: t.to,
        message: evName
          ? `Transition on "${evName}" to "${t.to}" in state "${stateName}" is shadowed by an earlier unguarded transition.`
          : `Immediate transition to "${t.to}" in state "${stateName}" is shadowed by an earlier unguarded immediate transition.`,
      });
    }
    if (isUnguarded(t)) {
      hasUnguarded = true;
      seenUnguarded = true;
      onUnguarded?.(t);
    }
  }
  return hasUnguarded;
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

    // Track unguarded immediate graph for cycles
    const unguardedImmEdges = new Map<string, string[]>();

    for (const stateName of stateNames) {
      const stateDef = states[stateName]!;

      // Transitions (4. allTargetStatesDeclared, 8. noShadowedTransitions)
      for (const evName of Object.keys(stateDef.transitions)) {
        checkTransitionList(
          stateDef.transitions[evName]!,
          stateName,
          evName,
          states,
          violations,
        );
      }

      // Immediates (4, 5. noStationaryImmediate, 8)
      const hasUnguardedImm = checkTransitionList(
        stateDef.immediates,
        stateName,
        undefined,
        states,
        violations,
        (imm) => {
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
        },
      );

      // Watchers (4. allTargetStatesDeclared)
      checkTransitionList(stateDef.watchers, stateName, undefined, states, violations);

      // 7. noCompetingWithUnguardedImmediate
      if (
        hasUnguardedImm &&
        (Object.keys(stateDef.transitions).length > 0 ||
          stateDef.watchers.length > 0 ||
          stateDef.invokeKind !== InvokeKind.None)
      ) {
        violations.push({
          name: 'noCompetingWithUnguardedImmediate',
          severity: 'warn',
          state: stateName,
          message: `State "${stateName}" has an unguarded immediate transition alongside transitions, watchers, or invoke, which will be bypassed.`,
        });
      }

      // 10. validInvokeContracts
      if (stateDef.invokeKind === InvokeKind.Function) {
        if (stateDef.transitions['error'] === undefined) {
          violations.push({
            name: 'validInvokeContracts',
            severity: 'warn',
            state: stateName,
            message: `When using invoke [current state: ${stateName}] with Promise-returning function, you need to add 'error' transition. Otherwise, signalFSM will silently discard rejected errors.`,
          });
        }
      } else if (stateDef.invokeKind === InvokeKind.Machine) {
        if (stateDef.transitions['done'] !== undefined) {
          const childStates = (stateDef.invokeSource as MachineDef<any, any, any>).states;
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
          } else if (!visited.has(next)) {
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
      const enqueue = (list: ReadonlyArray<{ readonly to: string }>) => {
        for (const item of list) {
          if (item.to in states && !seen.has(item.to)) {
            seen.add(item.to);
            queue.push(item.to);
          }
        }
      };
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const def = states[cur];
        if (!def) continue;
        for (const ev of Object.keys(def.transitions)) enqueue(def.transitions[ev]!);
        enqueue(def.immediates);
        enqueue(def.watchers);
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
  const { failingContracts } = checkContracts({ initial, states } as MachineDef<any, any, any>);

  for (const v of failingContracts) {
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
  setDebugHook(dispatchDebug);
}

let activeStrictGuard = false;
let activeWrapErrors = false;
let activeThrowOnUnhandled = false;

function throwTraced(
  err: unknown,
  stateName: string,
  eventName: string | null,
  ctx: unknown,
): never {
  debugHooks.tracer?.({
    type: 'ERROR',
    error: err instanceof Error ? err : new Error(String(err)),
    state: stateName,
    event: eventName ?? undefined,
    context: ctx,
  });
  throw err;
}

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
          throwTraced(wrapped, stateName, eventName, ctx);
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
          throwTraced(err, stateName, eventName, ctx);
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
          throwTraced(wrapped, stateName, eventName, ctx);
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
  if (options.validateMachine !== undefined) {
    debugHooks.onCreate = options.validateMachine
      ? (initial, states) => defaultValidateMachine(initial, states, options.validateMachine === 'warn')
      : undefined;
  }

  if (options.throwOnUnhandledEvent !== undefined) {
    activeThrowOnUnhandled = options.throwOnUnhandledEvent;
  }

  if (options.onEnter !== undefined) {
    debugHooks.onEnter =
      options.onEnter === true
        ? createConsoleLogger(options.logger)
        : options.onEnter || undefined;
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

  if (options.tracer !== undefined) {
    debugHooks.tracer =
      options.tracer === true ? createConsoleTracer(options.logger) : options.tracer || undefined;
  }

  syncDebugExecutionHooks();
  setDebugHook(dispatchDebug);
}

/**
 * Reset all global {@link debugHooks} back to `undefined`.
 */
export function resetDebug(): void {
  activeStrictGuard = false;
  activeWrapErrors = false;
  activeThrowOnUnhandled = false;
  for (const k of Object.keys(debugHooks) as (keyof DebugHooks)[]) {
    debugHooks[k] = undefined;
  }
  setDebugHook(undefined);
}

// Activate strict graph validation and unhandled-event checks on side-effect import
configureDebug({
  validateMachine: true,
  throwOnUnhandledEvent: true,
});
