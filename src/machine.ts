import type {
  Action,
  ActionFunction,
  CompiledTransition,
  CompiledWatcher,
  ContextFactory,
  ContextInit,
  DebugHooks,
  ExtractItemsEvents,
  Guard,
  GuardFunction,
  ImmediateDef,
  InterpretOptions,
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

const EMPTY: any[] = [];

export const debugHooks: DebugHooks = {};

export function isMachine(value: unknown): value is MachineDef<any, any, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _m?: number })._m === 1
  );
}

export function matchTransitions(
  list: CompiledTransition[],
  ctx: unknown,
  ev: unknown,
): CompiledTransition | undefined {
  if (list.length === 1 && list[0]!.m.length === 0) return list[0];
  outer: for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    for (let j = 0; j < t.m.length; j++) {
      if (t.m[j]!.k === 0 && !t.m[j]!.f(ctx, ev)) continue outer;
    }
    return t;
  }
}

export function runModifiers(m: TransitionModifier[], ctx: unknown, ev: unknown): unknown {
  for (let i = 0; i < m.length; i++) {
    if (m[i]!.k === 1) ctx = m[i]!.f(ctx, ev);
    else if (m[i]!.k === 2) m[i]!.f(ctx, ev);
  }
  return ctx;
}

export function initContext(
  machine: MachineDef<any, any, any>,
  initData: unknown,
  ev: unknown,
): any {
  const init = machine.contextInit;
  if (typeof init === 'function') return (init as ContextFactory<any>)(initData, ev);
  if (init && typeof init === 'object') {
    return initData && typeof initData === 'object'
      ? Object.assign({}, init, initData)
      : Object.assign({}, init);
  }
  return initData ?? {};
}

export function resolveInterpretOptions<M extends MachineDef<any, any, any>>(
  optionsOrInitialContext?:
    | InterpretOptions<M>
    | Partial<M['_context']>
    | Record<string, any>,
): InterpretOptions<M> | undefined {
  if (optionsOrInitialContext === undefined || optionsOrInitialContext === null) {
    return undefined;
  }
  if (typeof optionsOrInitialContext === 'object') {
    const keys = Object.keys(optionsOrInitialContext);
    if (keys.length > 0) {
      let allKnown = true;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i]!;
        if (k !== 'onChange' && k !== 'initialContext' && k !== 'event') {
          allKnown = false;
          break;
        }
      }
      if (allKnown) return optionsOrInitialContext as InterpretOptions<M>;
    }
  }
  return { initialContext: optionsOrInitialContext as Partial<M['_context']> };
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
  let immediates: CompiledTransition[] | undefined;
  let watchers: CompiledWatcher[] | undefined;

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.k === 3) {
      const ev = item.from!;
      (transitions[ev] ??= []).push(item);
    } else if (item.k === 4) {
      (immediates ??= []).push(item);
    } else {
      (watchers ??= []).push(item);
    }
  }

  return {
    final: items.length === 0 && invokeKind === 0,
    transitions,
    immediates: immediates ?? EMPTY,
    watchers: watchers ?? EMPTY,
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

  return {
    _m: 1,
    initial,
    states,
    contextInit,
  } as MachineDef<any, any, any>;
}
