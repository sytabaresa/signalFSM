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
  ReadonlySignal,
  Service,
  ServiceSnapshot,
  SignalAdapter,
  StateDef,
  DirectSendFunction,
} from './types.js';

/**
 * Wrap a framework-specific signal/computed handle into a standard {@link ReadonlySignal}.
 * @param handle - Object exposing `get()` and `peek()` methods.
 * @returns A callable {@link ReadonlySignal} function with `.peek()`.
 */
function toReadonlySignal<T>(handle: { get(): T; peek(): T }): ReadonlySignal<T> {
  const fn = (() => handle.get()) as ReadonlySignal<T>;
  fn.peek = () => handle.peek();
  return fn;
}

/**
 * State machine service backed by an external {@link SignalAdapter}, using direct `send(type, payload?)`.
 */
export type AdapterService<
  M extends MachineDef<any, any, any> = MachineDef<any, any, any>,
> = Omit<Service<M>, 'send'> & {
  readonly send: DirectSendFunction<
    M extends MachineDef<any, any, any> ? Parameters<Service<M>['send']>[0] & string : string
  >;
};

/**
 * Create a framework-native `interpret(machine, options)` function powered by an external {@link SignalAdapter}.
 * Used by `@signal-fsm/solid`, `@signal-fsm/preact`, and `@signal-fsm/vue`.
 * @param adapter - Reactive engine bindings (`signal`, `computed`, `effect`, `batch`, `untrack`).
 * @returns An `interpretAdapter` function producing {@link AdapterService} instances.
 */
export function createInterpreter(adapter: SignalAdapter) {
  /**
   * Interpret a compiled {@link MachineDef} using the bound {@link SignalAdapter}.
   * @param machine - Compiled machine definition.
   * @param options - Optional `{ onChange, initialContext, event }` configuration.
   * @returns A framework-reactive {@link AdapterService}.
   */
  return function interpretAdapter<M extends MachineDef<any, any, any>>(
    machine: M,
    options?: InterpretOptions<M>,
  ): AdapterService<M> {
    const onChange = options?.onChange;
    const initialContext = options?.initialContext;
    const initialEvent = options?.event;

    const currentHandle = adapter.signal<string>(machine.initial);
    const initialCtx = adapter.untrack(() =>
      machine.contextInit
        ? (machine.contextInit as ContextFactory<any>)(initialContext, initialEvent)
        : (initialContext ?? {}),
    );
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
    let activeChild: AdapterService<any> | undefined;

    /** Abort pending invocations, dispose child machines, and run registered cleanups in reverse order. */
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

    /**
     * Enter `target` state, resolve immediate transitions, register reactive watchers, and run invocations.
     * @param target - Target state name.
     * @param nextCtx - Context entering the state.
     * @param prevCtx - Previous context before the transition.
     * @param ev - Event payload that triggered entry.
     * @param isInit - `true` during initial startup, `false` on subsequent transitions.
     * @param notify - `true` to invoke `onChange` after settling.
     */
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
          const imm = matchTransitions(def.immediates, ctx, eventArg);
          if (imm !== undefined) {
            if (++steps > maxSteps) {
              throw new Error(
                `Infinite immediate transition loop detected at state "${name}" (exceeded ${maxSteps} steps).`,
              );
            }
            prev = ctx;
            ctx = imm.m.length > 0 ? runModifiers(imm.m, ctx, eventArg) : ctx;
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
                send(w.event, { type: w.event, value: val });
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
            const childSvc = interpretAdapter(res, {
              onChange: (changed) => {
                if (disposed || epoch !== myEpoch) return;
                onChange?.(changed);
                if (!initing && activeChild === childSvc && childSvc.isFinal.peek()) {
                  const data = childSvc.context.peek();
                  activeChild = undefined;
                  childHandle.set(undefined);
                  childSvc.dispose();
                  send('done', { type: 'done', data });
                }
              },
              initialContext: ctx as Record<string, any>,
              event: eventArg,
            });

            if (disposed || epoch !== myEpoch) {
              childSvc.dispose();
              break;
            }

            if (childSvc.isFinal.peek()) {
              const data = childSvc.context.peek();
              childSvc.dispose();
              const doneEv = { type: 'done', data };
              const doneList = def.transitions['done'];
              const doneT = doneList && matchTransitions(doneList, ctx, doneEv);
              if (doneT !== undefined) {
                if (++steps > maxSteps) {
                  throw new Error(`Infinite immediate/invoke loop detected at state "${name}".`);
                }
                prev = ctx;
                ctx = doneT.m.length > 0 ? runModifiers(doneT.m, ctx, doneEv) : ctx;
                name = doneT.to;
                eventArg = doneEv;
                continue;
              }
              break;
            }

            initing = false;
            activeChild = childSvc;
            childHandle.set(childSvc as unknown as Service<any>);
            break;
          } else {
            Promise.resolve(res)
              .then((data) => {
                if (!disposed && epoch === myEpoch) send('done', { type: 'done', data });
              })
              .catch((error) => {
                if (!disposed && epoch === myEpoch) send('error', { type: 'error', error });
              });
          }
        }

        break;
      }

      if (notify && !disposed) onChange?.(service as unknown as Service<M>);
    }

    /**
     * Dispatch an event name and optional raw payload inside `adapter.batch` + `adapter.untrack`.
     * @param type - Event name.
     * @param payload - Optional raw event payload.
     */
    function send(type: string, payload?: unknown): void {
      if (disposed) return;

      const active = currentHandle.peek();
      const def = machine.states[active];
      if (def === undefined) return;

      const list = def.transitions[type];
      let handled = false;
      if (list !== undefined) {
        adapter.batch(() => {
          adapter.untrack(() => {
            if (disposed) return;
            const ctx = contextHandle.peek();
            const t = matchTransitions(list, ctx, payload);
            if (t !== undefined) {
              handled = true;
              const next = t.m.length > 0 ? runModifiers(t.m, ctx, payload) : ctx;
              enter(t.to, next, ctx, payload, false, true);
            }
          });
        });
      }

      if (!handled && !disposed) {
        const activeChild = childHandle.peek();
        if (activeChild !== undefined) {
          (activeChild.send as DirectSendFunction)(type, payload);
        } else if (list === undefined) {
          debugHooks.onUnhandledEvent?.(type, active);
        }
      }
    }

    const service: AdapterService<M> = {
      machine,
      current: currentSignal as AdapterService<M>['current'],
      context: contextSignal as AdapterService<M>['context'],
      child: childSignal as AdapterService<M>['child'],
      isFinal: isFinalSignal,
      get isDisposed() {
        return disposed;
      },
      matches(name) {
        return currentSignal() === name;
      },
      send: send as AdapterService<M>['send'],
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
  };
}

