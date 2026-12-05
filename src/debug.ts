import { debugHooks } from './machine.js';
import type { DebugHooks, MachineDef, StatesMap } from './types.js';

export interface DebugOptions {
  validateMachine?: boolean;
  throwOnUnhandledEvent?: boolean;
  onEnter?: DebugHooks['onEnter'] | boolean;
  maxImmediateSteps?: number;
  logger?: Pick<Console, 'log' | 'warn' | 'groupCollapsed' | 'groupEnd'>;
}

function defaultValidateMachine(initial: string, states: StatesMap): void {
  if (!(initial in states)) {
    throw new Error(`Initial state [${initial}] is not a known state.`);
  }
  for (const stateName of Object.keys(states)) {
    const stateDef = states[stateName]!;
    for (const candidates of Object.values(stateDef.transitions)) {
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
    for (const w of stateDef.watchers) {
      if (w.transition !== null && !(w.transition.to in states)) {
        throw new Error(
          `Cannot transition from ${stateName} to unknown state: ${w.transition.to}`,
        );
      }
    }
    if (stateDef.invokeKind === 'fn') {
      const hasError = stateDef.transitions['error'] !== undefined;
      if (!hasError) {
        console.warn(
          `When using invoke [current state: ${stateName}] with Promise-returning function, you need to add 'error' transition. Otherwise, signalFSM will silently discard rejected errors.`,
        );
      }
    }
  }
}

function defaultOnUnhandledEvent(eventName: string, currentStateName: string): void {
  throw new Error(
    `No transitions for event ${eventName} from the current state [${currentStateName}]`,
  );
}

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

export function enableLogging(
  logger: Pick<Console, 'log' | 'groupCollapsed' | 'groupEnd'> = console,
): void {
  debugHooks.onEnter = createConsoleLogger(logger);
}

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

