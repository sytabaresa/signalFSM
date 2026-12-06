/**
 * Default public entry point for `@signal-fsm/core` (and `signal-fsm`).
 * Re-exports ergonomic `compat` constructors, pure kernel, history composition, micro-signals, and core types.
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
  output,
  transduce,
  NO_OUTPUT,
  isMachine,
  debugHooks,
} from './machine.js';

export {
  initialSnapshot,
  transitionStep,
  interpretPure,
  createPureMachine,
} from './pure.js';

export {
  SHALLOW,
  DEEP,
  HISTORY_KEY,
  historyState,
  shallowHistory,
  deepHistory,
  compound,
  composeRegions,
  isInRegion,
  getHistorySnapshot,
} from './history.js';

export type {
  HistoryType,
  HistorySnapshot,
  ComposeRegionsOptions,
  InlineRegionConfig,
  CompoundRegionDef,
  RegionInputMap,
} from './history.js';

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
  TransduceFunction,
  TransducerResult,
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
  OutputOf,
  ChildMachineOf,
  MachineSnapshot,
  PureOptions,
  PureStepResult,
  PureMachine,
  SendFunction,
  DirectSendFunction,
  CommandApi,
  CommandHandlers,
  ServiceSnapshot,
  OnChangeCallback,
  OnOutputCallback,
  InterpretMode,
  InterpretOptions,
  Service,
  ContractSeverity,
  ContractViolation,
  ContractsReport,
  TraceMessageType,
  TraceMachineSnapshot,
  TraceMessage,
  RuntimeErrorDetails,
  DebugHooks,
} from './types.js';
