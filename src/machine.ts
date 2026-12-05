import type {
  Action,
  ActionFunction,
  CompiledTransition,
  CompiledWatcher,
  ContextInit,
  DebugHooks,
  ExtractItemsEvents,
  Guard,
  GuardFunction,
  ImmediateDef,
  InvokeMeta,
  MachineDef,
  ReduceFunction,
  Reducer,
  StateDef,
  StateItem,
  StatesMap,
  TransitionDef,
  TransitionModifier,
  WatchDef,
} from './types.js';

const MACHINE_SYM = Symbol.for('signal-fsm.machine');

export const debugHooks: DebugHooks = {};

export function isMachine(value: unknown): value is MachineDef<any, any, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[MACHINE_SYM] === true
  );
}

export function guard<C = any, E = any>(f: GuardFunction<C, E>): Guard<C, E> {
  return { k: 0, f };
}

export function reduce<C = any, E = any>(f: ReduceFunction<C, E>): Reducer<C, E> {
  return { k: 1, f };
}

export function action<C = any, E = any>(f: ActionFunction<C, E>): Action<C, E> {
  return { k: 2, f };
}

export function transition<Event extends string, Target extends string = string>(
  from: Event,
  to: Target,
  ...m: TransitionModifier<any, any>[]
): TransitionDef<Event, Target, any, any> {
  return { k: 3, from, to, m };
}

export function immediate<Target extends string = string>(
  to: Target,
  ...m: TransitionModifier<any, any>[]
): ImmediateDef<Target, any, any> {
  return { k: 4, from: null, to, m };
}

export function watch<C = any, Target extends string = string>(
  selector: (context: C) => unknown,
  eventOrTarget: string | TransitionDef<string, Target, any, any>,
  ...m: TransitionModifier<any, any>[]
): WatchDef<C, any, Target> {
  if (typeof eventOrTarget === 'object' && eventOrTarget !== null) {
    return { k: 5, selector, event: null, transition: eventOrTarget };
  }
  if (m.length > 0) {
    return {
      k: 5,
      selector,
      event: null,
      transition: { k: 3, from: '__WATCH__', to: eventOrTarget as Target, m },
    };
  }
  return { k: 5, selector, event: eventOrTarget, transition: null };
}

function buildState<
  Items extends ReadonlyArray<StateItem<any, any, any, any>>,
  ChildM extends MachineDef<any, any, any> | never = never,
>(
  invokeKind: 0 | 1 | 2,
  invokeSource: unknown,
  items: Items,
): StateDef<ExtractItemsEvents<Items>, ChildM> {
  const transitions: Record<string, CompiledTransition[]> = Object.create(null);
  const immediates: CompiledTransition[] = [];
  const watchers: CompiledWatcher[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.k === 3) {
      const ev = item.from!;
      (transitions[ev] ??= []).push(item);
    } else if (item.k === 4) {
      immediates.push(item);
    } else {
      watchers.push(item);
    }
  }

  return {
    final: items.length === 0 && invokeKind === 0,
    transitions,
    immediates,
    watchers,
    invokeSource,
    invokeKind,
  };
}

export function state<const Items extends ReadonlyArray<StateItem<any, any, any, any>>>(
  ...items: Items
): StateDef<ExtractItemsEvents<Items>, never> {
  return buildState(0, undefined, items);
}

export function final(): StateDef<never, never> {
  return buildState(0, undefined, []);
}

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
  return buildState(isMachine(source) ? 2 : 1, source, items) as StateDef<
    ExtractItemsEvents<Items>,
    [M] extends [never] ? (R extends MachineDef<any, any, any> ? R : never) : M
  >;
}

export function createMachine<const S extends StatesMap, C = Record<string, any>>(
  states: S,
  contextInit?: ContextInit<C>,
): MachineDef<S, C, keyof S & string>;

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

  debugHooks.onCreate?.(initial, states);

  const machine: MachineDef<any, any, any> = {
    initial,
    states,
    contextInit,
  };
  (machine as unknown as Record<symbol, boolean>)[MACHINE_SYM] = true;
  return machine;
}
