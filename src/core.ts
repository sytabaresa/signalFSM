import { debugHooks, isMachine } from './machine.js';
import type {
  CompiledTransition,
  ContextFactory,
  InterpretOptions,
  InvokeMeta,
  MachineDef,
  OnChangeCallback,
  SendEvent,
  Service,
  TransitionModifier,
} from './types.js';

export {
  createMachine,
  state,
  final,
  transition,
  immediate,
  guard,
  reduce,
  action,
  invoke,
  isMachine,
  debugHooks,
} from './machine.js';

export type {
  InvokeMeta,
  ContextFactory,
  ContextInit,
  GuardFunction,
  ReduceFunction,
  ActionFunction,
  Guard,
  Reducer,
  Action,
  TransitionModifier,
  TransitionDef,
  ImmediateDef,
  StateItem,
  StateDef,
  StatesMap,
  MachineDef,
  StateOf,
  ContextOf,
  EventsOf,
  ChildMachineOf,
  SendEvent,
  SendFunction,
  OnChangeCallback,
  InterpretOptions,
  Service,
  DebugHooks,
} from './types.js';

const match = (list: CompiledTransition[], ctx: unknown, ev: unknown) => {
  outer: for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    for (let j = 0; j < t.m.length; j++) {
      if (t.m[j]!.k === 0 && !t.m[j]!.f(ctx, ev)) continue outer;
    }
    return t;
  }
};

const run = (m: TransitionModifier[], ctx: unknown, ev: unknown) => {
  for (let i = 0; i < m.length; i++) {
    if (m[i]!.k === 1) ctx = m[i]!.f(ctx, ev);
    else if (m[i]!.k === 2) m[i]!.f(ctx, ev);
  }
  return ctx;
};

export type CoreService<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> = Omit<
  Service<M>,
  'subscribe'
>;

export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): CoreService<M>;
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<M['_context']> | Record<string, any>,
  event?: unknown,
): CoreService<M>;
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  optsOrCb?: InterpretOptions<M> | OnChangeCallback<M>,
  maybeInit?: Partial<M['_context']> | Record<string, any>,
  maybeEv?: unknown,
): CoreService<M> {
  const isFn = typeof optsOrCb === 'function';
  const onChange = isFn ? optsOrCb : optsOrCb?.onChange;
  const initData = isFn ? maybeInit : optsOrCb?.initialContext;
  const initEv = isFn ? maybeEv : optsOrCb?.event;

  let cur: string = machine.initial;
  const rawInit = machine.contextInit;
  let ctx: any =
    typeof rawInit === 'function'
      ? (rawInit as ContextFactory<any>)(initData, initEv)
      : rawInit && typeof rawInit === 'object'
        ? Object.assign({}, rawInit, initData)
        : (initData ?? {});

  let disposed = 0;
  let epoch = 0;
  let activeChild: CoreService<any> | undefined;

  const current = (() => cur) as CoreService<M>['current'];
  current.peek = () => cur as ReturnType<CoreService<M>['current']>;

  const context = (() => ctx) as CoreService<M>['context'];
  context.peek = () => ctx;

  const child = (() => activeChild) as CoreService<M>['child'];
  child.peek = () => activeChild as ReturnType<CoreService<M>['child']>;

  const isFinal = (() => !!machine.states[cur]?.final) as CoreService<M>['isFinal'];
  isFinal.peek = () => !!machine.states[cur]?.final;

  const clear = () => {
    if (activeChild) {
      const c = activeChild;
      activeChild = undefined;
      c.dispose();
    }
  };

  const enter = (
    name: string,
    nextCtx: unknown,
    prev: unknown,
    ev: unknown,
    isInit: number,
    notify: number,
  ) => {
    if (disposed) return;
    if (!isInit) clear();

    let steps = 0;
    const max = debugHooks.maxImmediateSteps ?? 100;

    while (true) {
      const myEpoch = ++epoch;

      if (!isInit || steps) {
        ctx = nextCtx;
        cur = name;
        debugHooks.onEnter?.(machine, name, nextCtx, prev, ev);
      }

      const def = machine.states[name];
      if (!def) break;

      const imm = def.immediates.length ? match(def.immediates, nextCtx, ev) : undefined;
      if (imm) {
        if (++steps > max) throw new Error(`Infinite immediate loop at "${name}"`);
        prev = nextCtx;
        nextCtx = run(imm.m, nextCtx, ev);
        name = imm.to;
        continue;
      }

      if (def.invokeKind) {
        let res: unknown;
        if (def.invokeKind === 2) {
          res = def.invokeSource;
        } else {
          try {
            res = (def.invokeSource as (c: unknown, e: unknown, m?: InvokeMeta) => unknown)(
              nextCtx,
              ev,
            );
          } catch (err) {
            res = Promise.reject(err);
          }
        }

        if (isMachine(res)) {
          let initing = 1;
          const cSvc = interpret(
            res,
            (changed) => {
              if (disposed || epoch !== myEpoch) return;
              onChange?.(changed as Service<any>);
              if (!initing && activeChild === cSvc && cSvc.isFinal()) {
                const data = cSvc.context();
                activeChild = undefined;
                cSvc.dispose();
                send({ type: 'done', data });
              }
            },
            nextCtx as Record<string, any>,
            ev,
          );
          if (disposed || epoch !== myEpoch) {
            cSvc.dispose();
            break;
          }
          if (cSvc.isFinal()) {
            const data = cSvc.context();
            cSvc.dispose();
            const dEv = { type: 'done', data };
            const dT = def.transitions['done'] && match(def.transitions['done'], nextCtx, dEv);
            if (dT) {
              if (++steps > max) throw new Error(`Infinite invoke loop at "${name}"`);
              prev = nextCtx;
              nextCtx = run(dT.m, nextCtx, dEv);
              name = dT.to;
              ev = dEv;
              continue;
            }
            break;
          }
          initing = 0;
          activeChild = cSvc;
          break;
        } else {
          Promise.resolve(res).then(
            (data) => !disposed && epoch === myEpoch && send({ type: 'done', data }),
            (error) => !disposed && epoch === myEpoch && send({ type: 'error', error }),
          );
        }
      }
      break;
    }

    if (notify && !disposed) onChange?.(service as unknown as Service<M>);
  };

  function send(raw: SendEvent<string>, payload?: Record<string, any>): void {
    if (disposed) return;
    const isStr = typeof raw === 'string';
    const name = isStr ? raw : raw.type;
    const ev = isStr && payload !== undefined ? { type: raw, ...payload } : raw;
    const list = machine.states[cur]?.transitions[name];
    if (!list) {
      debugHooks.onUnhandledEvent?.(name, cur);
      return;
    }
    const t = match(list, ctx, ev);
    if (t) enter(t.to, t.m.length ? run(t.m, ctx, ev) : ctx, ctx, ev, 0, 1);
  }

  const service: CoreService<M> = {
    machine,
    current,
    context,
    child,
    isFinal,
    get isDisposed() {
      return !!disposed;
    },
    matches: (s) => cur === s,
    send: send as CoreService<M>['send'],
    dispose() {
      if (!disposed) {
        disposed = 1;
        ++epoch;
        clear();
      }
    },
  };

  enter(machine.initial, ctx, ctx, initEv, 1, 0);
  return service;
}

