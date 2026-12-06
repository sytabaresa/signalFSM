import {
  buildState,
  createMachine as baseCreateMachine,
  isMachine,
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
} from './types.js';

/**
 * Polymorphic `invoke` helper accepting either a child {@link MachineDef} or an async/factory function.
 * @param source - Child machine definition or function returning a `Promise` or child machine.
 * @param items - State items active while the invocation runs.
 * @returns A compiled {@link StateDef}.
 */
export function invoke<
  M extends MachineDef = never,
  R extends Promise<object | string | number | boolean | bigint | symbol | void | null | undefined> | MachineDef = Promise<object>,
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
  return buildState(isMachine(source) ? 2 : 1, source, items) as StateDef<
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
