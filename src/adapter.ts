import { debugHooks, isMachine } from './machine.js';
import type {
  CompiledTransition,
  ContextFactory,
  InterpretOptions,
  InvokeMeta,
  MachineDef,
  OnChangeCallback,
  ReadonlySignal,
  SendEvent,
  Service,
  ServiceSnapshot,
  SignalAdapter,
  StateDef,
  TransitionModifier,
} from './types.js';

function toReadonlySignal<T>(handle: { get(): T; peek(): T }): ReadonlySignal<T> {
  const fn = (() => handle.get()) as ReadonlySignal<T>;
  fn.peek = () => handle.peek();
  return fn;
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

function guardsPass(m: TransitionModifier[], ctx: unknown, ev: unknown): boolean {
  for (let i = 0; i < m.length; i++) {
    const mod = m[i]!;
    if (mod.k === 0 && !mod.f(ctx, ev)) return false;
  }
  return true;
}

function runSteps(m: TransitionModifier[], ctx: unknown, ev: unknown): unknown {
  let acc = ctx;
  for (let i = 0; i < m.length; i++) {
    const mod = m[i]!;
    if (mod.k === 1) acc = mod.f(acc, ev);
    else if (mod.k === 2) mod.f(acc, ev);
  }
  return acc;
}

function findTransition(
  list: CompiledTransition[],
  ctx: unknown,
  ev: unknown,
): CompiledTransition | undefined {
  for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    if (t.m.length === 0 || guardsPass(t.m, ctx, ev)) return t;
  }
  return undefined;
}

function initCtx(machine: MachineDef<any, any, any>, initial: unknown, ev: unknown): any {
  const init = machine.contextInit;
  if (typeof init === 'function') return (init as ContextFactory<any>)(initial, ev);
  if (init !== undefined && init !== null && typeof init === 'object') {
    return initial !== undefined && initial !== null && typeof initial === 'object'
      ? { ...(init as object), ...(initial as object) }
      : { ...(init as object) };
  }
  return initial !== undefined ? initial : {};
}

export interface InterpreterFn {
  <M extends MachineDef<any, any, any>>(
    machine: M,
    options?: InterpretOptions<M>,
  ): Service<M>;
  <M extends MachineDef<any, any, any>>(
    machine: M,
    onChange?: OnChangeCallback<M>,
    initialContext?: Partial<M['_context']> | Record<string, any>,
    event?: unknown,
  ): Service<M>;
}

export function createInterpreter(adapter: SignalAdapter): InterpreterFn {
  function interpretImpl<M extends MachineDef<any, any, any>>(
    machine: M,
    optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
    maybeInitial?: Partial<M['_context']> | Record<string, any>,
    maybeEvent?: unknown,
  ): Service<M> {
    let onChange: OnChangeCallback<M> | undefined;
    let initialContext: unknown;
    let initialEvent: unknown;

    if (typeof optionsOrOnChange === 'function') {
      onChange = optionsOrOnChange;
      initialContext = maybeInitial;
      initialEvent = maybeEvent;
    } else if (optionsOrOnChange !== undefined) {
      onChange = optionsOrOnChange.onChange;
      initialContext = optionsOrOnChange.initialContext;
      initialEvent = optionsOrOnChange.event;
    }

    const currentHandle = adapter.signal<string>(machine.initial);
    const initialCtx = adapter.untrack(() => initCtx(machine, initialContext, initialEvent));
    const contextHandle = adapter.signal<any>(initialCtx);
    const childHandle = adapter.signal<Service<any> | undefined>(undefined);
    const isFinalHandle = adapter.computed<boolean>(
      () => !!machine.states[currentHandle.get()]?.final,
    );

    const currentSignal = toReadonlySignal(currentHandle);
    const contextSignal = toReadonlySignal(contextHandle);
    const childSignal = toReadonlySignal(childHandle);
    const isFinalSignal = toReadonlySignal(isFinalHandle);

    let disposed = false;
    let epoch = 0;
    let ac: AbortController | null = null;
    let cleanups: (() => void)[] | null = null;
    let activeChild: Service<any> | undefined;

    function cleanupEntry(): void {
      if (ac !== null) {
        ac.abort();
        ac = null;
      }
      if (activeChild !== undefined) {
        const c = activeChild;
        activeChild = undefined;
        childHandle.set(undefined);
        c.dispose();
      }
      if (cleanups !== null) {
        const list = cleanups;
        cleanups = null;
        for (let i = list.length - 1; i >= 0; i--) list[i]!();
      }
    }

    function enter(
      target: string,
      nextCtx: unknown,
      prevCtx: unknown,
      ev: unknown,
      isInit: boolean,
      notify: boolean,
    ): void {
      if (disposed) return;

      let name = target;
      let ctx = nextCtx;
      let prev = prevCtx;
      let eventArg = ev;
      let steps = 0;

      if (!isInit) cleanupEntry();
      const maxSteps = debugHooks.maxImmediateSteps ?? 100;

      while (true) {
        const myEpoch = ++epoch;

        if (!isInit || steps > 0) {
          if (!Object.is(prev, ctx)) contextHandle.set(ctx);
          currentHandle.set(name);
          debugHooks.onEnter?.(machine, name, ctx, prev, eventArg);
        }

        const def: StateDef<any, any> | undefined = machine.states[name];
        if (def === undefined) break;

        if (def.immediates.length > 0) {
          const imm = findTransition(def.immediates, ctx, eventArg);
          if (imm !== undefined) {
            if (++steps > maxSteps) {
              throw new Error(
                `Infinite immediate transition loop detected at state "${name}" (exceeded ${maxSteps} steps).`,
              );
            }
            prev = ctx;
            ctx = imm.m.length > 0 ? runSteps(imm.m, ctx, eventArg) : ctx;
            name = imm.to;
            continue;
          }
        }

        if (def.watchers.length > 0) {
          for (let i = 0; i < def.watchers.length; i++) {
            const w = def.watchers[i]!;
            const stop = adapter.effect(() => {
              const val = w.selector(contextHandle.peek());
              if (val && !disposed && epoch === myEpoch) {
                if (w.event !== null) {
                  send({ type: w.event, value: val });
                } else if (w.transition !== null) {
                  const t = w.transition;
                  const watchEv = { type: '__WATCH__', value: val };
                  adapter.batch(() =>
                    adapter.untrack(() => {
                      if (disposed || epoch !== myEpoch) return;
                      const curCtx = contextHandle.peek();
                      if (t.m.length === 0 || guardsPass(t.m, curCtx, watchEv)) {
                        const next = t.m.length > 0 ? runSteps(t.m, curCtx, watchEv) : curCtx;
                        enter(t.to, next, curCtx, watchEv, false, true);
                      }
                    }),
                  );
                }
              }
            });
            if (disposed || epoch !== myEpoch) {
              stop();
              break;
            }
            (cleanups ??= []).push(stop);
          }
          if (disposed || epoch !== myEpoch) break;
        }

        if (def.invokeKind !== 0) {
          let res: unknown;
          if (def.invokeKind === 2) {
            res = def.invokeSource;
          } else {
            const meta: InvokeMeta = {
              get signal() {
                return (ac ??= new AbortController()).signal;
              },
              onCleanup(cb) {
                (cleanups ??= []).push(cb);
              },
            };
            try {
              res = (def.invokeSource as (c: unknown, e: unknown, m: InvokeMeta) => unknown)(
                ctx,
                eventArg,
                meta,
              );
            } catch (err) {
              res = Promise.reject(err);
            }
          }

          if (isMachine(res)) {
            let initing = true;
            const childSvc = interpretImpl(
              res,
              (changed) => {
                if (disposed || epoch !== myEpoch) return;
                onChange?.(changed);
                if (!initing && activeChild === childSvc && childSvc.isFinal.peek()) {
                  const data = childSvc.context.peek();
                  activeChild = undefined;
                  childHandle.set(undefined);
                  childSvc.dispose();
                  send({ type: 'done', data });
                }
              },
              ctx as Record<string, any>,
              eventArg,
            );

            if (disposed || epoch !== myEpoch) {
              childSvc.dispose();
              break;
            }

            if (childSvc.isFinal.peek()) {
              const data = childSvc.context.peek();
              childSvc.dispose();
              const doneEv = { type: 'done', data };
              const doneList = def.transitions['done'];
              const doneT = doneList && findTransition(doneList, ctx, doneEv);
              if (doneT !== undefined) {
                if (++steps > maxSteps) {
                  throw new Error(`Infinite immediate/invoke loop detected at state "${name}".`);
                }
                prev = ctx;
                ctx = doneT.m.length > 0 ? runSteps(doneT.m, ctx, doneEv) : ctx;
                name = doneT.to;
                eventArg = doneEv;
                continue;
              }
              break;
            }

            initing = false;
            activeChild = childSvc;
            childHandle.set(childSvc);
            break;
          } else {
            Promise.resolve(res)
              .then((data) => {
                if (!disposed && epoch === myEpoch) send({ type: 'done', data });
              })
              .catch((error) => {
                if (!disposed && epoch === myEpoch) send({ type: 'error', error });
              });
          }
        }

        break;
      }

      if (notify && !disposed) onChange?.(service);
    }

    function send(rawEvent: SendEvent<string>, payload?: Record<string, any>): void {
      if (disposed) return;

      const eventName = typeof rawEvent === 'string' ? rawEvent : rawEvent.type;
      const eventArg =
        typeof rawEvent === 'string' && payload !== undefined
          ? { type: rawEvent, ...payload }
          : rawEvent;

      const active = currentHandle.peek();
      const def = machine.states[active];
      if (def === undefined) return;

      const list = def.transitions[eventName];
      if (list === undefined) {
        debugHooks.onUnhandledEvent?.(eventName, active);
        return;
      }

      adapter.batch(() => {
        adapter.untrack(() => {
          if (disposed) return;
          const ctx = contextHandle.peek();
          const t = findTransition(list, ctx, eventArg);
          if (t !== undefined) {
            const next = t.m.length > 0 ? runSteps(t.m, ctx, eventArg) : ctx;
            enter(t.to, next, ctx, eventArg, false, true);
          }
        });
      });
    }

    const service: Service<M> = {
      machine,
      current: currentSignal as Service<M>['current'],
      context: contextSignal as Service<M>['context'],
      child: childSignal as Service<M>['child'],
      isFinal: isFinalSignal,
      get isDisposed() {
        return disposed;
      },
      matches(name) {
        return currentSignal() === name;
      },
      send: send as Service<M>['send'],
      subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void {
        return adapter.effect(() => {
          const snap: ServiceSnapshot<M> = {
            current: currentSignal(),
            context: contextSignal(),
            isFinal: isFinalSignal(),
            child: childSignal(),
          };
          adapter.untrack(() => listener(snap));
        });
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        ++epoch;
        cleanupEntry();
      },
    };

    adapter.batch(() => {
      adapter.untrack(() => {
        enter(machine.initial, initialCtx, initialCtx, initialEvent, true, false);
      });
    });

    return service;
  }

  return interpretImpl;
}
