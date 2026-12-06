import type {
  Action,
  ActionFunction,
  CompiledTransition,
  CompiledWatcher,
  ContextFactory,
  DebugHooks,
  ExtractItemsEvents,
  ExtractItemsOutputs,
  ExtractModifiersOutput,
  Guard,
  GuardFunction,
  ImmediateDef,
  InvokeMeta,
  MachineDef,
  Output,
  OutputFactory,
  ReduceFunction,
  Reducer,
  StateDef,
  StateItem,
  StatesMap,
  TransduceFunction,
  Transducer,
  TransitionDef,
  TransitionModifier,
  WatchDef,
} from './types.js';

const EMPTY: never[] = [];

/** Shared zero-allocation empty output array returned when a transition fires without emitting outputs. */
export const NO_OUTPUT: readonly never[] = EMPTY;

/** Global mutable debug hooks registry consumed by machine creation and interpreters. */
export const debugHooks: DebugHooks = {};

/**
 * Type guard checking whether an unknown value is a compiled {@link MachineDef}.
 * Uses the portable `_m === 1` tag rather than `Symbol.for`.
 * @param value - Value to inspect.
 * @returns `true` if `value` is a compiled machine definition.
 */
export function isMachine(value: unknown): value is MachineDef<any, any, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _m?: number })._m === 1
  );
}

/**
 * Append an emitted output item or array of items into `acc` without allocating on `undefined` or `[]`.
 * @param acc - Existing mutable output accumulator or `null`.
 * @param val - Output value or array returned by `output` / `transduce`.
 * @returns Updated accumulator or `null` if still empty.
 */
export function appendOutputs(acc: unknown[] | null, val: unknown): unknown[] | null {
  if (val === undefined) return acc;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      if (val[i] !== undefined) (acc ??= []).push(val[i]);
    }
    return acc;
  }
  (acc ??= []).push(val);
  return acc;
}

/**
 * Find the first transition in `list` whose guard modifiers all return truthy.
 * Delegates to `debugHooks.match` only when `@signal-fsm/core/debug` tracing/strict checks are active.
 */
export function matchTransitions(
  list: CompiledTransition[],
  ctx: unknown,
  ev: unknown,
  machine?: MachineDef<any, any, any>,
  fromState?: string,
  eventName?: string | null,
): CompiledTransition | undefined {
  if (debugHooks.match) {
    return debugHooks.match(list, ctx, ev, machine, fromState, eventName);
  }
  outer: for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    for (let j = 0; j < t.m.length; j++) {
      if (t.m[j]!.k === 0 && !t.m[j]!.f(ctx, ev)) continue outer;
    }
    return t;
  }
  return undefined;
}

/**
 * Execute transition modifiers in declaration order, updating `ctx` and accumulating emitted outputs.
 * Delegates to `debugHooks.runMods` only when `@signal-fsm/core/debug` error wrapping is active.
 */
export function runStepModifiers(
  m: TransitionModifier[],
  ctx: unknown,
  ev: unknown,
  outAcc: unknown[] | null,
  runActions: boolean,
  machine?: MachineDef<any, any, any>,
  fromState?: string,
  eventName?: string | null,
): { ctx: unknown; out: unknown[] | null } {
  if (debugHooks.runMods) {
    return debugHooks.runMods(m, ctx, ev, outAcc, runActions, machine, fromState, eventName);
  }
  for (let i = 0; i < m.length; i++) {
    const mod = m[i]!;
    if (mod.k === 1) {
      ctx = mod.f(ctx, ev);
    } else if (mod.k === 2) {
      if (runActions) mod.f(ctx, ev);
    } else if (mod.k === 6) {
      outAcc = appendOutputs(outAcc, mod.f(ctx, ev));
    } else if (mod.k === 7) {
      const res = mod.f(ctx, ev);
      ctx = res.context;
      outAcc = appendOutputs(outAcc, res.outputs);
    }
  }
  return { ctx, out: outAcc };
}

/**
 * Execute all reducer (`k: 1`), action (`k: 2`), and transducer (`k: 7`) modifiers and return `ctx`.
 * Preserved for direct callers such as `@signal-fsm/wasm` edge callbacks.
 * @param m - Transition modifiers array.
 * @param ctx - Current machine context.
 * @param ev - Triggering event payload.
 * @returns The resulting context after all reducers/transducers have run.
 */
export function runModifiers(m: TransitionModifier[], ctx: unknown, ev: unknown): unknown {
  return runStepModifiers(m, ctx, ev, null, true).ctx;
}

/**
 * Create a guard modifier that blocks a transition unless `f(context, event)` returns `true`.
 * @param f - Predicate function.
 * @returns A compiled {@link Guard}.
 */
export function guard<C = any, E = any>(f: GuardFunction<C, E>): Guard<C, E> {
  return { k: 0, f };
}

/**
 * Create a reducer modifier that transforms machine context during a transition.
 * @param f - Pure reducer returning the next context.
 * @returns A compiled {@link Reducer}.
 */
export function reduce<C = any, E = any>(f: ReduceFunction<C, E>): Reducer<C, E> {
  return { k: 1, f };
}

/**
 * Create a side-effect action modifier executed when a transition fires (return value is ignored).
 * @param f - Action callback receiving `(context, event)`.
 * @returns A compiled {@link Action}.
 */
export function action<C = any, E = any>(f: ActionFunction<C, E>): Action<C, E> {
  return { k: 2, f };
}

/**
 * Create a pure transducer output modifier emitting declarative command/output values without mutating `context`.
 * Accepts either a factory `(context, event) => outputOrArray` or a static output value.
 * @param fnOrValue - Pure output factory function or constant output value.
 * @returns A compiled {@link Output}.
 */
export function output<C = any, E = any, const O = any>(
  fnOrValue: OutputFactory<C, E, O> | O,
): Output<C, E, O> {
  const f: OutputFactory<C, E, O> =
    typeof fnOrValue === 'function'
      ? (fnOrValue as OutputFactory<C, E, O>)
      : () => fnOrValue;
  return { k: 6, f };
}

/**
 * Create a Kingly-style pure transducer modifier computing `{ context, outputs }` in a single pass.
 * @param f - Pure function returning `{ context, outputs? }`.
 * @returns A compiled {@link Transducer}.
 */
export function transduce<C = any, E = any, const O = any>(
  f: TransduceFunction<C, E, O>,
): Transducer<C, E, O> {
  return { k: 7, f };
}

/**
 * Define an event-driven transition from the current state to `to`.
 * @param from - Event name that triggers this transition.
 * @param to - Target state name.
 * @param m - Optional guards, reducers, actions, outputs, and transducers.
 * @returns A {@link TransitionDef}.
 */
export function transition<
  Event extends string,
  Target extends string = string,
  const Mods extends ReadonlyArray<TransitionModifier<any, any, any>> = TransitionModifier<
    any,
    any,
    any
  >[],
>(
  from: Event,
  to: Target,
  ...m: Mods
): TransitionDef<Event, Target, any, any, ExtractModifiersOutput<Mods>> {
  return { k: 3, from, to, m: m as unknown as TransitionModifier<any, any, any>[] };
}

/**
 * Define an eventless (immediate) transition evaluated automatically upon entering a state.
 * @param to - Target state name.
 * @param m - Optional guards, reducers, actions, outputs, and transducers.
 * @returns An {@link ImmediateDef}.
 */
export function immediate<
  Target extends string = string,
  const Mods extends ReadonlyArray<TransitionModifier<any, any, any>> = TransitionModifier<
    any,
    any,
    any
  >[],
>(
  to: Target,
  ...m: Mods
): ImmediateDef<Target, any, any, ExtractModifiersOutput<Mods>> {
  return { k: 4, from: null, to, m: m as unknown as TransitionModifier<any, any, any>[] };
}

/**
 * Create a reactive watcher descriptor that dispatches `event` when `selector(context)` changes.
 * @param selector - Signal/context selector tracked inside reactive interpreters.
 * @param event - Event name dispatched when the selected value changes.
 * @returns A {@link WatchDef}.
 */
export function watchEvent<C = any>(
  selector: (context: C) => unknown,
  event: string,
): WatchDef<C> {
  return { k: 5, selector, event };
}

/**
 * Compile a flat list of state items into a monomorphic {@link StateDef} lookup structure.
 * @param invokeKind - `0` for plain/final state, `1` for async/function invoke, `2` for child machine invoke.
 * @param invokeSource - Invoked function or child machine definition, if any.
 * @param items - Transitions, immediates, and watchers belonging to the state.
 * @returns A compiled {@link StateDef}.
 */
export function buildState<
  Items extends ReadonlyArray<StateItem<any, any, any, any, any>>,
  ChildM extends MachineDef<any, any, any> | never = never,
>(
  invokeKind: 0 | 1 | 2,
  invokeSource: unknown,
  items: Items,
): StateDef<ExtractItemsEvents<Items>, ChildM, ExtractItemsOutputs<Items>> {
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

/**
 * Define a standard (non-invoking) state from transitions, immediates, and watchers.
 * @param items - State items.
 * @returns A compiled {@link StateDef}.
 */
export function state<const Items extends ReadonlyArray<StateItem<any, any, any, any, any>>>(
  ...items: Items
): StateDef<ExtractItemsEvents<Items>, never, ExtractItemsOutputs<Items>> {
  return buildState(0, undefined, items);
}

/**
 * Define a terminal final state with no outgoing transitions.
 * @returns A final {@link StateDef}.
 */
export function final(): StateDef<never, never, never> {
  return buildState(0, undefined, []);
}

/**
 * Define a state that invokes an async function or child-machine factory on entry.
 * Dispatches `'done'` with `{ type: 'done', data }` on resolution or `'error'` with `{ type: 'error', error }` on rejection.
 * @param fn - Invoked function receiving `(context, event, meta)`.
 * @param items - Transitions, immediates, and watchers active while in this state.
 * @returns A compiled {@link StateDef}.
 */
export function invokeFn<
  R extends Promise<any> | MachineDef<any, any, any> = Promise<any>,
  const Items extends ReadonlyArray<StateItem<any, any, any, any, any>> = [],
>(
  fn: (context: any, event: any, meta: InvokeMeta) => R,
  ...items: Items
): StateDef<
  ExtractItemsEvents<Items>,
  R extends MachineDef<any, any, any> ? R : never,
  ExtractItemsOutputs<Items>
> {
  return buildState(1, fn, items) as StateDef<
    ExtractItemsEvents<Items>,
    R extends MachineDef<any, any, any> ? R : never,
    ExtractItemsOutputs<Items>
  >;
}

/**
 * Define a state that spawns and supervises a child state machine on entry.
 * Automatically transitions on `'done'` when the child reaches a final state.
 * @param machine - Child {@link MachineDef} to interpret.
 * @param items - Transitions, immediates, and watchers active while in this state.
 * @returns A compiled {@link StateDef}.
 */
export function invokeMachine<
  M extends MachineDef<any, any, any>,
  const Items extends ReadonlyArray<StateItem<any, any, any, any, any>> = [],
>(
  machine: M,
  ...items: Items
): StateDef<ExtractItemsEvents<Items>, M, ExtractItemsOutputs<Items>> {
  return buildState(2, machine, items);
}

/**
 * Create a compiled {@link MachineDef} with an explicit initial state and optional context factory.
 * @param initial - Name of the initial state.
 * @param states - Map of state names to {@link StateDef} definitions.
 * @param contextFactory - Optional factory producing initial context from `(initialContext, event)`.
 * @returns A compiled {@link MachineDef}.
 */
export function createMachine<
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
