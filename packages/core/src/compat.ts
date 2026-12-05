import {
  buildState,
  createMachine as baseCreateMachine,
  isMachine,
  transition,
  watchEvent,
} from './machine.js';
import { interpret as baseInterpret, type SignalService } from './interpret.js';
import type {
  CompiledTransition,
  ContextFactory,
  ContextInit,
  ExtractItemsEvents,
  InterpretOptions,
  InvokeMeta,
  MachineDef,
  OnChangeCallback,
  ReadonlySignal,
  SendEvent,
  Service,
  StateDef,
  StateItem,
  StatesMap,
  TransitionDef,
  TransitionModifier,
  WatchDef,
} from './types.js';

let watchId = 0;

interface InlineWatch extends WatchDef<any> {
  readonly _t?: CompiledTransition<any, any, any, any>;
}

/**
 * Expand inline `watch(selector, transition/target)` sugar items into flat `(watchEvent, transition)` pairs.
 * Returns the original array untouched if no inline watches are present.
 * @param items - State items passed to `state(...)` or `invoke(...)`.
 * @returns Normalized flat array of {@link StateItem}s.
 */
function expandItems(items: ReadonlyArray<StateItem<any, any, any, any>>): StateItem[] {
  let out: StateItem[] | null = null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as InlineWatch;
    if (item.k === 5 && item._t) {
      out ??= items.slice(0, i) as StateItem[];
      out.push(watchEvent(item.selector, item.event), item._t);
    } else if (out) {
      out.push(item as StateItem);
    }
  }
  return out ?? (items as StateItem[]);
}

/**
 * Define a state from transitions, immediates, and polymorphic `watch(...)` items.
 * @param items - State items.
 * @returns A compiled {@link StateDef}.
 */
export function state<const Items extends ReadonlyArray<StateItem<any, any, any, any>>>(
  ...items: Items
): StateDef<ExtractItemsEvents<Items>, never> {
  return buildState(0, undefined, expandItems(items)) as StateDef<
    ExtractItemsEvents<Items>,
    never
  >;
}

/**
 * Define a reactive watcher that dispatches an event or triggers a transition when `selector(context)` becomes truthy.
 * Supports event-name form `watch(selector, 'EVENT')`, target-state form `watch(selector, 'target', ...modifiers)`,
 * and transition-object form `watch(selector, transition('', 'target', ...))`.
 * @param selector - Reactive selector reading external signals or context.
 * @param eventOrTarget - Event name, target state name, or inline transition definition.
 * @param m - Optional transition modifiers when `eventOrTarget` is a target state name.
 * @returns A {@link WatchDef} descriptor.
 */
export function watch<C = any, Target extends string = string>(
  selector: (context: C) => unknown,
  eventOrTarget: string | TransitionDef<string, Target, any, any>,
  ...m: TransitionModifier<any, any>[]
): WatchDef<C> {
  if (typeof eventOrTarget === 'object' && eventOrTarget !== null) {
    const ev = `__w${++watchId}`;
    return {
      k: 5,
      selector,
      event: ev,
      _t: { ...eventOrTarget, from: ev },
    } as InlineWatch;
  }
  if (m.length > 0) {
    const ev = `__w${++watchId}`;
    return {
      k: 5,
      selector,
      event: ev,
      _t: transition(ev, eventOrTarget as Target, ...m),
    } as InlineWatch;
  }
  return watchEvent(selector, eventOrTarget);
}

/**
 * Polymorphic `invoke` helper accepting either a child {@link MachineDef} or an async/factory function.
 * @param source - Child machine definition or function returning a `Promise` or child machine.
 * @param items - State items active while the invocation runs.
 * @returns A compiled {@link StateDef}.
 */
export function invoke<
  M extends MachineDef<any, any, any> = never,
  R extends Promise<any> | MachineDef<any, any, any> = never,
  const Items extends ReadonlyArray<StateItem<any, any, any, any>> = [],
>(
  source: M | ((context: any, event: any, meta: InvokeMeta) => R),
  ...items: Items
): StateDef<
  ExtractItemsEvents<Items>,
  [M] extends [never] ? (R extends MachineDef<any, any, any> ? R : never) : M
> {
  return buildState(isMachine(source) ? 2 : 1, source, expandItems(items)) as StateDef<
    ExtractItemsEvents<Items>,
    [M] extends [never] ? (R extends MachineDef<any, any, any> ? R : never) : M
  >;
}

/**
 * Create a state machine using the first key of `states` as the initial state.
 * @param states - Map of state names to {@link StateDef} definitions.
 * @param contextInit - Optional context factory or static template object.
 */
export function createMachine<const S extends StatesMap, C = Record<string, any>>(
  states: S,
  contextInit?: ContextInit<C>,
): MachineDef<S, C, keyof S & string>;

/**
 * Create a state machine with an explicit `initial` state name.
 * @param initial - Name of the initial state.
 * @param states - Map of state names to {@link StateDef} definitions.
 * @param contextInit - Optional context factory or static template object.
 */
export function createMachine<
  const S extends StatesMap,
  K extends keyof S & string,
  C = Record<string, any>,
>(
  initial: K,
  states: S,
  contextInit?: ContextInit<C>,
): MachineDef<S, C, K>;

export function createMachine(
  initialOrStates: string | StatesMap,
  statesOrContext?: StatesMap | ContextInit<any>,
  maybeContext?: ContextInit<any>,
): MachineDef<any, any, any> {
  let initial: string;
  let states: StatesMap;
  let contextInit: ContextInit<any> | undefined;

  if (typeof initialOrStates === 'string') {
    initial = initialOrStates;
    states = statesOrContext as StatesMap;
    contextInit = maybeContext;
  } else {
    states = initialOrStates;
    initial = Object.keys(states)[0] ?? '';
    contextInit = statesOrContext as ContextInit<any> | undefined;
  }

  let factory: ContextFactory<any> | undefined;
  if (typeof contextInit === 'function') {
    factory = contextInit as ContextFactory<any>;
  } else if (contextInit !== undefined && contextInit !== null && typeof contextInit === 'object') {
    const template = contextInit;
    factory = (initData: unknown) =>
      initData !== undefined && initData !== null && typeof initData === 'object'
        ? Object.assign({}, template, initData)
        : Object.assign({}, template);
  }

  return baseCreateMachine(initial, states, factory);
}

/**
 * Wrap a direct {@link SignalService} with a polymorphic `send(...)` adapter supporting
 * `send('EVENT')`, `send('EVENT', payload)`, and `send({ type: 'EVENT', ... })`.
 * @param rawSvc - Underlying {@link SignalService}.
 * @returns A polymorphic {@link Service}.
 */
export function wrapCompatService<M extends MachineDef<any, any, any>>(
  rawSvc: SignalService<M>,
): Service<M> {
  const send = ((raw: SendEvent<string>, payload?: Record<string, any>) => {
    if (typeof raw === 'string') {
      rawSvc.send(raw as any, payload !== undefined ? { type: raw, ...payload } : raw);
    } else {
      rawSvc.send(raw.type as any, raw);
    }
  }) as Service<M>['send'];

  return {
    machine: rawSvc.machine,
    current: rawSvc.current,
    context: rawSvc.context,
    child: rawSvc.child,
    isFinal: rawSvc.isFinal,
    get isDisposed() {
      return rawSvc.isDisposed;
    },
    matches: rawSvc.matches,
    send,
    subscribe: rawSvc.subscribe,
    dispose: rawSvc.dispose,
  };
}

/**
 * Interpret a machine with structured {@link InterpretOptions}.
 * @param machine - Compiled machine definition.
 * @param options - Optional `{ onChange, initialContext, event }`.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): Service<M>;
/**
 * Interpret a machine with positional callback arguments.
 * @param machine - Compiled machine definition.
 * @param onChange - Optional callback invoked on state transitions.
 * @param initialContext - Optional initial context override.
 * @param event - Optional initial event passed to the context factory.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<M['_context']> | Record<string, any>,
  event?: unknown,
): Service<M>;
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  optsOrCb?: InterpretOptions<M> | OnChangeCallback<M>,
  maybeInit?: Partial<M['_context']> | Record<string, any>,
  maybeEv?: unknown,
): Service<M> {
  const isFn = typeof optsOrCb === 'function';
  const userOnChange = isFn ? optsOrCb : optsOrCb?.onChange;
  const initialContext = isFn ? maybeInit : optsOrCb?.initialContext;
  const event = isFn ? maybeEv : optsOrCb?.event;

  let compatSvc: Service<M>;
  const rawSvc = baseInterpret(machine, {
    initialContext,
    event,
    onChange: userOnChange
      ? (changed) => {
          userOnChange(changed === (rawSvc as unknown) ? compatSvc : changed);
        }
      : undefined,
  });

  compatSvc = wrapCompatService(rawSvc);
  return compatSvc;
}

/**
 * Runtime check determining whether `v` is a signal function exposing `.peek()`.
 * @param v - Value to test.
 * @returns `true` if `v` is a function with a `.peek` method.
 */
export function isSignal(v: unknown): v is ReadonlySignal<unknown> {
  return typeof v === 'function' && typeof (v as ReadonlySignal<unknown>).peek === 'function';
}

