import {
  SIGNAL_SYMBOL,
  batch,
  computed,
  createSignalNode,
  effect,
  peekSignalNode,
  readSignalNode,
  untrack,
  writeSignalNode,
} from './signals.js';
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
} from './types.js';

const DEFAULT_MAX_IMMEDIATE_STEPS = 100;

export const coreAdapter: SignalAdapter = {
  signal<T>(initial: T) {
    const node = createSignalNode(initial);
    return {
      get: () => readSignalNode(node),
      peek: () => peekSignalNode(node),
      set: (next: T) => {
        writeSignalNode(node, next);
      },
    };
  },
  computed<T>(fn: () => T) {
    const c = computed(fn);
    return {
      get: () => c(),
      peek: () => c.peek(),
    };
  },
  effect,
  batch,
  untrack,
};

function toReadonlySignal<T>(handle: { get(): T; peek(): T }): ReadonlySignal<T> {
  const fn = (() => handle.get()) as ReadonlySignal<T>;
  Object.defineProperties(fn, {
    value: {
      get: () => handle.get(),
      enumerable: true,
    },
    peek: {
      value: () => handle.peek(),
      enumerable: true,
    },
    [SIGNAL_SYMBOL]: {
      value: true,
    },
  });
  return fn;
}

function initContext<M extends MachineDef<any, any, any>>(
  machine: M,
  initialContext: unknown,
  event: unknown,
): any {
  const init = machine.contextInit;
  if (typeof init === 'function') {
    return (init as ContextFactory<any>)(initialContext, event);
  }
  if (init !== undefined && init !== null && typeof init === 'object') {
    if (
      initialContext !== undefined &&
      initialContext !== null &&
      typeof initialContext === 'object'
    ) {
      return { ...(init as Record<string, unknown>), ...(initialContext as Record<string, unknown>) };
    }
    return { ...(init as Record<string, unknown>) };
  }
  return initialContext !== undefined ? initialContext : {};
}

function findPassingTransition(
  candidates: CompiledTransition[],
  context: unknown,
  event: unknown,
): CompiledTransition | undefined {
  for (let i = 0; i < candidates.length; i++) {
    const t = candidates[i]!;
    if (t.guardCheck === null || t.guardCheck(context, event)) {
      return t;
    }
  }
  return undefined;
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
      if (allKnown) {
        return optionsOrInitialContext as InterpretOptions<M>;
      }
    }
  }
  return { initialContext: optionsOrInitialContext as Partial<M['_context']> };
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
    maybeInitialContext?: Partial<M['_context']> | Record<string, any>,
    maybeEvent?: unknown,
  ): Service<M> {
    let onChange: OnChangeCallback<M> | undefined;
    let initialContext: unknown;
    let initialEvent: unknown;

    if (typeof optionsOrOnChange === 'function') {
      onChange = optionsOrOnChange;
      initialContext = maybeInitialContext;
      initialEvent = maybeEvent;
    } else if (optionsOrOnChange !== undefined && optionsOrOnChange !== null) {
      onChange = optionsOrOnChange.onChange;
      initialContext = optionsOrOnChange.initialContext;
      initialEvent = optionsOrOnChange.event;
    }

    const currentHandle = adapter.signal<string>(machine.initial);
    const initialCtx = adapter.untrack(() => initContext(machine, initialContext, initialEvent));
    const contextHandle = adapter.signal<any>(initialCtx);
    const childHandle = adapter.signal<Service<any> | undefined>(undefined);
    const isFinalHandle = adapter.computed<boolean>(() => {
      const s = machine.states[currentHandle.get()];
      return s !== undefined ? s.final : false;
    });

    const currentSignal = toReadonlySignal(currentHandle);
    const contextSignal = toReadonlySignal(contextHandle);
    const childSignal = toReadonlySignal(childHandle);
    const isFinalSignal = toReadonlySignal(isFinalHandle);

    let disposed = false;
    let entryEpoch = 0;
    let abortController: AbortController | null = null;
    let entryCleanups: (() => void)[] | null = null;
    let activeChild: Service<any> | undefined;

    function cleanupEntry(): void {
      if (abortController !== null) {
        abortController.abort();
        abortController = null;
      }
      if (activeChild !== undefined) {
        const childToDispose = activeChild;
        activeChild = undefined;
        childHandle.set(undefined);
        childToDispose.dispose();
      }
      if (entryCleanups !== null) {
        const list = entryCleanups;
        entryCleanups = null;
        for (let i = list.length - 1; i >= 0; i--) {
          list[i]!();
        }
      }
    }

    function executeTransition(
      t: CompiledTransition,
      eventArg: unknown,
      notifyOnChange: boolean,
    ): void {
      const prevCtx = contextHandle.peek();
      const nextCtx = t.stepRunner !== null ? t.stepRunner(prevCtx, eventArg) : prevCtx;
      enterState(t.to, nextCtx, prevCtx, eventArg, false, notifyOnChange);
    }

    function enterState(
      target: string,
      nextCtx: unknown,
      prevCtx: unknown,
      eventArg: unknown,
      isInitial: boolean,
      notifyOnChange: boolean,
    ): void {
      if (disposed) return;

      let stateName = target;
      let ctx = nextCtx;
      let previousCtx = prevCtx;
      let ev = eventArg;
      let steps = 0;

      // Clean up any previous state's effects/invocations before transitioning
      if (!isInitial) {
        cleanupEntry();
      }
      const maxSteps = debugHooks.maxImmediateSteps ?? DEFAULT_MAX_IMMEDIATE_STEPS;

      while (true) {
        const myEpoch = ++entryEpoch;

        if (!isInitial || steps > 0) {
          if (!Object.is(previousCtx, ctx)) {
            contextHandle.set(ctx);
          }
          currentHandle.set(stateName);
          if (debugHooks.onEnter !== undefined) {
            debugHooks.onEnter(machine, stateName, ctx, previousCtx, ev);
          }
        }

        const stateDef: StateDef<any, any> | undefined = machine.states[stateName];
        if (stateDef === undefined) break;

        // 1. Evaluate synchronous immediate transitions before settling
        if (stateDef.immediates.length > 0) {
          const imm = findPassingTransition(stateDef.immediates, ctx, ev);
          if (imm !== undefined) {
            if (++steps > maxSteps) {
              throw new Error(
                `Infinite immediate transition loop detected at state "${stateName}" (exceeded ${maxSteps} steps).`,
              );
            }
            previousCtx = ctx;
            ctx = imm.stepRunner !== null ? imm.stepRunner(ctx, ev) : ctx;
            stateName = imm.to;
            continue;
          }
        }

        // 2. Settled state: run watchers & invoke if present
        if (stateDef.watchers.length > 0) {
          const watchers = stateDef.watchers;
          for (let i = 0; i < watchers.length; i++) {
            const w = watchers[i]!;
            const stop = adapter.effect(() => {
              const val = w.selector(contextHandle.peek());
              if (val && !disposed && entryEpoch === myEpoch) {
                if (w.event !== null) {
                  send({ type: w.event, value: val });
                } else if (w.transition !== null) {
                  const t = w.transition;
                  const watchEv = { type: '__WATCH__', value: val };
                  adapter.batch(() =>
                    adapter.untrack(() => {
                      if (disposed || entryEpoch !== myEpoch) return;
                      const currentCtx = contextHandle.peek();
                      if (t.guardCheck === null || t.guardCheck(currentCtx, watchEv)) {
                        executeTransition(t, watchEv, true);
                      }
                    }),
                  );
                }
              }
            });
            if (disposed || entryEpoch !== myEpoch) {
              stop();
              break;
            }
            if (entryCleanups === null) entryCleanups = [];
            entryCleanups.push(stop);
          }
          if (disposed || entryEpoch !== myEpoch) {
            break;
          }
        }

        if (stateDef.invokeKind !== 'none') {
          let invokedResult: unknown;
          if (stateDef.invokeKind === 'machine') {
            invokedResult = stateDef.invokeSource;
          } else {
            const fn = stateDef.invokeSource as (
              context: unknown,
              event: unknown,
              meta: InvokeMeta,
            ) => unknown;
            const meta: InvokeMeta = {
              get signal(): AbortSignal {
                if (abortController === null) {
                  abortController = new AbortController();
                }
                return abortController.signal;
              },
              onCleanup(cb: () => void) {
                if (entryCleanups === null) entryCleanups = [];
                entryCleanups.push(cb);
              },
            };
            try {
              invokedResult = fn(ctx, ev, meta);
            } catch (error) {
              invokedResult = Promise.reject(error);
            }
          }

          if (isMachine(invokedResult)) {
            const childMachine = invokedResult;
            let childInitializing = true;
            const childService = interpretImpl(
              childMachine,
              (changedService) => {
                if (disposed || entryEpoch !== myEpoch) return;
                onChange?.(changedService);
                if (
                  !childInitializing &&
                  activeChild === childService &&
                  childService.isFinal.peek()
                ) {
                  const doneData = childService.context.peek();
                  activeChild = undefined;
                  childHandle.set(undefined);
                  childService.dispose();
                  send({ type: 'done', data: doneData });
                }
              },
              ctx as Record<string, any>,
              ev,
            );

            if (disposed || entryEpoch !== myEpoch) {
              childService.dispose();
              break;
            }

            if (childService.isFinal.peek()) {
              const doneData = childService.context.peek();
              childService.dispose();
              const doneEvent = { type: 'done', data: doneData };
              const doneTransitions = stateDef.transitions['done'];
              if (doneTransitions !== undefined) {
                const doneT = findPassingTransition(doneTransitions, ctx, doneEvent);
                if (doneT !== undefined) {
                  if (++steps > maxSteps) {
                    throw new Error(
                      `Infinite immediate/invoke loop detected at state "${stateName}".`,
                    );
                  }
                  previousCtx = ctx;
                  ctx = doneT.stepRunner !== null ? doneT.stepRunner(ctx, doneEvent) : ctx;
                  stateName = doneT.to;
                  ev = doneEvent;
                  continue;
                }
              }
              break;
            }

            childInitializing = false;
            activeChild = childService;
            childHandle.set(childService);
            break;
          } else {
            Promise.resolve(invokedResult)
              .then((data) => {
                if (!disposed && entryEpoch === myEpoch) {
                  send({ type: 'done', data });
                }
              })
              .catch((error) => {
                if (!disposed && entryEpoch === myEpoch) {
                  send({ type: 'error', error });
                }
              });
          }
        }

        break;
      }

      if (notifyOnChange && !disposed) {
        onChange?.(service);
      }
    }

    function send(
      rawEvent: SendEvent<string>,
      payload?: Record<string, any>,
    ): void {
      if (disposed) return;

      let eventName: string;
      let eventArg: unknown;

      if (typeof rawEvent === 'string') {
        eventName = rawEvent;
        eventArg = payload !== undefined ? { type: rawEvent, ...payload } : rawEvent;
      } else {
        eventName = rawEvent.type;
        eventArg = rawEvent;
      }

      const activeStateName = currentHandle.peek();
      const stateDef = machine.states[activeStateName];
      if (stateDef === undefined) return;

      const candidates = stateDef.transitions[eventName];
      if (candidates === undefined) {
        if (debugHooks.onUnhandledEvent !== undefined) {
          debugHooks.onUnhandledEvent(eventName, activeStateName);
        }
        return;
      }

      adapter.batch(() => {
        adapter.untrack(() => {
          if (disposed) return;
          const ctx = contextHandle.peek();
          const valid = findPassingTransition(candidates, ctx, eventArg);
          if (valid !== undefined) {
            executeTransition(valid, eventArg, true);
          }
        });
      });
    }

    const service: Service<M> = {
      machine,
      current: currentSignal,
      context: contextSignal,
      child: childSignal as Service<M>['child'],
      isFinal: isFinalSignal,
      get isDisposed() {
        return disposed;
      },
      matches(stateName) {
        return currentSignal() === stateName;
      },
      send: send as Service<M>['send'],
      subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void {
        return adapter.effect(() => {
          const snapshot: ServiceSnapshot<M> = {
            current: currentSignal(),
            context: contextSignal(),
            isFinal: isFinalSignal(),
            child: childSignal(),
          };
          adapter.untrack(() => listener(snapshot));
        });
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        ++entryEpoch;
        cleanupEntry();
      },
    };

    // Enter initial state synchronously inside a batch
    adapter.batch(() => {
      adapter.untrack(() => {
        enterState(machine.initial, initialCtx, initialCtx, initialEvent, true, false);
      });
    });

    return service;
  }

  return interpretImpl;
}

export const interpret: InterpreterFn = createInterpreter(coreAdapter);
