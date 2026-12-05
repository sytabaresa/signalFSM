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
/** Side-effect function executed during a transition. */
export type ActionFunction<C = any, E = any> = (context: C, event: E) => unknown;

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

/** Any transition modifier (`Guard`, `Reducer`, or `Action`). */
export type TransitionModifier<C = any, E = any> =
  | Guard<C, E>
  | Reducer<C, E>
  | Action<C, E>;

/** Compiled event-triggered (`k: 3`) or immediate (`k: 4`) transition descriptor. */
export interface CompiledTransition<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> {
  readonly k: 3 | 4;
  readonly from: Event | null;
  readonly to: Target;
  readonly m: TransitionModifier<C, E>[];
}

/** Event-triggered transition definition. */
export type TransitionDef<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> = CompiledTransition<Event, Target, C, E> & { readonly k: 3 };

/** Eventless (immediate) transition definition evaluated upon entering a state. */
export type ImmediateDef<
  Target extends string = string,
  C = any,
  E = any,
> = CompiledTransition<never, Target, C, E> & { readonly k: 4 };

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
> =
  | TransitionDef<Event, Target, C, E>
  | ImmediateDef<Target, C, E>
  | WatchDef<C>;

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
  /** `0`: plain state, `1`: invoked function/promise, `2`: invoked child machine. */
  readonly invokeKind: 0 | 1 | 2;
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

// --- Events, Service & Options ---

/** Monomorphic direct send signature taking `(eventName, rawPayload?)` without wrapper allocation. */
export type DirectSendFunction<E extends string = string> = (
  event: E,
  payload?: any,
) => void;

/** Polymorphic event accepted by {@link SendFunction}: either an event name string or `{ type, ... }`. */
export type SendEvent<E extends string = string> =
  | E
  | { readonly type: E; [key: string]: any };

/** Polymorphic send function supporting `send('EV')`, `send('EV', payload)`, and `send({ type: 'EV', ... })`. */
export type SendFunction<E extends string = string> = {
  (event: E, payload: Record<string, any>): void;
  (event: SendEvent<E>): void;
};

/** Reactive snapshot emitted by `service.subscribe(...)`. */
export interface ServiceSnapshot<M extends MachineDef<any, any, any>> {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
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
  event?: unknown;
}

type DistributiveService<M> = M extends MachineDef<any, any, any> ? Service<M> : never;

/** Running state machine service instance exposing reactive signals and `send` / `dispose`. */
export interface Service<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly machine: M;
  readonly current: ReadonlySignal<StateOf<M>>;
  readonly context: ReadonlySignal<ContextOf<M>>;
  readonly child: ReadonlySignal<
    [ChildMachineOf<M>] extends [never]
      ? undefined
      : DistributiveService<ChildMachineOf<M>> | undefined
  >;
  readonly isFinal: { (): boolean; peek(): boolean };
  readonly isDisposed: boolean;
  matches(state: StateOf<M>): boolean;
  readonly send: SendFunction<EventsOf<M>>;
  subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void;
  dispose(): void;
}

// --- Debug Hooks ---

/** Global hooks populated by `@signal-fsm/core/debug` for validation, logging, and loop protection. */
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
  maxImmediateSteps?: number;
}

