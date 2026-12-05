import { debugHooks } from './machine.js';
import type { DebugHooks, MachineDef, StatesMap } from './types.js';

/** Configuration options for {@link configureDebug}. */
export interface DebugOptions {
  /** Validate reachable target states and `invoke` error transitions at `createMachine` time. */
  validateMachine?: boolean;
  /** Throw an `Error` when `send(...)` receives an event unhandled in the active state. */
  throwOnUnhandledEvent?: boolean;
  /** Log state transitions to `logger`, or supply a custom `onEnter` hook. */
  onEnter?: DebugHooks['onEnter'] | boolean;
  /** Override the maximum consecutive immediate/invoke steps before throwing a loop error. */
  maxImmediateSteps?: number;
  /** Custom logger implementing `log`, `warn`, `groupCollapsed`, and `groupEnd`. */
  logger?: Pick<Console, 'log' | 'warn' | 'groupCollapsed' | 'groupEnd'>;
}

/**
 * Validate machine graph integrity: ensures `initial` exists, all transition targets exist,
 * and function-invoking states declare an `'error'` transition.
 * @param initial - Initial state name.
 * @param states - Compiled states map.
 */
function defaultValidateMachine(initial: string, states: StatesMap): void {
  if (!(initial in states)) {
    throw new Error(`Initial state [${initial}] is not a known state.`);
  }
  for (const stateName of Object.keys(states)) {
    const stateDef = states[stateName]!;
    for (const evName of Object.keys(stateDef.transitions)) {
      const candidates = stateDef.transitions[evName]!;
      for (const { to } of candidates) {
        if (!(to in states)) {
          throw new Error(`Cannot transition from ${stateName} to unknown state: ${to}`);
        }
      }
    }
    for (const imm of stateDef.immediates) {
      if (!(imm.to in states)) {
        throw new Error(`Cannot transition from ${stateName} to unknown state: ${imm.to}`);
      }
    }
    if (stateDef.invokeKind === 1) {
      const hasError = stateDef.transitions['error'] !== undefined;
      if (!hasError) {
        console.warn(
          `When using invoke [current state: ${stateName}] with Promise-returning function, you need to add 'error' transition. Otherwise, signalFSM will silently discard rejected errors.`,
        );
      }
    }
  }
}

/**
 * Default handler throwing an informative error when an event has no transitions in the current state.
 * @param eventName - Unhandled event name.
 * @param currentStateName - Active state name.
 */
function defaultOnUnhandledEvent(eventName: string, currentStateName: string): void {
  throw new Error(
    `No transitions for event ${eventName} from the current state [${currentStateName}]`,
  );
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
 * Enable grouped console logging for every state transition across all running machines.
 * @param logger - Console-compatible logger (defaults to `console`).
 */
export function enableLogging(
  logger: Pick<Console, 'log' | 'groupCollapsed' | 'groupEnd'> = console,
): void {
  debugHooks.onEnter = createConsoleLogger(logger);
}

/**
 * Configure global {@link debugHooks} for validation, unhandled events, transition logging, and loop guards.
 * @param options - Partial debug configuration.
 */
export function configureDebug(options: DebugOptions = {}): void {
  if (options.validateMachine === true) {
    debugHooks.onCreate = defaultValidateMachine;
  } else if (options.validateMachine === false) {
    debugHooks.onCreate = undefined;
  }

  if (options.throwOnUnhandledEvent === true) {
    debugHooks.onUnhandledEvent = defaultOnUnhandledEvent;
  } else if (options.throwOnUnhandledEvent === false) {
    debugHooks.onUnhandledEvent = undefined;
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
}

/**
 * Reset all global {@link debugHooks} back to `undefined`.
 */
export function resetDebug(): void {
  debugHooks.onCreate = undefined;
  debugHooks.onEnter = undefined;
  debugHooks.onUnhandledEvent = undefined;
  debugHooks.maxImmediateSteps = undefined;
}

// Activate strict graph validation and unhandled-event checks on side-effect import
configureDebug({
  validateMachine: true,
  throwOnUnhandledEvent: true,
});

