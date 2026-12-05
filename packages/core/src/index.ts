/**
 * Default public entry point for `@signal-fsm/core` (and `signal-fsm`).
 * Re-exports the ergonomic `compat` constructors alongside micro-signals and core types.
 */

export {
  signal,
  computed,
  effect,
  batch,
  untrack,
} from './signals.js';

export {
  final,
  transition,
  immediate,
  guard,
  reduce,
  action,
  isMachine,
  debugHooks,
} from './machine.js';

export {
  createMachine,
  state,
  watch,
  invoke,
  interpret,
  isSignal,
} from './compat.js';

export type {
  ReadonlySignal,
  WritableSignal,
  SignalHandle,
  ComputedHandle,
  SignalAdapter,
  InvokeMeta,
  ContextFactory,
  ContextInit,
  GuardFunction,
  ReduceFunction,
  ActionFunction,
  Guard,
  Reducer,
  Action,
  TransitionModifier,
  TransitionDef,
  ImmediateDef,
  WatchDef,
  StateItem,
  StateDef,
  StatesMap,
  MachineDef,
  StateOf,
  ContextOf,
  EventsOf,
  ChildMachineOf,
  SendEvent,
  SendFunction,
  DirectSendFunction,
  ServiceSnapshot,
  OnChangeCallback,
  InterpretOptions,
  Service,
  DebugHooks,
} from './types.js';

