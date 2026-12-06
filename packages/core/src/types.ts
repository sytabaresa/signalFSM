import type { ReadonlySignal } from './signals.js';

export type { ReadonlySignal, WritableSignal } from './signals.js';

// --- Reactive Adapter Interface ---

/** Minimal mutable signal handle required by {@link SignalAdapter}. */
export interface SignalHandle<T> {
  /** Read the current value and register a reactive dependency. */
  get(): T;
  /** Read the current value without tracking. */
  peek(): T;
  /** Update the stored value. */
  set(next: T): void;
}

/** Minimal derived signal handle required by {@link SignalAdapter}. */
export interface ComputedHandle<T> {
  /** Read the derived value and register a reactive dependency. */
  get(): T;
  /** Read the derived value without tracking. */
  peek(): T;
}

/** Adapter contract allowing `signalFSM` to run on external reactive engines (Solid, Preact, Vue, etc.). */
export interface SignalAdapter {
  /** Create a mutable reactive signal. */
  signal<T>(initial: T): SignalHandle<T>;
  /** Create a derived reactive value. */
  computed<T>(fn: () => T): ComputedHandle<T>;
  /** Register a reactive side effect and return its disposal function. */
  effect(fn: () => void | (() => void)): () => void;
  /** Batch multiple signal updates into a single flush. */
  batch<T>(fn: () => T): T;
  /** Execute a function without tracking reactive reads. */
  untrack<T>(fn: () => T): T;
}

// --- Invoke Metadata & Context Initializers ---

/** Metadata passed as the third argument to invoked async functions. */
export interface InvokeMeta {
  /** Lazily instantiated `AbortSignal` aborted when exiting the state or disposing the service. */
  readonly signal: AbortSignal;
  /** Register custom teardown logic to run when exiting the invoked state or disposing. */
  onCleanup(fn: () => void): void;
}

/** Factory function that creates an initial context object from `initialContext` and `event`. */
export type ContextFactory<C, Initial = any, Event = any> = (
  initialContext: Initial,
  event?: Event,
) => C;

/** Either a {@link ContextFactory} function or a static context template object. */
export type ContextInit<C> = ContextFactory<C> | C;

// --- Modifier & Transition Functions ---

/** Predicate deciding whether a candidate transition may fire. */
export type GuardFunction<C = any, E = any> = (context: C, event: E) => boolean;
/** Pure function returning the next machine context during a transition. */
export type ReduceFunction<C = any, E = any> = (context: C, event: E) => C;
/** Side-effect function executed during a transition (return value is discarded). */
export type ActionFunction<C = any, E = any> = (context: C, event: E) => unknown;
/** Pure output factory returning one or more declarative commands/outputs during a transition. */
export type OutputFactory<C = any, E = any, O = any> = (context: C, event: E) => O;

/** Result returned by a Kingly-style {@link TransduceFunction}. */
export interface TransducerResult<C = any, O = any> {
  readonly context: C;
  readonly outputs?: O;
}

/** Pure Mealy transducer computing both next `context` and declarative `outputs` in one pass. */
export type TransduceFunction<C = any, E = any, O = any> = (
  context: C,
  event: E,
) => TransducerResult<C, O>;

/** Compiled guard modifier (`k: 0`). */
export interface Guard<C = any, E = any> {
  readonly k: 0;
  readonly f: GuardFunction<C, E>;
}

/** Compiled reducer modifier (`k: 1`). */
export interface Reducer<C = any, E = any> {
  readonly k: 1;
  readonly f: ReduceFunction<C, E>;
}

/** Compiled action modifier (`k: 2`). */
export interface Action<C = any, E = any> {
  readonly k: 2;
  readonly f: ActionFunction<C, E>;
}

/** Compiled pure output modifier (`k: 6`). */
export interface Output<C = any, E = any, O = any> {
  readonly k: 6;
  readonly f: OutputFactory<C, E, O>;
  readonly _out?: O;
}

/** Compiled pure transducer modifier (`k: 7`). */
export interface Transducer<C = any, E = any, O = any> {
  readonly k: 7;
  readonly f: TransduceFunction<C, E, O>;
  readonly _out?: O;
}

/** Any transition modifier (`Guard`, `Reducer`, `Action`, `Output`, or `Transducer`). */
export type TransitionModifier<C = any, E = any, O = any> =
  | Guard<C, E>
  | Reducer<C, E>
  | Action<C, E>
  | Output<C, E, O>
  | Transducer<C, E, O>;

type UnwrapOutputValue<O> = [O] extends [never]
  ? never
  : O extends undefined | void
    ? never
    : O extends ReadonlyArray<infer Item>
      ? Item
      : O;

/** Extract emitted output item types from a tuple of {@link TransitionModifier}s. */
export type ExtractModifiersOutput<Mods extends ReadonlyArray<TransitionModifier<any, any, any>>> = {
  [K in keyof Mods]: Mods[K] extends Output<any, any, infer O>
    ? UnwrapOutputValue<O>
    : Mods[K] extends Transducer<any, any, infer O>
      ? UnwrapOutputValue<O>
      : never;
}[number];

/** Compiled event-triggered (`k: 3`) or immediate (`k: 4`) transition descriptor. */
export interface CompiledTransition<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
  O = any,
> {
  readonly k: 3 | 4;
  readonly from: Event | null;
  readonly to: Target;
  readonly m: TransitionModifier<C, E, any>[];
  readonly _out?: O;
}

/** Event-triggered transition definition. */
export type TransitionDef<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
  O = never,
> = CompiledTransition<Event, Target, C, E, O> & { readonly k: 3 };

/** Eventless (immediate) transition definition evaluated upon entering a state. */
export type ImmediateDef<
  Target extends string = string,
  C = any,
  E = any,
  O = never,
> = CompiledTransition<never, Target, C, E, O> & { readonly k: 4 };

/** Compiled reactive watcher (`k: 5`) that dispatches an event when its selector value changes. */
export interface CompiledWatcher<C = any> {
  readonly k: 5;
  readonly selector: (context: C) => unknown;
  readonly event: string;
}

/** Alias for {@link CompiledWatcher}. */
export type WatchDef<C = any> = CompiledWatcher<C>;

/** Any item accepted by `state(...)` or `invoke(...)`. */
export type StateItem<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
  O = any,
> =
  | TransitionDef<Event, Target, C, E, O>
  | ImmediateDef<Target, C, E, O>
  | WatchDef<C>;

// --- State & Machine Definitions ---

/** Compiled state definition stored inside {@link MachineDef.states}. */
export interface StateDef<
  Events extends string = string,
  ChildM extends MachineDef<any, any, any> | never = never,
  Outputs = never,
> {
  readonly final: boolean;
  readonly transitions: Record<string, CompiledTransition[]>;
  readonly immediates: CompiledTransition[];
  readonly watchers: CompiledWatcher[];
  readonly invokeSource: unknown;
  /** `0`: plain state, `1`: invoked function/promise, `2`: invoked child machine. */
  readonly invokeKind: 0 | 1 | 2;
  readonly _events?: Events;
  readonly _child?: ChildM;
  readonly _outputs?: Outputs;
}

/** Map of state names to compiled {@link StateDef} entries. */
export type StatesMap = Record<string, StateDef<any, any, any>>;

/** Compiled finite state machine definition created by `createMachine`. */
export interface MachineDef<
  S extends StatesMap = StatesMap,
  C = Record<string, any>,
  K extends keyof S & string = keyof S & string,
> {
  readonly initial: K;
  readonly states: S;
  readonly contextInit: ContextInit<C> | undefined;
  readonly _context?: C;
}

// --- Type Extractors ---

/** Extract the union of state names from a {@link MachineDef}. */
export type StateOf<M extends MachineDef<any, any, any>> = keyof M['states'] & string;

/** Extract the context type from a {@link MachineDef}. */
export type ContextOf<M extends MachineDef<any, any, any>> =
  M extends MachineDef<any, infer C, any> ? C : Record<string, any>;

type ExtractItemEvents<Item> =
  Item extends TransitionDef<infer E, any, any, any, any> ? E : never;

/** Extract the union of event names from a tuple of {@link StateItem}s. */
export type ExtractItemsEvents<Items extends ReadonlyArray<StateItem<any, any, any, any, any>>> =
  { [K in keyof Items]: ExtractItemEvents<Items[K]> }[number];

type ExtractItemOutputs<Item> =
  Item extends TransitionDef<any, any, any, any, infer O>
    ? O
    : Item extends ImmediateDef<any, any, any, infer O>
      ? O
      : never;

/** Extract the union of output item types from a tuple of {@link StateItem}s. */
export type ExtractItemsOutputs<Items extends ReadonlyArray<StateItem<any, any, any, any, any>>> =
  { [K in keyof Items]: ExtractItemOutputs<Items[K]> }[number];

type EventsFromState<S> = S extends StateDef<infer E, any, any> ? E : never;

/** Extract the union of all event names handled across a {@link MachineDef}. */
export type EventsOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: EventsFromState<M['states'][K]>;
}[keyof M['states']] &
  string;

type OutputsFromState<S> = 0 extends 1 & S
  ? any
  : S extends StateDef<any, any, infer O>
    ? O
    : never;

type RawOutputsOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: OutputsFromState<M['states'][K]>;
}[keyof M['states']];

/** Extract the union of emitted transducer output types across a {@link MachineDef} (defaults to `any` if none declared). */
export type OutputOf<M extends MachineDef<any, any, any>> = [RawOutputsOf<M>] extends [never]
  ? any
  : RawOutputsOf<M>;

type ChildFromState<S> = S extends StateDef<any, infer ChildM, any> ? ChildM : never;

/** Extract the union of child {@link MachineDef} types invoked by states in `M`. */
export type ChildMachineOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: ChildFromState<M['states'][K]>;
}[keyof M['states']];

// --- Pure / Stateless Machine Interface ---

/** Immutable snapshot of a machine's active state, extended context, and optional synchronous child snapshot. */
export interface MachineSnapshot<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
  readonly isFinal: boolean;
  readonly child?: MachineSnapshot<any>;
}

/** Options controlling pure/stateless machine evaluation. */
export interface PureOptions<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  /** Initial extended context override used when initializing or resetting (`state === null`). */
  initialContext?: Partial<ContextOf<M>> | Record<string, any>;
  /** Initial event payload passed to `contextInit` on startup/reset. */
  event?: unknown;
  /** Whether to execute imperative `action()` modifiers during pure steps (defaults to `false`). */
  runActions?: boolean;
  /** Capture runtime modifier/contract errors in `result.error` instead of throwing (Kingly-style). */
  catchErrors?: boolean;
}

/** Result returned by a pure state machine initialization or event transition step. */
export interface PureStepResult<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly state: MachineSnapshot<M>;
  /** Emitted outputs array when a transition fired (`[]` if none emitted), or `null` if no transition matched. */
  readonly outputs: readonly OutputOf<M>[] | null;
  readonly transitioned: boolean;
  readonly error?: Error;
}

/**
 * Stateless, pure state machine function modeled after Kingly's `createPureStateMachine`:
 * - Calling `pure(event, payload?, state)` evaluates `event` from `state` without side effects.
 * - Passing `state = null` reinitializes the machine from `initial` before processing `event`.
 * - Also exposes `.initial(initialContext?, event?)` and `.step(state, event, payload?)`.
 */
export interface PureMachine<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  (
    event: EventsOf<M>,
    payload?: any,
    state?: MachineSnapshot<M> | null,
  ): PureStepResult<M>;
  initial(
    initialContext?: Partial<ContextOf<M>> | Record<string, any>,
    event?: unknown,
  ): PureStepResult<M>;
  step(
    state: MachineSnapshot<M>,
    event: EventsOf<M>,
    payload?: any,
  ): PureStepResult<M>;
  readonly machine: M;
}

// --- Events, Commands, Service & Options ---

/**
 * Unified send signature taking `(event, payload?)` and returning emitted transducer outputs
 * (`readonly O[]`) when a transition fired, or `null` when no transition matched.
 */
export type SendFunction<E extends string = string, O = any> = (
  event: E,
  payload?: any,
) => readonly O[] | null;

/** Alias for {@link SendFunction}. */
export type DirectSendFunction<E extends string = string, O = any> = SendFunction<E, O>;

/** Runtime API passed to declarative command handlers registered via `InterpretOptions.commands`. */
export interface CommandApi<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly send: SendFunction<EventsOf<M>, OutputOf<M>>;
  getContext(): ContextOf<M>;
  readonly signal: AbortSignal;
}

/** Map of command names (`output.command` or `output.type`) to imperative effect executors. */
export type CommandHandlers<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> = Record<
  string,
  (params: any, api: CommandApi<M>) => void
>;

/** Reactive snapshot emitted by `service.subscribe(...)`. */
export interface ServiceSnapshot<M extends MachineDef<any, any, any>> {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
  readonly isFinal: boolean;
  readonly child: Service<any> | undefined;
  readonly outputs: readonly OutputOf<M>[];
}

/** Callback invoked when a running service enters a state or transitions. */
export type OnChangeCallback<M extends MachineDef<any, any, any>> = (
  service: Service<M> | Service<any>,
) => void;

/** Callback invoked whenever a transition step emits one or more declarative transducer outputs. */
export type OnOutputCallback<M extends MachineDef<any, any, any>> = (
  output: OutputOf<M>,
  service: Service<M>,
) => void;

/** Execution mode accepted by polymorphic `interpret(machine, options)`. */
export type InterpretMode = 'signals' | 'pure' | 'minimal';

/** Structured options accepted by `interpret(machine, options)`. */
export interface InterpretOptions<M extends MachineDef<any, any, any>> {
  mode?: InterpretMode;
  adapter?: SignalAdapter;
  onChange?: OnChangeCallback<M>;
  onOutput?: OnOutputCallback<M>;
  commands?: CommandHandlers<M>;
  initialContext?: Partial<ContextOf<M>> | Record<string, any>;
  event?: unknown;
  runActions?: boolean;
  catchErrors?: boolean;
}

type DistributiveService<M> = M extends MachineDef<any, any, any> ? Service<M> : never;

/** Running state machine service instance exposing reactive signals and `send` / `dispose`. */
export interface Service<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly machine: M;
  readonly current: ReadonlySignal<StateOf<M>>;
  readonly context: ReadonlySignal<ContextOf<M>>;
  readonly outputs: ReadonlySignal<readonly OutputOf<M>[]>;
  readonly child: ReadonlySignal<
    [ChildMachineOf<M>] extends [never]
      ? undefined
      : DistributiveService<ChildMachineOf<M>> | undefined
  >;
  readonly isFinal: { (): boolean; peek(): boolean };
  readonly isDisposed: boolean;
  matches(state: StateOf<M>): boolean;
  readonly send: SendFunction<EventsOf<M>, OutputOf<M>>;
  subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void;
  dispose(): void;
}

// --- Contracts, Errors & DevTool Tracer Hooks ---

/** Severity level of a structural machine contract check. */
export type ContractSeverity = 'error' | 'warning';

/** Single contract violation reported by `checkContracts(machine)`. */
export interface ContractViolation {
  readonly name: string;
  readonly severity: ContractSeverity;
  readonly message: string;
  readonly info?: Record<string, unknown>;
}

/** Structured evaluation report returned by `checkContracts(machine)`. */
export interface ContractsReport {
  readonly isFulfilled: boolean;
  readonly failingContracts: readonly ContractViolation[];
}

/** Discriminated message types emitted to `debugHooks.tracer` (modeled after Kingly's DevTool tracer). */
export type TraceMessageType =
  | 'INIT'
  | 'INPUT'
  | 'GUARD'
  | 'IMMEDIATE'
  | 'ENTER'
  | 'OUTPUTS'
  | 'WARN'
  | 'ERROR'
  | 'CONTRACTS';

/** Snapshot included in structured {@link TraceMessage} events. */
export interface TraceMachineSnapshot {
  readonly current: string;
  readonly context: unknown;
  readonly history?: {
    readonly shallow: Record<string, string>;
    readonly deep: Record<string, string>;
  };
}

/** Structured DevTool trace event emitted during machine creation and execution. */
export interface TraceMessage {
  readonly type: TraceMessageType;
  readonly machine?: MachineDef<any, any, any>;
  readonly machineState?: TraceMachineSnapshot;
  readonly event?: string;
  readonly payload?: unknown;
  readonly from?: string;
  readonly to?: string;
  readonly guard?: string;
  readonly passed?: boolean;
  readonly outputs?: readonly unknown[] | null;
  readonly message?: string;
  readonly error?: unknown;
  readonly info?: unknown;
}

/** Error descriptor passed to `debugHooks.createError` when wrapping runtime failures. */
export interface RuntimeErrorDetails {
  readonly code: string;
  readonly when: string;
  readonly message: string;
  readonly state?: string;
  readonly event?: string | null;
  readonly payload?: unknown;
  readonly context?: unknown;
  readonly fnName?: string;
  readonly probableCause?: string;
  readonly info?: Record<string, unknown>;
  readonly cause?: unknown;
}

/** Global hooks populated by `@signal-fsm/core/debug` for validation, tracing, error enrichment, and loop protection. */
export interface DebugHooks {
  onCreate?: (initial: string, states: StatesMap) => void;
  onEnter?: (
    machine: MachineDef<any, any, any>,
    to: string,
    context: unknown,
    prevContext: unknown,
    event: unknown,
  ) => void;
  onUnhandledEvent?: (eventName: string, currentState: string) => void;
  tracer?: (msg: TraceMessage) => void;
  match?: (
    list: CompiledTransition[],
    ctx: unknown,
    ev: unknown,
    machine?: MachineDef<any, any, any>,
    fromState?: string,
    eventName?: string | null,
  ) => CompiledTransition | undefined;
  runMods?: (
    m: TransitionModifier[],
    ctx: unknown,
    ev: unknown,
    outAcc: unknown[] | null,
    runActions: boolean,
    machine?: MachineDef<any, any, any>,
    fromState?: string,
    eventName?: string | null,
  ) => { ctx: unknown; out: unknown[] | null };
  strictGuardReturn?: boolean;
  wrapErrors?: boolean;
  createError?: (details: RuntimeErrorDetails) => Error;
  maxImmediateSteps?: number;
}
