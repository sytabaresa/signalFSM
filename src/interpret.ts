import { batch, effect, signal, untrack } from './signals.js';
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
  ServiceSnapshot,
  TransitionModifier,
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
  const onChange = isFn ? optsOrCb : optsOrCb?.onChange;
  const initData = isFn ? maybeInit : optsOrCb?.initialContext;
  const initEv = isFn ? maybeEv : optsOrCb?.event;

  const current = signal<string>(machine.initial);
  const rawInit = machine.contextInit;
  const initialCtx = untrack(() =>
    typeof rawInit === 'function'
      ? (rawInit as ContextFactory<any>)(initData, initEv)
      : rawInit && typeof rawInit === 'object'
        ? Object.assign({}, rawInit, initData)
        : (initData ?? {}),
  );
  const context = signal<any>(initialCtx);
  const child = signal<Service<any> | undefined>(undefined);
  const isFinal = (() => !!machine.states[current()]?.final) as {
    (): boolean;
    peek(): boolean;
  };
  isFinal.peek = () => !!machine.states[current.peek()]?.final;

  let disposed = 0;
  let epoch = 0;
  let cleanups: (() => void)[] = [];
  let activeChild: Service<any> | undefined;

  const clear = () => {
    if (activeChild) {
      activeChild = undefined;
      child(undefined);
    }
    if (cleanups.length) {
      const list = cleanups;
      cleanups = [];
      for (let i = list.length; i--; ) list[i]!();
    }
  };

  const enter = (
    name: string,
    ctx: unknown,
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
        if (!Object.is(prev, ctx)) context(ctx);
        current(name);
        debugHooks.onEnter?.(machine, name, ctx, prev, ev);
      }

      const def = machine.states[name];
      if (!def) break;

      const imm = def.immediates.length ? match(def.immediates, ctx, ev) : undefined;
      if (imm) {
        if (++steps > max) throw new Error(`Infinite immediate loop at "${name}"`);
        prev = ctx;
        ctx = run(imm.m, ctx, ev);
        name = imm.to;
        continue;
      }

      for (const w of def.watchers) {
        const stop = effect(() => {
          const val = w.selector(context.peek());
          if (val && !disposed && epoch === myEpoch) {
            if (w.event !== null) send({ type: w.event, value: val });
            else if (w.transition) {
              const wEv = { type: '__WATCH__', value: val };
              batch(() =>
                untrack(() => {
                  if (disposed || epoch !== myEpoch) return;
                  const c = context.peek();
                  const hit = match([w.transition!], c, wEv);
                  if (hit) enter(hit.to, run(hit.m, c, wEv), c, wEv, 0, 1);
                }),
              );
            }
          }
        });
        if (disposed || epoch !== myEpoch) {
          stop();
          break;
        }
        cleanups.push(stop);
      }
      if (disposed || epoch !== myEpoch) break;

      if (def.invokeKind) {
        let res: unknown;
        if (def.invokeKind === 2) {
          res = def.invokeSource;
        } else {
          let ac: AbortController | null = null;
          const meta: InvokeMeta = {
            get signal() {
              if (!ac) {
                ac = new AbortController();
                cleanups.push(() => ac!.abort());
              }
              return ac.signal;
            },
            onCleanup: (cb) => cleanups.push(cb),
          };
          try {
            res = (def.invokeSource as (c: unknown, e: unknown, m: InvokeMeta) => unknown)(
              ctx,
              ev,
              meta,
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
              onChange?.(changed);
              if (!initing && activeChild === cSvc && cSvc.isFinal.peek()) {
                const data = cSvc.context.peek();
                activeChild = undefined;
                child(undefined);
                cSvc.dispose();
                send({ type: 'done', data });
              }
            },
            ctx as Record<string, any>,
            ev,
          );
          if (disposed || epoch !== myEpoch) {
            cSvc.dispose();
            break;
          }
          if (cSvc.isFinal.peek()) {
            const data = cSvc.context.peek();
            cSvc.dispose();
            const dEv = { type: 'done', data };
            const dT = def.transitions['done'] && match(def.transitions['done'], ctx, dEv);
            if (dT) {
              if (++steps > max) throw new Error(`Infinite invoke loop at "${name}"`);
              prev = ctx;
              ctx = run(dT.m, ctx, dEv);
              name = dT.to;
              ev = dEv;
              continue;
            }
            break;
          }
          initing = 0;
          activeChild = cSvc;
          cleanups.push(() => cSvc.dispose());
          child(cSvc);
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

    if (notify && !disposed) onChange?.(service);
  };

  function send(raw: SendEvent<string>, payload?: Record<string, any>): void {
    if (disposed) return;
    const isStr = typeof raw === 'string';
    const name = isStr ? raw : raw.type;
    const ev = isStr && payload !== undefined ? { type: raw, ...payload } : raw;
    const active = current.peek();
    const list = machine.states[active]?.transitions[name];
    if (!list) {
      debugHooks.onUnhandledEvent?.(name, active);
      return;
    }
    batch(() =>
      untrack(() => {
        if (disposed) return;
        const ctx = context.peek();
        const t = match(list, ctx, ev);
        if (t) enter(t.to, run(t.m, ctx, ev), ctx, ev, 0, 1);
      }),
    );
  }

  const service: Service<M> = {
    machine,
    current: current as Service<M>['current'],
    context: context as Service<M>['context'],
    child: child as Service<M>['child'],
    isFinal,
    get isDisposed() {
      return !!disposed;
    },
    matches: (s) => current() === s,
    send: send as Service<M>['send'],
    subscribe: (fn) =>
      effect(() => {
        const snap: ServiceSnapshot<M> = {
          current: current() as ServiceSnapshot<M>['current'],
          context: context(),
          isFinal: isFinal(),
          child: child(),
        };
        untrack(() => fn(snap));
      }),
    dispose() {
      if (!disposed) {
        disposed = 1;
        ++epoch;
        clear();
      }
    },
  };

  batch(() => untrack(() => enter(machine.initial, initialCtx, initialCtx, initEv, 1, 0)));
  return service;
}
