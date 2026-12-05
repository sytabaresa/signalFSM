import type {
  Action,
  ActionFunction,
  CompiledTransition,
  CompiledWatcher,
  ContextFactory,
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

export function watchEvent<C = any>(
  selector: (context: C) => unknown,
  event: string,
): WatchDef<C> {
  return { k: 5, selector, event };
}

export function buildState<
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

export function invokeFn<
  R extends Promise<any> | MachineDef<any, any, any> = Promise<any>,
  const Items extends ReadonlyArray<StateItem<any, any, any, any>> = [],
>(
  fn: (context: any, event: any, meta: InvokeMeta) => R,
  ...items: Items
): StateDef<
  ExtractItemsEvents<Items>,
  R extends MachineDef<any, any, any> ? R : never
> {
  return buildState(1, fn, items) as StateDef<
    ExtractItemsEvents<Items>,
    R extends MachineDef<any, any, any> ? R : never
  >;
}

export function invokeMachine<
  M extends MachineDef<any, any, any>,
  const Items extends ReadonlyArray<StateItem<any, any, any, any>> = [],
>(machine: M, ...items: Items): StateDef<ExtractItemsEvents<Items>, M> {
  return buildState(2, machine, items);
}

export function createMachineStrict<
  const S extends StatesMap,
  K extends keyof S & string = keyof S & string,
  C = Record<string, any>,
>(
  initial: K,
  states: S,
  contextFactory?: ContextFactory<C>,
): MachineDef<S, C, K> {
  debugHooks.onCreate?.(initial, states);
  return {
    _m: 1,
    initial,
    states,
    contextInit: contextFactory,
  } as MachineDef<S, C, K>;
}
