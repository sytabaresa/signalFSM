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

export function state<const Items extends ReadonlyArray<StateItem<any, any, any, any>>>(
  ...items: Items
): StateDef<ExtractItemsEvents<Items>, never> {
  return buildState(0, undefined, expandItems(items)) as StateDef<
    ExtractItemsEvents<Items>,
    never
  >;
}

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

export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): Service<M>;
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

export function isSignal(v: unknown): v is ReadonlySignal<unknown> {
  return typeof v === 'function' && 'peek' in v;
}

