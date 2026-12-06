import {
  NO_OUTPUT,
  appendOutputs,
  debugHooks,
  isMachine,
  matchTransitions,
  runStepModifiers,
} from './machine.js';
import {
  resolveEventTransition,
  resolveImmediateChain,
  resolveInitialContext,
  runOutputEffects,
} from './pure.js';
import type {
  CommandApi,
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
 * Used by `@signal-fsm/solid`, `@signal-fsm/preact`, and `@signal-fsm/vue`.
 * @param adapter - Reactive engine bindings (`signal`, `computed`, `effect`, `batch`, `untrack`).
 * @returns An `interpretAdapter` function producing {@link AdapterService} instances.
 */
export function createInterpreter(adapter: SignalAdapter) {
  /**
   * Interpret a compiled {@link MachineDef} using the bound {@link SignalAdapter}.
   * @param machine - Compiled machine definition.
   * @param options - Optional `{ onChange, onOutput, commands, initialContext, event, runActions }` configuration.
   * @returns A framework-reactive {@link AdapterService}.
   */
  return function interpretAdapter<M extends MachineDef<any, any, any>>(
    machine: M,
    options?: InterpretOptions<M>,
  ): AdapterService<M> {
    const onChange = options?.onChange;
    const onOutput = options?.onOutput;
    const commands = options?.commands;
    const initialContext = options?.initialContext;
    const initialEvent = options?.event;
    const runActions = options?.runActions ?? true;

    const currentHandle = adapter.signal<string>(machine.initial);
    const initialCtx = adapter.untrack(() =>
      resolveInitialContext(machine, initialContext, initialEvent),
    );
    const contextHandle = adapter.signal<any>(initialCtx);
    const outputsHandle = adapter.signal<readonly OutputOf<M>[]>(NO_OUTPUT);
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

    const makeCommandApi = (expectedEpoch: number): CommandApi<M> => {
      let cmdAc: AbortController | null = null;
      return {
        send: send as CommandApi<M>['send'],
        getContext: () => contextHandle.peek(),
        get signal() {
          if (!cmdAc) {
            cmdAc = new AbortController();
            if (disposed || epoch !== expectedEpoch) {
              cmdAc.abort();
            } else {
              (cleanups ??= []).push(() => cmdAc!.abort());
            }
          }
          return cmdAc.signal;
        },
      };
    };

    /**
     * Enter `target` state via the pure transition kernel, register reactive watchers, and run invocations.
     */
    function enter(
      target: string,
      nextCtx: unknown,
      prevCtx: unknown,
      ev: unknown,
      isInit: boolean,
      notify: boolean,
      initialOut: unknown[] | null,
    ): { out: readonly OutputOf<M>[]; epoch: number } {
      if (disposed) return { out: NO_OUTPUT, epoch };

      let name = target;
      let ctx = nextCtx;
      let prev = prevCtx;
      let eventArg = ev;
      let outAcc = initialOut;
      let firstPass = isInit;
      let steps = 0;
      let myEpoch = epoch;

      if (!isInit) cleanupEntry();
      const maxSteps = debugHooks.maxImmediateSteps ?? 100;

      while (true) {
        const settled = resolveImmediateChain(
          machine,
          name,
          ctx,
          prev,
          eventArg,
          firstPass,
          runActions,
          outAcc,
          (hopName, hopCtx, hopPrev, _ev, hopSteps) => {
            myEpoch = ++epoch;
            if (!firstPass || hopSteps > 0) {
              if (!Object.is(hopPrev, hopCtx)) contextHandle.set(hopCtx);
              currentHandle.set(hopName);
            }
          },
          steps,
        );

        name = settled.name;
        ctx = settled.ctx;
        prev = settled.prev;
        outAcc = settled.out;
        steps = settled.steps;
        firstPass = false;

        outputsHandle.set((outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[]);

        const def: StateDef<any, any, any> | undefined = machine.states[name];
        if (def === undefined) break;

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
              runActions,
            });

            if (disposed || epoch !== myEpoch) {
              childSvc.dispose();
              break;
            }

            outAcc = appendOutputs(outAcc, childSvc.outputs.peek());

            if (childSvc.isFinal.peek()) {
              const data = childSvc.context.peek();
              childSvc.dispose();
              const doneEv = { type: 'done', data };
              const doneList = def.transitions['done'];
              const doneT =
                doneList && matchTransitions(doneList, ctx, doneEv, machine, name, 'done');
              if (doneT !== undefined) {
                if (++steps > maxSteps) {
                  throw new Error(`Infinite immediate/invoke loop detected at state "${name}".`);
                }
                prev = ctx;
                if (doneT.m.length > 0) {
                  const modRes = runStepModifiers(
                    doneT.m,
                    ctx,
                    doneEv,
                    outAcc,
                    runActions,
                    machine,
                    name,
                    'done',
                  );
                  ctx = modRes.ctx;
                  outAcc = modRes.out;
                }
                name = doneT.to;
                eventArg = doneEv;
                continue;
              }
              outputsHandle.set((outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[]);
              break;
            }

            initing = false;
            activeChild = childSvc;
            childHandle.set(childSvc as unknown as Service<any>);
            outputsHandle.set((outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[]);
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

      const finalOut = outputsHandle.peek();
      if (!disposed && epoch === myEpoch) {
        debugHooks.tracer?.({
          type: 'OUTPUTS',
          machine,
          machineState: { current: currentHandle.peek(), context: contextHandle.peek() },
          payload: eventArg,
          outputs: finalOut,
        });
      }
      if (notify && !disposed) onChange?.(service as unknown as Service<M>);
      return { out: finalOut, epoch: myEpoch };
    }

    /**
     * Dispatch an event name and optional raw payload inside `adapter.batch` + `adapter.untrack`.
     */
    function send(type: string, payload?: unknown): readonly OutputOf<M>[] | null {
      if (disposed) return null;

      const active = currentHandle.peek();
      const def = machine.states[active];
      if (def === undefined) return null;

      const hasList = def.transitions[type] !== undefined;
      let stepResult: { out: readonly OutputOf<M>[]; epoch: number } | null = null;
      if (hasList) {
        adapter.batch(() => {
          adapter.untrack(() => {
            if (disposed) return;
            const ctx = contextHandle.peek();
            const match = resolveEventTransition(
              machine,
              active,
              ctx,
              type,
              payload,
              runActions,
            );
            if (match.status === 2) {
              stepResult = enter(match.to, match.ctx, ctx, payload, false, true, match.out);
            }
          });
        });
      } else {
        debugHooks.tracer?.({
          type: 'INPUT',
          machine,
          machineState: { current: active, context: contextHandle.peek() },
          event: type,
          payload,
        });
      }

      if (stepResult !== null) {
        const committed = stepResult as { out: readonly OutputOf<M>[]; epoch: number };
        if (!disposed && committed.out.length > 0) {
          const ep = committed.epoch;
          runOutputEffects(committed.out, service, onOutput, commands, () =>
            makeCommandApi(ep),
          );
        }
        return committed.out;
      }

      if (!disposed) {
        const childSvc = childHandle.peek();
        if (childSvc !== undefined) {
          return childSvc.send(type, payload);
        } else if (!hasList) {
          debugHooks.tracer?.({
            type: 'WARN',
            machine,
            machineState: { current: active, context: contextHandle.peek() },
            event: type,
            payload,
            message: `No transitions for event "${type}" from state "${active}".`,
          });
          debugHooks.onUnhandledEvent?.(type, active);
        }
      }
      return null;
    }

    const service: AdapterService<M> = {
      machine,
      current: currentSignal as AdapterService<M>['current'],
      context: contextSignal as AdapterService<M>['context'],
      outputs: outputsSignal,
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
            outputs: outputsSignal(),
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

    debugHooks.tracer?.({
      type: 'INIT',
      machine,
      machineState: { current: machine.initial, context: initialCtx },
      payload: initialEvent,
    });

    let initStep: { out: readonly OutputOf<M>[]; epoch: number } | undefined;
    adapter.batch(() => {
      adapter.untrack(() => {
        initStep = enter(machine.initial, initialCtx, initialCtx, initialEvent, true, false, null);
      });
    });

    if (initStep && !disposed && initStep.out.length > 0) {
      const ep = initStep.epoch;
      runOutputEffects(initStep.out, service, onOutput, commands, () => makeCommandApi(ep));
    }

    return service;
  };
}
