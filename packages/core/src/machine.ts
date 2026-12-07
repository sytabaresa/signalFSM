import type {
  Action,
  ActionFunction,
  CompiledTransition,
  CompiledWatcher,
  ContextFactory,
  DebugHook,
  ExtractItemsEvents,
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
  TransducerResult,
  TransitionDef,
  TransitionModifier,
  WatchDef,
} from './types.js';

import {
  InvokeKind,
  ItemKind,
  ModifierKind,
} from './types.js';

const EMPTY: any[] = [];

/** Shared frozen-empty output array sentinel (zero heap allocation). */
export const NO_OUTPUT: readonly never[] = EMPTY as never[];

/** Single optional debug hook registered by `@signal-fsm/core/debug`. */
export let debugHook: DebugHook | undefined;

/** Register or clear the global {@link debugHook} dispatcher. */
export function setDebugHook(fn?: DebugHook): void {
  debugHook = fn;
}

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
 * Find the first transition in `list` whose guard modifiers all return truthy.
 * @param list - Candidate transitions for an event or immediate step.
 * @param ctx - Current machine context.
 * @param ev - Event payload (or `undefined` for immediate transitions).
 * @returns The first matching {@link CompiledTransition}, or `undefined` if all guards fail.
 */
export function matchTransitions<
  T extends {
    readonly from: string | null;
    readonly to: string;
    readonly m: TransitionModifier<any, any, any>[];
  },
>(
  list: ReadonlyArray<T>,
  ctx: unknown,
  ev: unknown,
  stateName = '',
): T | undefined {
  const dbg = debugHook;
  outer: for (const t of list) {
    for (const mod of t.m) {
      if (mod.k === ModifierKind.Guard) {
        const ok = dbg ? dbg('guard', mod.f, ctx, ev, stateName, t.from, t.to) : mod.f(ctx, ev);
        if (!ok) continue outer;
      }
    }
    return t;
  }
}

/**
 * Execute all reducer (`k: 1`), action (`k: 2`), output (`k: 6`), and transducer (`k: 7`)
 * modifiers on a matched transition in declaration order.
 * @param m - Transition modifiers array.
 * @param ctx - Current machine context.
 * @param ev - Triggering event payload.
 * @param out - Optional output accumulator array.
 * @param stateName - Optional active state name for debug diagnostics.
 * @param eventName - Optional event name (`null` for immediate transitions) for debug diagnostics.
 * @returns The resulting context after all reducers and transducers have run.
 */
export function runModifiers(
  m: TransitionModifier<any, any, any>[],
  ctx: unknown,
  ev: unknown,
  out?: unknown[],
  stateName = '',
  eventName: string | null = null,
): unknown {
  const dbg = debugHook;
  for (const mod of m) {
    if (mod.k === ModifierKind.Guard) continue;
    const res = dbg ? dbg('mod', mod, ctx, ev, stateName, eventName) : mod.f(ctx, ev);
    if (mod.k === ModifierKind.Reduce) {
      ctx = res;
    } else if (mod.k === ModifierKind.Output) {
      if (out) out.push(res);
    } else if (mod.k === ModifierKind.Transduce) {
      const tr = res as TransducerResult;
      ctx = tr.context;
      if (out && tr.outputs !== undefined) {
        if (Array.isArray(tr.outputs)) {
          out.push(...tr.outputs);
        } else {
          out.push(tr.outputs);
        }
      }
    }
  }
  return ctx;
}

/**
 * Create a guard modifier that blocks a transition unless `f(context, event)` returns `true`.
 * @param f - Predicate function.
 * @returns A compiled {@link Guard}.
 */
export function guard<C = any, E = any>(f: GuardFunction<C, E>): Guard<C, E> {
  return { k: ModifierKind.Guard, f };
}

/**
 * Create a reducer modifier that transforms machine context during a transition.
 * @param f - Pure reducer returning the next context.
 * @returns A compiled {@link Reducer}.
 */
export function reduce<C = any, E = any>(f: ReduceFunction<C, E>): Reducer<C, E> {
  return { k: ModifierKind.Reduce, f };
}

/**
 * Create a side-effect action modifier executed when a transition fires.
 * @param f - Action callback receiving `(context, event)`.
 * @returns A compiled {@link Action}.
 */
export function action<C = any, E = any>(f: ActionFunction<C, E>): Action<C, E> {
  return { k: ModifierKind.Action, f };
}

/**
 * Create a pure output modifier that emits a command/output value when a transition fires.
 * @param fnOrValue - Static output value or pure factory `(context, event) => output`.
 * @returns A compiled {@link Output}.
 */
export function output<C = any, E = any, O = any>(
  fnOrValue: OutputFactory<C, E, O> | O,
): Output<C, E, O> {
  const f: OutputFactory<C, E, O> =
    typeof fnOrValue === 'function'
      ? (fnOrValue as OutputFactory<C, E, O>)
      : () => fnOrValue;
  return { k: ModifierKind.Output, f };
}

/**
 * Create a Kingly-style transducer modifier returning `{ context, outputs? }`.
 * @param f - Pure transducer receiving `(context, event)`.
 * @returns A compiled {@link Transducer}.
 */
export function transduce<C = any, E = any, O = any>(
  f: TransduceFunction<C, E, O>,
): Transducer<C, E, O> {
  return { k: ModifierKind.Transduce, f };
}

/**
 * Define an event-driven transition from the current state to `to`.
 * @param from - Event name that triggers this transition.
 * @param to - Target state name.
 * @param m - Optional guards, reducers, and actions.
 * @returns A {@link TransitionDef}.
 */
export function transition<Event extends string, Target extends string = string>(
  from: Event,
  to: Target,
  ...m: TransitionModifier<any, any>[]
): TransitionDef<Event, Target, any, any> {
  return { k: ItemKind.Transition, from, to, m };
}

/**
 * Define an eventless (immediate) transition evaluated automatically upon entering a state.
 * @param to - Target state name.
 * @param m - Optional guards, reducers, and actions.
 * @returns An {@link ImmediateDef}.
 */
export function immediate<Target extends string = string>(
  to: Target,
  ...m: TransitionModifier<any, any>[]
): ImmediateDef<Target, any, any> {
  return { k: ItemKind.Immediate, from: null, to, m };
}

/**
 * Define a reactive watcher that transitions to `to` when `selector(context)` becomes truthy.
 * @param selector - Signal/context selector tracked inside reactive interpreters.
 * @param to - Target state name.
 * @param m - Optional transition modifiers (`guard`, `reduce`, `action`, `output`, `transduce`).
 * @returns A {@link WatchDef}.
 */
export function watch<
  C = object,
  Target extends string = string,
  E = object,
  R = boolean | object | string | number | null | undefined,
>(
  selector: (context: C) => R,
  to: Target,
  ...m: TransitionModifier<C, E>[]
): WatchDef<Target, C, E> {
  return { k: ItemKind.Watch, from: null, to, m, selector };
}

/**
 * Compile a flat list of state items into a {@link StateDef} lookup structure.
 * @param invokeKind - {@link InvokeKind} for plain/final, function invoke, or child machine invoke.
 * @param invokeSource - Invoked function or child machine definition, if any.
 * @param items - Transitions, immediates, and watchers belonging to the state.
 * @returns A compiled {@link StateDef}.
 */
export function buildState<
  Items extends ReadonlyArray<StateItem<any, any, any, any>>,
  ChildM extends MachineDef<any, any, any> | never = never,
>(
  invokeKind: InvokeKind,
  invokeSource: unknown,
  items: Items,
): StateDef<ExtractItemsEvents<Items>, ChildM> {
  const transitions: Record<string, CompiledTransition[]> = Object.create(null);
  let immediates: CompiledTransition[] | undefined;
  let watchers: CompiledWatcher[] | undefined;

  for (const item of items) {
    if (item.k === ItemKind.Transition) {
      const ev = item.from!;
      (transitions[ev] ??= []).push(item);
    } else if (item.k === ItemKind.Immediate) {
      (immediates ??= []).push(item);
    } else {
      (watchers ??= []).push(item);
    }
  }

  return {
    final: items.length === 0 && invokeKind === InvokeKind.None,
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
export function state<const Items extends ReadonlyArray<StateItem<any, any, any, any>>>(
  ...items: Items
): StateDef<ExtractItemsEvents<Items>, never> {
  return buildState(InvokeKind.None, undefined, items);
}

/**
 * Define a terminal final state with no outgoing transitions.
 * @returns A final {@link StateDef}.
 */
export function final(): StateDef<never, never> {
  return buildState(InvokeKind.None, undefined, []);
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
  const Items extends ReadonlyArray<StateItem<any, any, any, any>> = [],
>(
  fn: (context: any, event: any, meta: InvokeMeta) => R,
  ...items: Items
): StateDef<
  ExtractItemsEvents<Items>,
  R extends MachineDef<any, any, any> ? R : never
> {
  return buildState(InvokeKind.Function, fn, items) as StateDef<
    ExtractItemsEvents<Items>,
    R extends MachineDef<any, any, any> ? R : never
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
  const Items extends ReadonlyArray<StateItem<any, any, any, any>> = [],
>(machine: M, ...items: Items): StateDef<ExtractItemsEvents<Items>, M> {
  return buildState(InvokeKind.Machine, machine, items);
}

/**
 * Wrap a {@link MachineDef} so it remembers its last active non-final state across exits/disposals
 * and resumes from that state on re-entry (resets to `machine.initial` after reaching a `final()` state).
 * Zero runtime overhead in interpreters when not imported.
 * @param machine - Machine definition to wrap with history memory.
 * @returns A wrapped {@link MachineDef} preserving the original state, event, and context types.
 */
export function withHistory<M extends MachineDef<any, any, any>>(machine: M): M {
  let lastState: string | undefined;
  const states: StatesMap = Object.create(null);
  const nonFinalNames: string[] = [];

  const wrapEdges = <T extends { readonly to: string; readonly m: TransitionModifier[] }>(
    edges: T[],
  ): T[] =>
    edges.map((e) => {
      const isTargetFinal = !!machine.states[e.to]?.final;
      return {
        ...e,
        m: [
          ...e.m,
          action(() => {
            lastState = isTargetFinal ? undefined : e.to;
          }),
        ],
      };
    });

  for (const name of Object.keys(machine.states)) {
    const def = machine.states[name]!;
    if (!def.final) nonFinalNames.push(name);

    const transitions: Record<string, CompiledTransition[]> = Object.create(null);
    for (const ev of Object.keys(def.transitions)) {
      transitions[ev] = wrapEdges(def.transitions[ev]!);
    }

    states[name] = {
      ...def,
      transitions,
      immediates: wrapEdges(def.immediates),
      watchers: wrapEdges(def.watchers),
    };
  }

  states['__hist'] = state(
    ...nonFinalNames.map((s) => immediate(s, guard(() => lastState === s))),
    immediate(
      machine.initial,
      action(() => {
        lastState = machine.states[machine.initial]?.final ? undefined : machine.initial;
      }),
    ),
  );

  return createMachine('__hist', states, machine.contextInit) as unknown as M;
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
  if (debugHook) debugHook('create', initial, states);
  return {
    _m: 1,
    initial,
    states,
    contextInit: contextFactory,
  } as MachineDef<S, C, K>;
}

