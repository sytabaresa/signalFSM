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
  NO_OUTPUT,
  final,
  transition,
  immediate,
  guard,
  reduce,
  action,
  output,
  transduce,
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
  OutputFactory,
  TransducerResult,
  TransduceFunction,
  Guard,
  Reducer,
  Action,
  Output,
  Transducer,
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
  OutputOf,
  SendFunction,
  ServiceSnapshot,
  OnChangeCallback,
  InterpretOptions,
  Service,
  TraceMessage,
  ContractViolation,
  ContractReport,
  DebugHooks,
} from './types.js';

