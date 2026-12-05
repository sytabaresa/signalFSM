import {
  debugHooks,
  isMachine,
  matchTransitions,
  runModifiers,
} from './machine.js';
import type {
  ContextFactory,
  InterpretOptions,
  InvokeMeta,
  MachineDef,
  Service,
  StrictSendFunction,
} from './types.js';

export {
  createMachineStrict,
  state,
  final,
  transition,
  immediate,
  guard,
  reduce,
  action,
  invokeFn,
  invokeMachine,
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
  StrictSendFunction,
  OnChangeCallback,
  InterpretOptions,
  Service,
  DebugHooks,
} from './types.js';

export type CoreService<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> = Omit<
  Service<M>,
  'subscribe' | 'send'
> & {
  readonly send: StrictSendFunction<
    M extends MachineDef<any, any, any> ? Parameters<Service<M>['send']>[0] & string : string
  >;
};

export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): CoreService<M> {
  const onChange = options?.onChange;
  const initData = options?.initialContext;
  const initEv = options?.event;

  let cur: string = machine.initial;
  let ctx: any = machine.contextInit
    ? (machine.contextInit as ContextFactory<any>)(initData, initEv)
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

      const imm = def.immediates.length ? matchTransitions(def.immediates, nextCtx, ev) : undefined;
      if (imm) {
        if (++steps > max) throw new Error(`Infinite immediate loop at "${name}"`);
        prev = nextCtx;
        nextCtx = imm.m.length ? runModifiers(imm.m, nextCtx, ev) : nextCtx;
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
          const cSvc = interpret(res, {
            onChange: (changed) => {
              if (disposed || epoch !== myEpoch) return;
              onChange?.(changed as Service<any>);
              if (!initing && activeChild === cSvc && cSvc.isFinal()) {
                const data = cSvc.context();
                activeChild = undefined;
                cSvc.dispose();
                send('done', { type: 'done', data });
              }
            },
            initialContext: nextCtx as Record<string, any>,
            event: ev,
          });
          if (disposed || epoch !== myEpoch) {
            cSvc.dispose();
            break;
          }
          if (cSvc.isFinal()) {
            const data = cSvc.context();
            cSvc.dispose();
            const dEv = { type: 'done', data };
            const dT =
              def.transitions['done'] &&
              matchTransitions(def.transitions['done'], nextCtx, dEv);
            if (dT) {
              if (++steps > max) throw new Error(`Infinite invoke loop at "${name}"`);
              prev = nextCtx;
              nextCtx = dT.m.length ? runModifiers(dT.m, nextCtx, dEv) : nextCtx;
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
            (data) => !disposed && epoch === myEpoch && send('done', { type: 'done', data }),
            (error) => !disposed && epoch === myEpoch && send('error', { type: 'error', error }),
          );
        }
      }
      break;
    }

    if (notify && !disposed) onChange?.(service as unknown as Service<M>);
  };

  function send(type: string, payload?: unknown): void {
    if (disposed) return;
    const list = machine.states[cur]?.transitions[type];
    if (!list) {
      debugHooks.onUnhandledEvent?.(type, cur);
      return;
    }
    const t = matchTransitions(list, ctx, payload);
    if (t) enter(t.to, t.m.length ? runModifiers(t.m, ctx, payload) : ctx, ctx, payload, 0, 1);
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
