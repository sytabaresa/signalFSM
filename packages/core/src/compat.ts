import {
  buildState,
  createMachine as baseCreateMachine,
  isMachine,
  transition,
  watchEvent,
} from './machine.js';
import type {
  ContextFactory,
  ContextInit,
  ExtractItemsEvents,
  InvokeMeta,
  MachineDef,
  ReadonlySignal,
  StateDef,
  StateItem,
  StatesMap,
  TransitionDef,
  TransitionModifier,
  WatchDef,
} from './types.js';

let watchId = 0;

interface InlineWatch<C = object, Target extends string = string, E = object> extends WatchDef<C> {
  readonly _t?: TransitionDef<string, Target, C, E>;
}

/**
 * Expand inline `watch(selector, transition/target)` sugar items into flat `(watchEvent, transition)` pairs.
 * Returns the original array untouched if no inline watches are present.
 * @param items - State items passed to `state(...)` or `invoke(...)`.
 * @returns Normalized flat array of {@link StateItem}s.
 */
function expandItems(items: ReadonlyArray<StateItem>): StateItem[] {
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
export function state<const Items extends ReadonlyArray<StateItem>>(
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
export function watch<
  C = object,
  Target extends string = string,
  E = object,
  R = boolean | object | string | number | null | undefined,
>(
  selector: (context: C) => R,
  eventOrTarget: string | TransitionDef<string, Target, C, E>,
  ...m: TransitionModifier<C, E>[]
): WatchDef<C> {
  if (typeof eventOrTarget === 'object' && eventOrTarget !== null) {
    const ev = `__w${++watchId}`;
    return {
      k: 5,
      selector,
      event: ev,
      _t: { ...eventOrTarget, from: ev },
    } as InlineWatch<C, Target, E>;
  }
  if (m.length > 0) {
    const ev = `__w${++watchId}`;
    return {
      k: 5,
      selector,
      event: ev,
      _t: transition(ev, eventOrTarget as Target, ...m),
    } as InlineWatch<C, Target, E>;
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
  T,
  M extends MachineDef = never,
  R extends Promise<T | null | undefined> | MachineDef = Promise<T>,
  C = object,
  E = object,
  const Items extends ReadonlyArray<StateItem> = [],
>(
  source: M | ((context: C, event: E, meta: InvokeMeta) => R),
  ...items: Items
): StateDef<
  ExtractItemsEvents<Items>,
  [M] extends [never] ? (R extends MachineDef ? R : never) : M
> {
  return buildState(isMachine(source) ? 2 : 1, source, expandItems(items)) as StateDef<
    ExtractItemsEvents<Items>,
    [M] extends [never] ? (R extends MachineDef ? R : never) : M
  >;
}

/**
 * Create a state machine using the first key of `states` as the initial state.
 * @param states - Map of state names to {@link StateDef} definitions.
 * @param contextInit - Optional context factory or static template object.
 */
export function createMachine<const S extends StatesMap, C extends object = Record<string, never>>(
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
  C extends object = Record<string, never>,
>(
  initial: K,
  states: S,
  contextInit?: ContextInit<C>,
): MachineDef<S, C, K>;

export function createMachine<
  S extends StatesMap,
  K extends keyof S & string,
  C extends object,
>(
  initialOrStates: K | S,
  statesOrContext?: S | ContextInit<C>,
  maybeContext?: ContextInit<C>,
): MachineDef<S, C, K> {
  let initial: K;
  let states: S;
  let contextInit: ContextInit<C> | undefined;

  if (typeof initialOrStates === 'string') {
    initial = initialOrStates;
    states = statesOrContext as S;
    contextInit = maybeContext;
  } else {
    states = initialOrStates;
    initial = (Object.keys(states)[0] ?? '') as K;
    contextInit = statesOrContext as ContextInit<C> | undefined;
  }

  let factory: ContextFactory<C> | undefined;
  if (typeof contextInit === 'function') {
    factory = contextInit as ContextFactory<C>;
  } else if (contextInit !== undefined && contextInit !== null && typeof contextInit === 'object') {
    const template = contextInit;
    factory = (initData: Partial<C>) => Object.assign({}, template, initData);
  }

  return baseCreateMachine(initial, states, factory);
}

/**
 * Runtime check determining whether `v` is a signal function exposing `.peek()`.
 * @param v - Value to test.
 * @returns `true` if `v` is a function with a `.peek` method.
 */
export function isSignal<T = object>(v: T | ReadonlySignal<T>): v is ReadonlySignal<T> {
  return typeof v === 'function' && typeof (v as ReadonlySignal<T>).peek === 'function';
}
