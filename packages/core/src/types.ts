/** A reactive read-only signal that tracks subscribers when invoked inside an effect or computed. */
export interface ReadonlySignal<T> {
  /** Read the current value and subscribe if inside a tracking scope. */
  (): T;
  /** Read the current value without subscribing to updates. */
  peek(): T;
}

/** A reactive writable signal that reads when called with 0 arguments and writes when called with 1 argument. */
export interface WritableSignal<T> extends ReadonlySignal<T> {
  /** Update the signal value and notify subscribers if changed (`!Object.is`). */
  (value: T): void;
}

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
/** Side-effect function executed during a transition. */
export type ActionFunction<C = any, E = any> = (context: C, event: E) => unknown;
/** Pure function producing a declarative output/command during a transition. */
export type OutputFactory<C = any, E = any, O = any> = (context: C, event: E) => O;

/** Result returned by a Kingly-style {@link TransduceFunction}. */
export interface TransducerResult<C = any, O = any> {
  readonly context: C;
  readonly outputs?: readonly O[] | O;
}

/** Pure transducer returning both next context and optional outputs. */
export type TransduceFunction<C = any, E = any, O = any> = (
  context: C,
  event: E,
) => TransducerResult<C, O>;

/** Discriminant kind for transition modifiers. */
export enum ModifierKind {
  Guard = 0,
  Reduce = 1,
  Action = 2,
  Output = 6,
  Transduce = 7,
}

/** Discriminant kind for state items. */
export enum ItemKind {
  Transition = 3,
  Immediate = 4,
  Watch = 5,
}

/** Invocation kind stored on {@link StateDef.invokeKind}. */
export enum InvokeKind {
  None = 0,
  Function = 1,
  Machine = 2,
  History = 3,
}

/** Compiled guard modifier (`ModifierKind.Guard`). */
export interface Guard<C = any, E = any> {
  readonly k: ModifierKind.Guard;
  readonly f: GuardFunction<C, E>;
}

/** Compiled reducer modifier (`ModifierKind.Reduce`). */
export interface Reducer<C = any, E = any> {
  readonly k: ModifierKind.Reduce;
  readonly f: ReduceFunction<C, E>;
}

/** Compiled action modifier (`ModifierKind.Action`). */
export interface Action<C = any, E = any> {
  readonly k: ModifierKind.Action;
  readonly f: ActionFunction<C, E>;
}

/** Compiled output modifier (`ModifierKind.Output`). */
export interface Output<C = any, E = any, O = any> {
  readonly k: ModifierKind.Output;
  readonly f: OutputFactory<C, E, O>;
}

/** Compiled transducer modifier (`ModifierKind.Transduce`). */
export interface Transducer<C = any, E = any, O = any> {
  readonly k: ModifierKind.Transduce;
  readonly f: TransduceFunction<C, E, O>;
}

/** Any transition modifier (`Guard`, `Reducer`, `Action`, `Output`, or `Transducer`). */
export type TransitionModifier<C = any, E = any, O = any> =
  | Guard<C, E>
  | Reducer<C, E>
  | Action<C, E>
  | Output<C, E, O>
  | Transducer<C, E, O>;

/** Compiled event-triggered (`ItemKind.Transition`) or immediate (`ItemKind.Immediate`) transition descriptor. */
export interface CompiledTransition<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
  O = any,
> {
  readonly k: ItemKind.Transition | ItemKind.Immediate;
  readonly from: Event | null;
  readonly to: Target;
  readonly m: TransitionModifier<C, E, O>[];
}

/** Event-triggered transition definition. */
export type TransitionDef<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> = CompiledTransition<Event, Target, C, E> & { readonly k: ItemKind.Transition };

/** Eventless (immediate) transition definition evaluated upon entering a state. */
export type ImmediateDef<
  Target extends string = string,
  C = any,
  E = any,
> = CompiledTransition<never, Target, C, E> & { readonly k: ItemKind.Immediate };

/** Compiled reactive watcher (`ItemKind.Watch`) that transitions to `to` when its selector value becomes truthy. */
export interface CompiledWatcher<
  Target extends string = string,
  C = any,
  E = any,
  O = any,
> {
  readonly k: ItemKind.Watch;
  readonly from: null;
  readonly to: Target;
  readonly m: TransitionModifier<C, E, O>[];
  readonly selector: (context: C) => unknown;
}

/** Alias for {@link CompiledWatcher}. */
export type WatchDef<
  Target extends string = string,
  C = any,
  E = any,
  O = any,
> = CompiledWatcher<Target, C, E, O>;

/** Any item accepted by `state(...)` or `invoke(...)`. */
export type StateItem<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> =
  | TransitionDef<Event, Target, C, E>
  | ImmediateDef<Target, C, E>
  | WatchDef<Target, C, E>;

// --- State & Machine Definitions ---

/** Compiled state definition stored inside {@link MachineDef.states}. */
export interface StateDef<
  Events extends string = string,
  ChildM extends MachineDef<any, any, any> | never = never,
> {
  readonly final: boolean;
  readonly transitions: Record<string, CompiledTransition[]>;
  readonly immediates: CompiledTransition[];
  readonly watchers: CompiledWatcher[];
  readonly invokeSource: unknown;
  /** Invocation kind (`InvokeKind.None`, `InvokeKind.Function`, or `InvokeKind.Machine`). */
  readonly invokeKind: InvokeKind;
  readonly _events?: Events;
  readonly _child?: ChildM;
}

/** Map of state names to compiled {@link StateDef} entries. */
export type StatesMap = Record<string, StateDef<any, any>>;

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
  Item extends TransitionDef<infer E, any, any, any> ? E : never;

/** Extract the union of event names from a tuple of {@link StateItem}s. */
export type ExtractItemsEvents<Items extends ReadonlyArray<StateItem<any, any, any, any>>> =
  { [K in keyof Items]: ExtractItemEvents<Items[K]> }[number];

type EventsFromState<S> = S extends StateDef<infer E, any> ? E : never;

/** Extract the union of all event names handled across a {@link MachineDef}. */
export type EventsOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: EventsFromState<M['states'][K]>;
}[keyof M['states']] &
  string;

type ChildFromState<S> = S extends StateDef<any, infer ChildM> ? ChildM : never;

/** Extract the union of child {@link MachineDef} types invoked by states in `M`. */
export type ChildMachineOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: ChildFromState<M['states'][K]>;
}[keyof M['states']];

/** Extract event names handled by any child machine invoked by `M`. */
export type ChildEventsOf<M extends MachineDef<any, any, any>> =
  [ChildMachineOf<M>] extends [never]
    ? never
    : ChildMachineOf<M> extends infer CM extends MachineDef<any, any, any>
      ? EventsOf<CM>
      : never;

/** Extract the output type from a {@link MachineDef} (defaults to `any`). */
export type OutputOf<M extends MachineDef<any, any, any>> =
  M extends MachineDef<any, any, any> ? any : never;

// --- Events, Service & Options ---

/** Unified send signature taking `(event, payload?)` and returning emitted outputs or `null` if no transition fired. */
export type SendFunction<E extends string = string, O = any> = (
  event: E,
  payload?: any,
) => readonly O[] | null;

/** Reactive snapshot emitted by `service.subscribe(...)`. */
export interface ServiceSnapshot<M extends MachineDef<any, any, any>> {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
  readonly outputs: readonly OutputOf<M>[];
  readonly isFinal: boolean;
  readonly child: Service<any> | undefined;
}

/** Callback invoked when a running service enters a state or transitions. */
export type OnChangeCallback<M extends MachineDef<any, any, any>> = (
  service: Service<M> | Service<any>,
) => void;

/** Structured options accepted by `interpret(machine, options)`. */
export interface InterpretOptions<M extends MachineDef<any, any, any>> {
  onChange?: OnChangeCallback<M>;
  initialContext?: Partial<ContextOf<M>> | Record<string, any>;
  initialState?: StateOf<M>;
  event?: unknown;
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
  readonly send: SendFunction<EventsOf<M> | ChildEventsOf<M>, OutputOf<M>>;
  dispose(): void;
}

// --- Debug Hooks, Contracts & Tracer ---

/** Single structural contract violation reported by `checkContracts`. */
export interface ContractViolation {
  readonly name: string;
  readonly severity: 'error' | 'warn';
  readonly message: string;
  readonly state?: string;
  readonly event?: string;
  readonly target?: string;
}

/** Structural contract report returned by `checkContracts`. */
export interface ContractReport {
  readonly isFulfilled: boolean;
  readonly failingContracts: readonly ContractViolation[];
}

/** Structured trace message emitted to `debugHooks.tracer`. */
export type TraceMessage =
  | {
      readonly type: 'INIT';
      readonly state: string;
      readonly context: unknown;
      readonly event?: unknown;
    }
  | {
      readonly type: 'INPUT';
      readonly state: string;
      readonly event: string;
      readonly payload?: unknown;
      readonly context: unknown;
    }
  | {
      readonly type: 'GUARD';
      readonly state: string;
      readonly event: string | null;
      readonly to: string;
      readonly guardName: string;
      readonly passed: boolean;
    }
  | {
      readonly type: 'IMMEDIATE';
      readonly from: string;
      readonly to: string;
      readonly context: unknown;
    }
  | {
      readonly type: 'ENTER';
      readonly to: string;
      readonly context: unknown;
      readonly prevContext: unknown;
      readonly event?: unknown;
    }
  | {
      readonly type: 'OUTPUTS';
      readonly state: string;
      readonly context: unknown;
      readonly outputs: readonly unknown[];
    }
  | {
      readonly type: 'WARN';
      readonly code: 'UNHANDLED_EVENT' | 'ALL_GUARDS_FAILED' | 'CONTRACT_WARN';
      readonly state: string;
      readonly event?: string;
      readonly payload?: unknown;
      readonly message: string;
    }
  | {
      readonly type: 'ERROR';
      readonly error: Error;
      readonly state?: string;
      readonly event?: string;
      readonly context?: unknown;
    }
  | {
      readonly type: 'CONTRACTS';
      readonly report: ContractReport;
    };

/** Single dispatcher hook registered by `@signal-fsm/core/debug`. */
export type DebugHook = (kind: string, ...args: any[]) => any;

/** Global hooks populated by `@signal-fsm/core/debug` for validation, logging, tracing, and loop protection. */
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
  onAllGuardsFailed?: (eventName: string, currentState: string, payload: unknown) => void;
  evalGuard?: (
    fn: GuardFunction<any, any>,
    ctx: unknown,
    ev: unknown,
    stateName: string,
    eventName: string | null,
    to: string,
  ) => boolean;
  runModifier?: (
    mod: TransitionModifier<any, any, any>,
    ctx: unknown,
    ev: unknown,
    stateName: string,
    eventName: string | null,
  ) => unknown;
  tracer?: (msg: TraceMessage) => void;
  maxImmediateSteps?: number;
}

