import {
  NO_OUTPUT,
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
  OutputOf,
  ReadonlySignal,
  Service,
  ServiceSnapshot,
  SignalAdapter,
  StateDef,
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
 * State machine service backed by an external {@link SignalAdapter}.
 */
export type AdapterService<
  M extends MachineDef<any, any, any> = MachineDef<any, any, any>,
> = Service<M>;

/**
 * Create a framework-native `interpret(machine, options)` function powered by an external {@link SignalAdapter}.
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
    const outputsHandle = adapter.signal<readonly any[]>(NO_OUTPUT);
    const childHandle = adapter.signal<Service<any> | undefined>(undefined);
    const isFinalHandle = adapter.computed<boolean>(
      () => !!machine.states[currentHandle.get()]?.final,
    );

    const currentSignal = toReadonlySignal(currentHandle);
    const contextSignal = toReadonlySignal(contextHandle);
    const outputsSignal = toReadonlySignal(outputsHandle);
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
      outAcc?: unknown[],
    ): void {
      if (disposed) return;

      let name = target;
      let ctx = nextCtx;
      let prev = prevCtx;
      let eventArg = ev;
      let steps = 0;

      if (!isInit) cleanupEntry();
      const maxSteps = debugHooks.maxImmediateSteps ?? 100;

      if (isInit && debugHooks.tracer) {
        debugHooks.tracer({ type: 'INIT', state: name, context: ctx, event: eventArg });
      }

      while (true) {
        const myEpoch = ++epoch;

        if (!isInit || steps > 0) {
          if (!Object.is(prev, ctx)) contextHandle.set(ctx);
          currentHandle.set(name);
          debugHooks.onEnter?.(machine, name, ctx, prev, eventArg);
          debugHooks.tracer?.({
            type: 'ENTER',
            to: name,
            context: ctx,
            prevContext: prev,
            event: eventArg,
          });
        }

        const def: StateDef<any, any> | undefined = machine.states[name];
        if (def === undefined) break;

        if (def.immediates.length > 0) {
          const imm = matchTransitions(def.immediates, ctx, eventArg, name);
          if (imm !== undefined) {
            if (++steps > maxSteps) {
              throw new Error(
                `Infinite immediate transition loop detected at state "${name}" (exceeded ${maxSteps} steps).`,
              );
            }
            debugHooks.tracer?.({ type: 'IMMEDIATE', from: name, to: imm.to, context: ctx });
            prev = ctx;
            ctx = imm.m.length > 0 ? runModifiers(imm.m, ctx, eventArg, outAcc, name, null) : ctx;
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
                dispatchTransition([w], val, name, null, myEpoch);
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
              const doneT = doneList && matchTransitions(doneList, ctx, doneEv, name);
              if (doneT !== undefined) {
                if (++steps > maxSteps) {
                  throw new Error(`Infinite immediate/invoke loop detected at state "${name}".`);
                }
                prev = ctx;
                ctx = doneT.m.length > 0 ? runModifiers(doneT.m, ctx, doneEv, outAcc, name, 'done') : ctx;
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

      const settledOutputs = outAcc && outAcc.length > 0 ? outAcc : NO_OUTPUT;
      if (!isInit || settledOutputs.length > 0) {
        outputsHandle.set(settledOutputs);
      }
      debugHooks.tracer?.({
        type: 'OUTPUTS',
        state: name,
        context: ctx,
        outputs: settledOutputs,
      });

      if (notify && !disposed) onChange?.(service as unknown as Service<M>);
    }

    function dispatchTransition(
      list: ReadonlyArray<{
        readonly from: string | null;
        readonly to: string;
        readonly m: any[];
      }>,
      payload: unknown,
      stateName: string,
      eventName: string | null,
      expectedEpoch?: number,
    ): readonly OutputOf<M>[] | null {
      let result: readonly OutputOf<M>[] | null = null;
      adapter.batch(() => {
        adapter.untrack(() => {
          if (disposed || (expectedEpoch !== undefined && epoch !== expectedEpoch)) return;
          const ctx = contextHandle.peek();
          const t = matchTransitions(list, ctx, payload, stateName);
          if (t !== undefined) {
            const outAcc: OutputOf<M>[] = [];
            const next =
              t.m.length > 0 ? runModifiers(t.m, ctx, payload, outAcc, stateName, eventName) : ctx;
            enter(t.to, next, ctx, payload, false, true, outAcc);
            result = outAcc.length > 0 ? outAcc : NO_OUTPUT;
          }
        });
      });
      return result;
    }

    /**
     * Dispatch an event name and optional raw payload inside `adapter.batch` + `adapter.untrack`.
     * @param type - Event name.
     * @param payload - Optional raw event payload.
     * @returns Emitted outputs array (or `NO_OUTPUT`), or `null` if no transition fired.
     */
    function send(type: string, payload?: unknown): readonly OutputOf<M>[] | null {
      if (disposed) return null;

      const active = currentHandle.peek();
      const def = machine.states[active];
      if (def === undefined) return null;

      debugHooks.tracer?.({
        type: 'INPUT',
        state: active,
        event: type,
        payload,
        context: contextHandle.peek(),
      });

      const list = def.transitions[type];
      const result = list !== undefined ? dispatchTransition(list, payload, active, type) : null;

      if (result === null && !disposed) {
        if (list !== undefined) {
          debugHooks.onAllGuardsFailed?.(type, active, payload);
        }
        const activeChild = childHandle.peek();
        if (activeChild !== undefined) {
          return activeChild.send(type, payload);
        } else if (list === undefined) {
          debugHooks.onUnhandledEvent?.(type, active);
        }
      }
      return result;
    }

    const service: AdapterService<M> = {
      machine,
      current: currentSignal as AdapterService<M>['current'],
      context: contextSignal as AdapterService<M>['context'],
      outputs: outputsSignal as AdapterService<M>['outputs'],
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
            outputs: outputsSignal(),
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
        const initOut: unknown[] = [];
        enter(machine.initial, initialCtx, initialCtx, initialEvent, true, false, initOut);
      });
    });

    return service;
  };
}

