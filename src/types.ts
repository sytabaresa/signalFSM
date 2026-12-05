import type { ReadonlySignal } from './signals.js';

export type { ReadonlySignal, WritableSignal } from './signals.js';

// --- Reactive Adapter Interface ---

export interface SignalHandle<T> {
  get(): T;
  peek(): T;
  set(next: T): void;
}

export interface ComputedHandle<T> {
  get(): T;
  peek(): T;
}

export interface SignalAdapter {
  signal<T>(initial: T): SignalHandle<T>;
  computed<T>(fn: () => T): ComputedHandle<T>;
  effect(fn: (onCleanup: (cb: () => void) => void) => void | (() => void)): () => void;
  batch<T>(fn: () => T): T;
  untrack<T>(fn: () => T): T;
}

// --- Invoke Metadata & Context Initializers ---

export interface InvokeMeta {
  /** Lazily instantiated AbortSignal aborted when exiting the state or disposing the service */
  readonly signal: AbortSignal;
  /** Register custom teardown logic to run when exiting the invoked state or disposing */
  onCleanup(fn: () => void): void;
}

export type ContextFactory<C, Initial = any, Event = any> = (
  initialContext: Initial,
  event?: Event,
) => C;

export type ContextInit<C> = ContextFactory<C> | C;

// --- Modifier & Transition Functions ---

export type GuardFunction<C = any, E = any> = (context: C, event: E) => boolean;
export type ReduceFunction<C = any, E = any> = (context: C, event: E) => C;
export type ActionFunction<C = any, E = any> = (context: C, event: E) => unknown;

export interface Guard<C = any, E = any> {
  readonly kind: 'guard';
  readonly fn: GuardFunction<C, E>;
}

export interface Reducer<C = any, E = any> {
  readonly kind: 'reduce';
  readonly fn: ReduceFunction<C, E>;
}

export interface Action<C = any, E = any> {
  readonly kind: 'action';
  readonly fn: ActionFunction<C, E>;
}

export type TransitionModifier<C = any, E = any> =
  | Guard<C, E>
  | Reducer<C, E>
  | Action<C, E>;

export interface CompiledStep<C = any, E = any> {
  readonly isAction: boolean;
  readonly fn: (context: C, event: E) => unknown;
}

export interface CompiledTransition<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> {
  readonly kind: 'transition' | 'immediate';
  readonly from: Event | null;
  readonly to: Target;
  readonly guardCheck: ((context: C, event: E) => boolean) | null;
  readonly stepRunner: ((context: C, event: E) => C) | null;
}

export type TransitionDef<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> = CompiledTransition<Event, Target, C, E> & { readonly kind: 'transition' };

export type ImmediateDef<
  Target extends string = string,
  C = any,
  E = any,
> = CompiledTransition<never, Target, C, E> & { readonly kind: 'immediate' };

export interface CompiledWatcher<
  C = any,
  E = any,
  Target extends string = string,
> {
  readonly kind: 'watch';
  readonly selector: (context: C) => unknown;
  readonly event: string | null;
  readonly transition: CompiledTransition<string, Target, C, E> | null;
}

export type WatchDef<
  C = any,
  E = any,
  Target extends string = string,
> = CompiledWatcher<C, E, Target>;

export type StateItem<
  Event extends string = string,
  Target extends string = string,
  C = any,
  E = any,
> =
  | TransitionDef<Event, Target, C, E>
  | ImmediateDef<Target, C, E>
  | WatchDef<C, E, Target>;

// --- State & Machine Definitions ---

export interface StateDef<
  Events extends string = string,
  ChildM extends MachineDef<any, any, any> | never = never,
> {
  readonly final: boolean;
  readonly transitions: Record<string, CompiledTransition[]>;
  readonly immediates: CompiledTransition[];
  readonly watchers: CompiledWatcher[];
  readonly invokeSource: unknown;
  readonly invokeKind: 'none' | 'fn' | 'machine';
  /** Phantom type carriers for TypeScript inference (undefined at runtime) */
  readonly _events?: Events;
  readonly _child?: ChildM;
}

export type StatesMap = Record<string, StateDef<any, any>>;

export interface MachineDef<
  S extends StatesMap = StatesMap,
  C = Record<string, any>,
  K extends keyof S & string = keyof S & string,
> {
  readonly initial: K;
  readonly states: S;
  readonly contextInit: ContextInit<C> | undefined;
  /** Phantom type carrier for context inference */
  readonly _context?: C;
}

// --- Type Extractors ---

export type StateOf<M extends MachineDef<any, any, any>> = keyof M['states'] & string;

export type ContextOf<M extends MachineDef<any, any, any>> =
  M extends MachineDef<any, infer C, any> ? C : Record<string, any>;

type ExtractItemEvents<Item> =
  Item extends TransitionDef<infer E, any, any, any> ? E : never;

export type ExtractItemsEvents<Items extends ReadonlyArray<StateItem<any, any, any, any>>> =
  { [K in keyof Items]: ExtractItemEvents<Items[K]> }[number];

type EventsFromState<S> = S extends StateDef<infer E, any> ? E : never;

export type EventsOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: EventsFromState<M['states'][K]>;
}[keyof M['states']] &
  string;

type ChildFromState<S> = S extends StateDef<any, infer ChildM> ? ChildM : never;

export type ChildMachineOf<M extends MachineDef<any, any, any>> = {
  [K in keyof M['states']]: ChildFromState<M['states'][K]>;
}[keyof M['states']];

// --- Events, Service & Options ---

export type SendEvent<E extends string = string> =
  | E
  | { readonly type: E; [key: string]: any };

export type SendFunction<E extends string = string> = {
  (event: E, payload: Record<string, any>): void;
  (event: SendEvent<E>): void;
};

export interface ServiceSnapshot<M extends MachineDef<any, any, any>> {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
  readonly isFinal: boolean;
  readonly child: Service<any> | undefined;
}

export type OnChangeCallback<M extends MachineDef<any, any, any>> = (
  service: Service<M> | Service<any>,
) => void;

export interface InterpretOptions<M extends MachineDef<any, any, any>> {
  onChange?: OnChangeCallback<M>;
  initialContext?: Partial<ContextOf<M>> | Record<string, any>;
  event?: unknown;
}

type DistributiveService<M> = M extends MachineDef<any, any, any> ? Service<M> : never;

export interface Service<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly machine: M;
  readonly current: ReadonlySignal<StateOf<M>>;
  readonly context: ReadonlySignal<ContextOf<M>>;
  readonly child: ReadonlySignal<
    [ChildMachineOf<M>] extends [never]
      ? undefined
      : DistributiveService<ChildMachineOf<M>> | undefined
  >;
  readonly isFinal: ReadonlySignal<boolean>;
  readonly isDisposed: boolean;
  matches(state: StateOf<M>): boolean;
  readonly send: SendFunction<EventsOf<M>>;
  subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void;
  dispose(): void;
}

// --- Debug Hooks ---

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
