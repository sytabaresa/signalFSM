import { appendOutputs, debugHooks, isMachine } from './machine.js';
import type {
  CompiledTransition,
  ContractsReport,
  ContractViolation,
  DebugHooks,
  MachineDef,
  RuntimeErrorDetails,
  StatesMap,
  TraceMessage,
  TransitionModifier,
} from './types.js';

/** Trace message type constants modeled after Kingly's DevTool tracer protocol. */
export const INIT_MSG = 'INIT' as const;
export const INPUT_MSG = 'INPUT' as const;
export const GUARD_MSG = 'GUARD' as const;
export const IMMEDIATE_MSG = 'IMMEDIATE' as const;
export const ENTER_MSG = 'ENTER' as const;
export const OUTPUTS_MSG = 'OUTPUTS' as const;
export const WARN_MSG = 'WARN' as const;
export const ERROR_MSG = 'ERROR' as const;
export const CONTRACTS_MSG = 'CONTRACTS' as const;

/**
 * Structured runtime or contract error modeled after `KinglyError`.
 * Carries rich context (`code`, `when`, `state`, `event`, `payload`, `context`, `fnName`, `probableCause`, `info`).
 */
export class SignalFsmError extends Error {
  readonly code: string;
  readonly when: string;
  readonly state?: string;
  readonly event?: string | null;
  readonly payload?: unknown;
  readonly context?: unknown;
  readonly fnName?: string;
  readonly probableCause?: string;
  readonly info?: Record<string, unknown>;
  declare readonly cause?: unknown;

  constructor(details: RuntimeErrorDetails) {
    super(details.message);
    this.name = 'SignalFsmError';
    this.code = details.code;
    this.when = details.when;
    this.state = details.state;
    this.event = details.event;
    this.payload = details.payload;
    this.context = details.context;
    this.fnName = details.fnName;
    this.probableCause = details.probableCause;
    this.info = details.info;
    if (details.cause !== undefined) {
      (this as { cause?: unknown }).cause = details.cause;
    }
  }
}

/** Configuration options for {@link configureDebug}. */
export interface DebugOptions {
  /** Validate core graph integrity and `invoke` error transitions at `createMachine` time. */
  validateMachine?: boolean;
  /**
   * Run the full Kingly-inspired structural contract suite at `createMachine` time:
   * - `true` / `'warn'`: throw `SignalFsmError` on `'error'` contracts and log `'warning'` contracts.
   * - `'strict'`: throw `SignalFsmError` if any `'error'` or `'warning'` contract fails.
   * - `false`: disable full contract checking.
   */
  checkContracts?: boolean | 'strict' | 'warn';
  /** Throw an `Error` when `send(...)` receives an event unhandled in the active state. */
  throwOnUnhandledEvent?: boolean;
  /** Verify guard predicates strictly return `boolean` (Kingly `INVALID_PREDICATE_EXECUTED`). */
  strictGuardReturn?: boolean;
  /** Wrap runtime exceptions in guards/reducers/actions/outputs/contextInit into `SignalFsmError`. */
  wrapErrors?: boolean;
  /** Log state transitions to `logger`, or supply a custom `onEnter` hook. */
  onEnter?: DebugHooks['onEnter'] | boolean;
  /** Supply a structured DevTool `tracer` callback, or `true` to log trace messages to `logger`. */
  tracer?: DebugHooks['tracer'] | boolean;
  /** Override the maximum consecutive immediate/invoke steps before throwing a loop error. */
  maxImmediateSteps?: number;
  /** Custom logger implementing `log`, `warn`, `groupCollapsed`, and `groupEnd`. */
  logger?: Pick<Console, 'log' | 'warn' | 'groupCollapsed' | 'groupEnd'>;
}

function hasGuard(t: CompiledTransition): boolean {
  for (let i = 0; i < t.m.length; i++) {
    if (t.m[i]!.k === 0) return true;
  }
  return false;
}

function isHistoryPseudoName(name: string): boolean {
  return name.endsWith('.$H') || name.endsWith('.$H*');
}

function historyRegionOf(pseudoName: string): string {
  if (pseudoName.endsWith('.$H*')) return pseudoName.slice(0, -4);
  return pseudoName.slice(0, -3);
}

/**
 * Evaluate all structural contracts on `states` + `initial` (modeled after Kingly's `fsmContracts`).
 * Collects every `'error'` and `'warning'` violation without short-circuiting on the first failure.
 * @param machineOrInitial - Either a compiled `MachineDef` or `initial` state name.
 * @param maybeStates - `StatesMap` when called with `(initial, states)`.
 * @returns Structured {@link ContractsReport}.
 */
export function checkContracts(
  machineOrInitial: MachineDef<any, any, any> | string,
  maybeStates?: StatesMap,
): ContractsReport {
  const initial =
    typeof machineOrInitial === 'string' ? machineOrInitial : machineOrInitial.initial;
  const states =
    typeof machineOrInitial === 'string' ? (maybeStates ?? {}) : machineOrInitial.states;

  const violations: ContractViolation[] = [];
  const stateNames = Object.keys(states);

  // C1. At least one state declared
  if (stateNames.length === 0) {
    violations.push({
      name: 'atLeastOneState',
      severity: 'error',
      message: 'Machine configuration must define at least one state.',
    });
    const report: ContractsReport = { isFulfilled: false, failingContracts: violations };
    debugHooks.tracer?.({ type: CONTRACTS_MSG, info: report });
    return report;
  }

  // C2. Valid non-empty state names
  const emptyNames = stateNames.filter((s) => s.trim().length === 0);
  if (emptyNames.length > 0) {
    violations.push({
      name: 'validStateNames',
      severity: 'error',
      message: 'State names must be non-empty strings.',
      info: { invalidStates: emptyNames },
    });
  }

  // C3. Initial state must be declared and cannot be a history pseudo-state
  if (!(initial in states)) {
    violations.push({
      name: 'isInitialStateDeclared',
      severity: 'error',
      message: `Initial state [${initial}] is not a known state.`,
      info: { initial, declaredStates: stateNames },
    });
  } else if (isHistoryPseudoName(initial)) {
    violations.push({
      name: 'validInitialState',
      severity: 'error',
      message: `Initial state [${initial}] cannot be a history pseudo-state.`,
      info: { initial },
    });
  }

  const incomingCount: Record<string, number> = Object.create(null);
  for (let i = 0; i < stateNames.length; i++) {
    incomingCount[stateNames[i]!] = 0;
  }
  if (initial in incomingCount) {
    incomingCount[initial]!++;
  }

  const unguardedImmNext: Record<string, string> = Object.create(null);

  for (let i = 0; i < stateNames.length; i++) {
    const stateName = stateNames[i]!;
    const stateDef = states[stateName]!;

    // C4. History pseudo-state target validity
    if (isHistoryPseudoName(stateName)) {
      const region = historyRegionOf(stateName);
      const hasRegion = stateNames.some(
        (s) => s === region || (s.startsWith(`${region}.`) && !isHistoryPseudoName(s)),
      );
      if (!hasRegion) {
        violations.push({
          name: 'isHistoryStatesCompoundStates',
          severity: 'error',
          message: `History pseudo-state [${stateName}] does not correspond to a compound region [${region}].`,
          info: { historyState: stateName, region },
        });
      }
      if (Object.keys(stateDef.transitions).length > 0) {
        violations.push({
          name: 'validHistoryPseudoState',
          severity: 'error',
          message: `History pseudo-state [${stateName}] must only contain immediate routing transitions.`,
          info: { historyState: stateName },
        });
      }
    }

    // Check event transitions
    const evNames = Object.keys(stateDef.transitions);
    for (let eIdx = 0; eIdx < evNames.length; eIdx++) {
      const evName = evNames[eIdx]!;
      const candidates = stateDef.transitions[evName]!;
      let seenUnguarded = false;

      for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
        const cand = candidates[cIdx]!;
        if (!(cand.to in states)) {
          violations.push({
            name: 'allTargetStatesDeclared',
            severity: 'error',
            message: `Cannot transition from ${stateName} to unknown state: ${cand.to}`,
            info: { from: stateName, event: evName, to: cand.to },
          });
        } else if (cand.to !== stateName) {
          incomingCount[cand.to]!++;
        }

        if (seenUnguarded) {
          violations.push({
            name: 'noShadowedTransitions',
            severity: 'warning',
            message: `Transition #${cIdx} for event "${evName}" in state "${stateName}" is unreachable because an earlier transition for "${evName}" is unguarded.`,
            info: { state: stateName, event: evName, shadowedIndex: cIdx, to: cand.to },
          });
        }
        if (!hasGuard(cand)) {
          seenUnguarded = true;
        }
      }
    }

    // Check immediate transitions
    let seenUnguardedImm = false;
    for (let mIdx = 0; mIdx < stateDef.immediates.length; mIdx++) {
      const imm = stateDef.immediates[mIdx]!;
      if (!(imm.to in states)) {
        violations.push({
          name: 'allTargetStatesDeclared',
          severity: 'error',
          message: `Cannot transition from ${stateName} to unknown state: ${imm.to}`,
          info: { from: stateName, immediate: true, to: imm.to },
        });
      } else if (imm.to !== stateName) {
        incomingCount[imm.to]!++;
      }

      if (seenUnguardedImm) {
        violations.push({
          name: 'noShadowedTransitions',
          severity: 'warning',
          message: `Immediate transition #${mIdx} in state "${stateName}" is unreachable because an earlier immediate transition is unguarded.`,
          info: { state: stateName, shadowedIndex: mIdx, to: imm.to },
        });
      }

      const guarded = hasGuard(imm);
      if (!guarded) {
        seenUnguardedImm = true;
        if (unguardedImmNext[stateName] === undefined) {
          unguardedImmNext[stateName] = imm.to;
        }
        // C5. Stationary eventless self-loop (Kingly contract)
        if (imm.to === stateName) {
          violations.push({
            name: 'noStationaryImmediate',
            severity: 'error',
            message: `Eventless (immediate) transition in state "${stateName}" cannot return to the same state without a guard (guaranteed infinite loop).`,
            info: { state: stateName },
          });
        }
      }
    }

    // C6. Competing transitions/watchers/invoke alongside an unguarded immediate (Kingly T11)
    if (
      seenUnguardedImm &&
      (evNames.length > 0 || stateDef.watchers.length > 0 || stateDef.invokeKind !== 0)
    ) {
      violations.push({
        name: 'validEventLessTransitions',
        severity: 'warning',
        message: `State "${stateName}" defines an unguarded immediate transition alongside competing transitions, watchers, or invocations that can never run.`,
        info: {
          state: stateName,
          events: evNames,
          watchers: stateDef.watchers.length,
          invokeKind: stateDef.invokeKind,
        },
      });
    }

    // C7. Invoke contracts
    if (stateDef.invokeKind === 1) {
      if (stateDef.transitions['error'] === undefined) {
        violations.push({
          name: 'invokeErrorTransition',
          severity: 'warning',
          message: `When using invoke [current state: ${stateName}] with Promise-returning function, you need to add 'error' transition. Otherwise, signalFSM will silently discard rejected errors.`,
          info: { state: stateName },
        });
      }
    } else if (stateDef.invokeKind === 2 && isMachine(stateDef.invokeSource)) {
      const childStates = stateDef.invokeSource.states;
      const childHasFinal = Object.keys(childStates).some((k) => childStates[k]?.final);
      const parentHasDone = stateDef.transitions['done'] !== undefined;
      if (!childHasFinal && parentHasDone) {
        violations.push({
          name: 'validChildMachineDoneContract',
          severity: 'warning',
          message: `State "${stateName}" declares a 'done' transition for an invoked child machine that has no final() state.`,
          info: { state: stateName },
        });
      } else if (childHasFinal && !parentHasDone) {
        violations.push({
          name: 'validChildMachineDoneContract',
          severity: 'warning',
          message: `State "${stateName}" invokes a child machine with final() state(s) but defines no 'done' transition.`,
          info: { state: stateName },
        });
      }
    }
  }

  // C8. Detect static unguarded immediate cycles (A -> B -> A)
  const visitState: Record<string, number> = Object.create(null); // 1 = visiting, 2 = visited
  for (let i = 0; i < stateNames.length; i++) {
    const start = stateNames[i]!;
    if (visitState[start]) continue;
    const path: string[] = [];
    let cur: string | undefined = start;
    while (cur !== undefined && cur in states) {
      if (visitState[cur] === 1) {
        if (cur !== unguardedImmNext[cur]) {
          const cycleStart = path.indexOf(cur);
          const cycle = path.slice(cycleStart).concat(cur);
          violations.push({
            name: 'noImmediateCycles',
            severity: 'error',
            message: `Static unguarded immediate transition cycle detected: ${cycle.join(' -> ')}`,
            info: { cycle },
          });
        }
        break;
      }
      if (visitState[cur] === 2) break;
      visitState[cur] = 1;
      path.push(cur);
      cur = unguardedImmNext[cur];
    }
    for (let j = 0; j < path.length; j++) {
      visitState[path[j]!] = 2;
    }
  }

  // C9. Unreachable states (excluding history pseudo-states whose parent region exists)
  const unreachable = stateNames.filter(
    (s) => s !== initial && !isHistoryPseudoName(s) && incomingCount[s] === 0,
  );
  if (unreachable.length > 0) {
    violations.push({
      name: 'noUnreachableStates',
      severity: 'warning',
      message: `Found unreachable state(s) with no incoming transitions: ${unreachable.join(', ')}`,
      info: { unreachable },
    });
  }

  const report: ContractsReport = {
    isFulfilled: violations.length === 0,
    failingContracts: violations,
  };
  debugHooks.tracer?.({
    type: CONTRACTS_MSG,
    info: report,
  });
  return report;
}

/** Alias matching Kingly's `fsmContracts` export. */
export const fsmContracts = checkContracts;

function makeContractValidator(
  mode: 'basic' | 'warn' | 'strict',
  logger: Pick<Console, 'warn'> = console,
): (initial: string, states: StatesMap) => void {
  return (initial: string, states: StatesMap) => {
    const report = checkContracts(initial, states);
    if (report.isFulfilled) return;

    const errors = report.failingContracts.filter((v) => v.severity === 'error');
    const warnings = report.failingContracts.filter((v) => v.severity === 'warning');

    if (mode === 'basic') {
      for (let i = 0; i < warnings.length; i++) {
        if (warnings[i]!.name === 'invokeErrorTransition') {
          logger.warn(warnings[i]!.message);
        }
      }
      if (errors.length > 0) {
        const first = errors[0]!;
        throw new SignalFsmError({
          code: 'MACHINE_CONTRACT_ERROR',
          when: 'Validating machine definition in createMachine',
          message: first.message,
          state: initial,
          info: { failingContracts: errors },
        });
      }
      return;
    }

    if (mode === 'warn') {
      for (let i = 0; i < warnings.length; i++) {
        logger.warn(`[${warnings[i]!.name}] ${warnings[i]!.message}`);
      }
      if (errors.length > 0) {
        const first = errors[0]!;
        throw new SignalFsmError({
          code: 'MACHINE_CONTRACT_ERROR',
          when: 'Checking machine contracts in createMachine',
          message: first.message,
          state: initial,
          info: { failingContracts: report.failingContracts },
        });
      }
      return;
    }

    // mode === 'strict': fail on any error or warning violation
    const first = report.failingContracts[0]!;
    throw new SignalFsmError({
      code: 'MACHINE_CONTRACT_ERROR',
      when: 'Checking strict machine contracts in createMachine',
      message: `[${first.name}] ${first.message}`,
      state: initial,
      info: { failingContracts: report.failingContracts },
    });
  };
}

/**
 * Default handler throwing an informative error when an event has no transitions in the current state.
 */
function defaultOnUnhandledEvent(eventName: string, currentStateName: string): void {
  throw new SignalFsmError({
    code: 'UNHANDLED_EVENT',
    when: `Sending event ${eventName}`,
    message: `No transitions for event ${eventName} from the current state [${currentStateName}]`,
    state: currentStateName,
    event: eventName,
  });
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
 * Create a structured console DevTool tracer (modeled after Kingly's `devtool/index.js` tracer).
 * Logs `INIT`, `INPUT`, `GUARD`, `IMMEDIATE`, `ENTER`, `OUTPUTS`, `WARN`, `ERROR`, and `CONTRACTS`.
 * @param logger - Console-compatible logger (defaults to `console`).
 * @returns A {@link DebugHooks.tracer} callback.
 */
export function createConsoleTracer(
  logger: Pick<Console, 'log' | 'warn' | 'groupCollapsed' | 'groupEnd'> = console,
): NonNullable<DebugHooks['tracer']> {
  return (msg: TraceMessage) => {
    switch (msg.type) {
      case INIT_MSG:
        logger.log(`[FSM INIT] -> ${msg.machineState?.current ?? ''}`);
        break;
      case INPUT_MSG:
        logger.log(
          `[FSM INPUT] ${msg.event ?? ''} in [${msg.machineState?.current ?? ''}]`,
          msg.payload,
        );
        break;
      case GUARD_MSG:
        logger.log(
          `[FSM GUARD] ${msg.guard ?? '<anonymous>'} (${msg.from ?? ''} -> ${msg.to ?? ''}): ${msg.passed ? 'PASS' : 'FAIL'}`,
        );
        break;
      case IMMEDIATE_MSG:
        logger.log(`[FSM IMMEDIATE] ${msg.from ?? ''} -> ${msg.to ?? ''}`);
        break;
      case ENTER_MSG:
        logger.log(`[FSM ENTER] ${msg.to ?? ''}`);
        break;
      case OUTPUTS_MSG:
        logger.log(
          `[FSM OUTPUTS] in [${msg.machineState?.current ?? ''}]`,
          msg.outputs,
        );
        break;
      case WARN_MSG:
        logger.warn(`[FSM WARN] ${msg.message ?? ''}`);
        break;
      case ERROR_MSG:
        logger.warn(`[FSM ERROR] ${msg.message ?? ''}`, msg.error);
        break;
      case CONTRACTS_MSG:
        logger.log('[FSM CONTRACTS]', msg.info);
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

function fnNameOf(fn: Function): string {
  return fn.name || (fn as { displayName?: string }).displayName || '<anonymous>';
}

function debugMatchTransitions(
  list: CompiledTransition[],
  ctx: unknown,
  ev: unknown,
  machine?: MachineDef<any, any, any>,
  fromState?: string,
  eventName?: string | null,
): CompiledTransition | undefined {
  const tracer = debugHooks.tracer;
  const strict = debugHooks.strictGuardReturn;
  const wrap = debugHooks.wrapErrors;

  outerDebug: for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    for (let j = 0; j < t.m.length; j++) {
      const mod = t.m[j]!;
      if (mod.k === 0) {
        const gName = fnNameOf(mod.f);
        let res: unknown;
        try {
          res = mod.f(ctx, ev);
        } catch (err) {
          const wrapped = wrap
            ? new SignalFsmError({
                code: 'GUARD_THREW',
                when: `Executing guard predicate ${gName}`,
                message: `Exception thrown in guard "${gName}" from state "${fromState ?? ''}" on event "${eventName ?? 'immediate'}": ${err instanceof Error ? err.message : String(err)}`,
                state: fromState,
                event: eventName,
                payload: ev,
                context: ctx,
                fnName: gName,
                info: { target: t.to, guardIndex: j },
                cause: err,
              })
            : (err as Error);
          tracer?.({
            type: ERROR_MSG,
            machine,
            machineState: fromState ? { current: fromState, context: ctx } : undefined,
            event: eventName ?? undefined,
            payload: ev,
            error: wrapped,
            message: wrapped.message,
          });
          throw wrapped;
        }

        if (strict && typeof res !== 'boolean') {
          const invalidErr = new SignalFsmError({
            code: 'INVALID_GUARD_RETURN',
            when: `Executing guard predicate ${gName}`,
            message: `Guard "${gName}" in state "${fromState ?? ''}" did not return a boolean (returned ${typeof res}).`,
            state: fromState,
            event: eventName,
            payload: ev,
            context: ctx,
            fnName: gName,
            info: { returned: res, target: t.to, guardIndex: j },
          });
          tracer?.({
            type: ERROR_MSG,
            machine,
            machineState: fromState ? { current: fromState, context: ctx } : undefined,
            event: eventName ?? undefined,
            payload: ev,
            error: invalidErr,
            message: invalidErr.message,
          });
          throw invalidErr;
        }

        const passed = !!res;
        tracer?.({
          type: GUARD_MSG,
          machine,
          machineState: fromState ? { current: fromState, context: ctx } : undefined,
          from: fromState,
          to: t.to,
          event: eventName ?? undefined,
          payload: ev,
          guard: gName,
          passed,
        });

        if (!passed) continue outerDebug;
      }
    }
    return t;
  }
  return undefined;
}

function debugRunStepModifiers(
  m: TransitionModifier[],
  ctx: unknown,
  ev: unknown,
  outAcc: unknown[] | null,
  runActions: boolean,
  machine?: MachineDef<any, any, any>,
  fromState?: string,
  eventName?: string | null,
): { ctx: unknown; out: unknown[] | null } {
  const wrap = debugHooks.wrapErrors;
  const tracer = debugHooks.tracer;

  for (let i = 0; i < m.length; i++) {
    const mod = m[i]!;
    if (mod.k === 0) continue;
    const mName = fnNameOf(mod.f);
    const kindLabel =
      mod.k === 1 ? 'reduce' : mod.k === 2 ? 'action' : mod.k === 6 ? 'output' : 'transduce';
    try {
      if (mod.k === 1) {
        ctx = mod.f(ctx, ev);
      } else if (mod.k === 2) {
        if (runActions) mod.f(ctx, ev);
      } else if (mod.k === 6) {
        outAcc = appendOutputs(outAcc, mod.f(ctx, ev));
      } else if (mod.k === 7) {
        const res = mod.f(ctx, ev);
        if (!res || typeof res !== 'object' || !('context' in res)) {
          throw new SignalFsmError({
            code: 'INVALID_TRANSDUCE_RETURN',
            when: `Executing transduce function ${mName}`,
            message: `Transducer "${mName}" in state "${fromState ?? ''}" must return an object with a { context } property.`,
            state: fromState,
            event: eventName,
            payload: ev,
            context: ctx,
            fnName: mName,
            info: { returned: res },
          });
        }
        ctx = res.context;
        outAcc = appendOutputs(outAcc, res.outputs);
      }
    } catch (err) {
      const wrapped =
        wrap && !(err instanceof SignalFsmError)
          ? new SignalFsmError({
              code: 'MODIFIER_THREW',
              when: `Executing ${kindLabel} function ${mName}`,
              message: `Exception thrown in ${kindLabel} "${mName}" from state "${fromState ?? ''}" on event "${eventName ?? 'immediate'}": ${err instanceof Error ? err.message : String(err)}`,
              state: fromState,
              event: eventName,
              payload: ev,
              context: ctx,
              fnName: mName,
              info: { modifierKind: kindLabel, modifierIndex: i },
              cause: err,
            })
          : (err as Error);
      tracer?.({
        type: ERROR_MSG,
        machine,
        machineState: fromState ? { current: fromState, context: ctx } : undefined,
        event: eventName ?? undefined,
        payload: ev,
        error: wrapped,
        message: wrapped.message,
      });
      throw wrapped;
    }
  }
  return { ctx, out: outAcc };
}

function syncDebugInterceptors(): void {
  const needsIntercept = !!(
    debugHooks.tracer ||
    debugHooks.strictGuardReturn ||
    debugHooks.wrapErrors
  );
  debugHooks.match = needsIntercept ? debugMatchTransitions : undefined;
  debugHooks.runMods = needsIntercept ? debugRunStepModifiers : undefined;
}

/**
 * Configure global {@link debugHooks} for validation, contracts, unhandled events, error wrapping,
 * DevTool tracing, transition logging, and loop guards.
 * @param options - Partial debug configuration.
 */
export function configureDebug(options: DebugOptions = {}): void {
  const logger = options.logger ?? console;

  if (options.checkContracts === 'strict') {
    debugHooks.onCreate = makeContractValidator('strict', logger);
  } else if (options.checkContracts === true || options.checkContracts === 'warn') {
    debugHooks.onCreate = makeContractValidator('warn', logger);
  } else if (options.checkContracts === false && options.validateMachine === undefined) {
    debugHooks.onCreate = undefined;
  }

  if (options.validateMachine === true && !options.checkContracts) {
    debugHooks.onCreate = makeContractValidator('basic', logger);
  } else if (options.validateMachine === false && !options.checkContracts) {
    debugHooks.onCreate = undefined;
  }

  if (options.throwOnUnhandledEvent === true) {
    debugHooks.onUnhandledEvent = defaultOnUnhandledEvent;
  } else if (options.throwOnUnhandledEvent === false) {
    debugHooks.onUnhandledEvent = undefined;
  }

  if (options.strictGuardReturn !== undefined) {
    debugHooks.strictGuardReturn = options.strictGuardReturn;
    if (options.strictGuardReturn) {
      debugHooks.createError = (d) => new SignalFsmError(d);
    }
  }

  if (options.wrapErrors !== undefined) {
    debugHooks.wrapErrors = options.wrapErrors;
    if (options.wrapErrors) {
      debugHooks.createError = (d) => new SignalFsmError(d);
    }
  }

  if (options.onEnter === true) {
    debugHooks.onEnter = createConsoleLogger(logger);
  } else if (options.onEnter === false) {
    debugHooks.onEnter = undefined;
  } else if (typeof options.onEnter === 'function') {
    debugHooks.onEnter = options.onEnter;
  }

  if (options.tracer === true) {
    debugHooks.tracer = createConsoleTracer(logger);
    debugHooks.createError ??= (d) => new SignalFsmError(d);
  } else if (options.tracer === false) {
    debugHooks.tracer = undefined;
  } else if (typeof options.tracer === 'function') {
    debugHooks.tracer = options.tracer;
    debugHooks.createError ??= (d) => new SignalFsmError(d);
  }

  if (options.maxImmediateSteps !== undefined) {
    debugHooks.maxImmediateSteps = options.maxImmediateSteps;
  }

  syncDebugInterceptors();
}

/**
 * Reset all global {@link debugHooks} back to `undefined`.
 */
export function resetDebug(): void {
  debugHooks.onCreate = undefined;
  debugHooks.onEnter = undefined;
  debugHooks.onUnhandledEvent = undefined;
  debugHooks.tracer = undefined;
  debugHooks.match = undefined;
  debugHooks.runMods = undefined;
  debugHooks.strictGuardReturn = undefined;
  debugHooks.wrapErrors = undefined;
  debugHooks.createError = undefined;
  debugHooks.maxImmediateSteps = undefined;
}

// --- Diagram Exporters (PlantUML & Mermaid, inspired by Kingly's converter.js) ---

function formatTransitionLabel(eventName: string, mods: TransitionModifier[]): string {
  const guards: string[] = [];
  const effects: string[] = [];
  for (let i = 0; i < mods.length; i++) {
    const m = mods[i]!;
    const fn = m.f as { name?: string; displayName?: string; _hr?: number; _hp?: number };
    if (fn._hr || fn._hp) continue;
    const rawName = fn.name || fn.displayName || '';
    if (m.k === 0) {
      guards.push(rawName || 'guard');
    } else if (rawName) {
      effects.push(rawName);
    }
  }

  let label = eventName;
  if (guards.length > 0) {
    label = label ? `${label} [${guards.join(' && ')}]` : `[${guards.join(' && ')}]`;
  }
  if (effects.length > 0) {
    label = label ? `${label} / ${effects.join(', ')}` : `/ ${effects.join(', ')}`;
  }
  return label;
}

function sanitizeId(stateName: string): string {
  return stateName
    .replace(/\.\$H\*$/, '__H_deep')
    .replace(/\.\$H$/, '__H')
    .replace(/[^a-zA-Z0-9_]/g, '_');
}

function displayLabelOf(stateName: string): string {
  if (stateName.endsWith('.$H*')) return 'H*';
  if (stateName.endsWith('.$H')) return 'H';
  const lastDot = stateName.lastIndexOf('.');
  return lastDot >= 0 ? stateName.slice(lastDot + 1) : stateName;
}

/**
 * Convert a compiled {@link MachineDef} (including composed compound regions and `$H`/`$H*`
 * history pseudo-states) into a PlantUML state diagram string (modeled after Kingly's `toPlantUml`).
 * @param machine - Compiled state machine definition.
 * @returns PlantUML diagram source (`@startuml ... @enduml`).
 */
export function toPlantUml(machine: MachineDef<any, any, any>): string {
  const stateNames = Object.keys(machine.states);
  const lines: string[] = ['@startuml'];

  for (let i = 0; i < stateNames.length; i++) {
    const name = stateNames[i]!;
    lines.push(`state "${displayLabelOf(name)}" as ${sanitizeId(name)}`);
  }

  lines.push(`[*] --> ${sanitizeId(machine.initial)}`);

  for (let i = 0; i < stateNames.length; i++) {
    const from = stateNames[i]!;
    const fromId = sanitizeId(from);
    const def = machine.states[from]!;

    for (let j = 0; j < def.immediates.length; j++) {
      const imm = def.immediates[j]!;
      const lbl = formatTransitionLabel('', imm.m);
      lines.push(
        lbl
          ? `${fromId} --> ${sanitizeId(imm.to)} : ${lbl}`
          : `${fromId} --> ${sanitizeId(imm.to)}`,
      );
    }

    const evNames = Object.keys(def.transitions);
    for (let eIdx = 0; eIdx < evNames.length; eIdx++) {
      const evName = evNames[eIdx]!;
      const list = def.transitions[evName]!;
      for (let j = 0; j < list.length; j++) {
        const t = list[j]!;
        const lbl = formatTransitionLabel(evName, t.m);
        lines.push(
          lbl
            ? `${fromId} --> ${sanitizeId(t.to)} : ${lbl}`
            : `${fromId} --> ${sanitizeId(t.to)}`,
        );
      }
    }

    if (def.final) {
      lines.push(`${fromId} --> [*]`);
    }
  }

  lines.push('@enduml');
  return lines.join('\n');
}

/**
 * Convert a compiled {@link MachineDef} into a Mermaid `stateDiagram-v2` string.
 * @param machine - Compiled state machine definition.
 * @returns Mermaid `stateDiagram-v2` source.
 */
export function toMermaid(machine: MachineDef<any, any, any>): string {
  const stateNames = Object.keys(machine.states);
  const lines: string[] = ['stateDiagram-v2'];

  for (let i = 0; i < stateNames.length; i++) {
    const name = stateNames[i]!;
    const id = sanitizeId(name);
    const display = displayLabelOf(name);
    if (id !== name || display !== name) {
      lines.push(`  state "${name} (${display})" as ${id}`);
    }
  }

  lines.push(`  [*] --> ${sanitizeId(machine.initial)}`);

  for (let i = 0; i < stateNames.length; i++) {
    const from = stateNames[i]!;
    const fromId = sanitizeId(from);
    const def = machine.states[from]!;

    for (let j = 0; j < def.immediates.length; j++) {
      const imm = def.immediates[j]!;
      const lbl = formatTransitionLabel('immediate', imm.m);
      lines.push(`  ${fromId} --> ${sanitizeId(imm.to)} : ${lbl}`);
    }

    const evNames = Object.keys(def.transitions);
    for (let eIdx = 0; eIdx < evNames.length; eIdx++) {
      const evName = evNames[eIdx]!;
      const list = def.transitions[evName]!;
      for (let j = 0; j < list.length; j++) {
        const t = list[j]!;
        const lbl = formatTransitionLabel(evName, t.m);
        lines.push(`  ${fromId} --> ${sanitizeId(t.to)} : ${lbl}`);
      }
    }

    if (def.final) {
      lines.push(`  ${fromId} --> [*]`);
    }
  }

  return lines.join('\n');
}

// Activate strict graph validation and unhandled-event checks on side-effect import
configureDebug({
  validateMachine: true,
  throwOnUnhandledEvent: true,
});
