import type {
  Action,
  ActionFunction,
  CompiledStep,
  CompiledTransition,
  CompiledWatcher,
  ContextInit,
  DebugHooks,
  Guard,
  GuardFunction,
  ImmediateDef,
  InvokeMeta,
  MachineDef,
  Reducer,
  ReduceFunction,
  StateDef,
  StateItem,
  StatesMap,
  TransitionDef,
  TransitionModifier,
  WatchDef,
  ExtractItemsEvents,
} from './types.js';

const MACHINE_SYMBOL = Symbol.for('signal-fsm.machine');

export const debugHooks: DebugHooks = {};

export function isMachine(value: unknown): value is MachineDef<any, any, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[MACHINE_SYMBOL] === true
  );
}

// --- Modifiers ---

export function guard<C = any, E = any>(fn: GuardFunction<C, E>): Guard<C, E> {
  return { kind: 'guard', fn };
}

export function reduce<C = any, E = any>(fn: ReduceFunction<C, E>): Reducer<C, E> {
  return { kind: 'reduce', fn };
}

export function action<C = any, E = any>(fn: ActionFunction<C, E>): Action<C, E> {
  return { kind: 'action', fn };
}

// --- Transition Compilation ---

function compileGuards<C, E>(
  guards: GuardFunction<C, E>[],
): ((context: C, event: E) => boolean) | null {
  const len = guards.length;
  if (len === 0) return null;
  if (len === 1) return guards[0]!;
  if (len === 2) {
    const g0 = guards[0]!;
    const g1 = guards[1]!;
    return (ctx, ev) => g0(ctx, ev) && g1(ctx, ev);
  }
  return (ctx, ev) => {
    for (let i = 0; i < len; i++) {
      if (!guards[i]!(ctx, ev)) return false;
    }
    return true;
  };
}

function compileSteps<C, E>(
  steps: CompiledStep<C, E>[],
): ((context: C, event: E) => C) | null {
  const len = steps.length;
  if (len === 0) return null;
  if (len === 1) {
    const s0 = steps[0]!;
    if (s0.isAction) {
      const fn = s0.fn;
      return (ctx, ev) => {
        fn(ctx, ev);
        return ctx;
      };
    }
    return s0.fn as (ctx: C, ev: E) => C;
  }
  return (ctx, ev) => {
    let acc = ctx;
    for (let i = 0; i < len; i++) {
      const step = steps[i]!;
      if (step.isAction) {
        step.fn(acc, ev);
      } else {
        acc = step.fn(acc, ev) as C;
      }
    }
    return acc;
  };
}

function makeCompiledTransition<
  Kind extends 'transition' | 'immediate',
  Event extends string,
  Target extends string,
  C,
  E,
>(
  kind: Kind,
  from: Event | null,
  to: Target,
  modifiers: TransitionModifier<C, E>[],
): CompiledTransition<Event, Target, C, E> {
  const guards: GuardFunction<C, E>[] = [];
  const steps: CompiledStep<C, E>[] = [];

  for (let i = 0; i < modifiers.length; i++) {
    const mod = modifiers[i]!;
    if (mod.kind === 'guard') {
      guards.push(mod.fn);
    } else if (mod.kind === 'reduce') {
      steps.push({ isAction: false, fn: mod.fn });
    } else if (mod.kind === 'action') {
      steps.push({ isAction: true, fn: mod.fn });
    }
  }

  return {
    kind,
    from,
    to,
    guardCheck: compileGuards(guards),
    stepRunner: compileSteps(steps),
  };
}

export function transition<
  Event extends string,
  Target extends string = string,
>(
  event: Event,
  target: Target,
  ...modifiers: TransitionModifier<any, any>[]
): TransitionDef<Event, Target, any, any> {
  return makeCompiledTransition('transition', event, target, modifiers) as TransitionDef<
    Event,
    Target,
    any,
    any
  >;
}

export function immediate<Target extends string = string>(
  target: Target,
  ...modifiers: TransitionModifier<any, any>[]
): ImmediateDef<Target, any, any> {
  return makeCompiledTransition('immediate', null, target, modifiers) as ImmediateDef<
    Target,
    any,
    any
  >;
}

export function watch<C = any, Target extends string = string>(
  selector: (context: C) => unknown,
  eventOrTarget: string | TransitionDef<string, Target, any, any>,
  ...modifiers: TransitionModifier<any, any>[]
): WatchDef<C, any, Target> {
  if (typeof eventOrTarget === 'object' && eventOrTarget !== null && eventOrTarget.kind === 'transition') {
    return {
      kind: 'watch',
      selector,
      event: null,
      transition: eventOrTarget,
    };
  }
  if (modifiers.length > 0) {
    return {
      kind: 'watch',
      selector,
      event: null,
      transition: makeCompiledTransition(
        'transition',
        '__WATCH__',
        eventOrTarget as Target,
        modifiers,
      ),
    };
  }
  return {
    kind: 'watch',
    selector,
    event: eventOrTarget as string,
    transition: null,
  };
}

// --- States & Invoke ---

function buildState<
  Items extends ReadonlyArray<StateItem<any, any, any, any>>,
  ChildM extends MachineDef<any, any, any> | never = never,
>(
  invokeKind: 'none' | 'fn' | 'machine',
  invokeSource: unknown,
  items: Items,
): StateDef<ExtractItemsEvents<Items>, ChildM> {
  const transitions: Record<string, CompiledTransition[]> = Object.create(null);
  const immediates: CompiledTransition[] = [];
  const watchers: CompiledWatcher[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.kind === 'transition') {
      const ev = item.from!;
      let list = transitions[ev];
      if (list === undefined) {
        list = [];
        transitions[ev] = list;
      }
      list.push(item);
    } else if (item.kind === 'immediate') {
      immediates.push(item);
    } else if (item.kind === 'watch') {
      watchers.push(item);
    }
  }

  return {
    final: items.length === 0 && invokeKind === 'none',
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
  return buildState('none', undefined, items);
}

export function final(): StateDef<never, never> {
  return buildState('none', undefined, []);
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
  const kind = isMachine(source) ? 'machine' : 'fn';
  return buildState(kind, source, items) as StateDef<
    ExtractItemsEvents<Items>,
    [M] extends [never] ? (R extends MachineDef<any, any, any> ? R : never) : M
  >;
}

// --- createMachine ---

export function createMachine<
  const S extends StatesMap,
  C = Record<string, any>,
>(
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

  if (debugHooks.onCreate !== undefined) {
    debugHooks.onCreate(initial, states);
  }

  const machine: MachineDef<any, any, any> = {
    initial,
    states,
    contextInit,
  };
  Object.defineProperty(machine, MACHINE_SYMBOL, { value: true });
  return machine;
}
