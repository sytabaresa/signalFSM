import {
  _stepEnter,
  _stepExit,
  effect,
  signal,
  untrack,
} from './signals.js';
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
  Service,
  ServiceSnapshot,
} from './types.js';

/**
 * Reactive state machine service backed by built-in micro-signals.
 */
export type SignalService<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> =
  Service<M>;

/**
 * Interpret a compiled {@link MachineDef} using the built-in micro-signal engine.
 * Supports reactive `current()`, `context()`, `outputs()`, `child()`, `isFinal()`, `subscribe()`,
 * watchers, invocations, and declarative transducer command handlers.
 * @param machine - Compiled machine definition.
 * @param options - Optional `{ onChange, onOutput, commands, initialContext, event, runActions }` configuration.
 * @returns A reactive {@link SignalService}.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): SignalService<M> {
  const onChange = options?.onChange;
  const onOutput = options?.onOutput;
  const commands = options?.commands;
  const initData = options?.initialContext;
  const initEv = options?.event;
  const runActions = options?.runActions ?? true;

  const current = signal<string>(machine.initial);
  const initialCtx = untrack(() => resolveInitialContext(machine, initData, initEv));
  const context = signal<any>(initialCtx);
  const outputs = signal<readonly OutputOf<M>[]>(NO_OUTPUT);
  const child = signal<Service<any> | undefined>(undefined);
  /** Derived reactive check indicating whether the active state is final. */
  const isFinal = (() => !!machine.states[current()]?.final) as {
    (): boolean;
    peek(): boolean;
  };
  isFinal.peek = () => !!machine.states[current.peek()]?.final;

  let disposed = 0;
  let epoch = 0;
  let cleanups: (() => void)[] | null = null;
  let activeChild: SignalService<any> | undefined;

  /** Run all state-scoped cleanups (watchers, abort controllers, child disposal) in reverse order. */
  const clear = () => {
    if (activeChild) {
      activeChild = undefined;
      child(undefined);
    }
    if (cleanups) {
      const list = cleanups;
      cleanups = null;
      for (let i = list.length; i--; ) list[i]!();
    }
  };

  const makeCommandApi = (expectedEpoch: number): CommandApi<M> => {
    let cmdAc: AbortController | null = null;
    return {
      send: send as CommandApi<M>['send'],
      getContext: () => context.peek(),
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
   * Enter `startName` via the pure transition kernel, update reactive signals, start watchers, and run invocations.
   */
  const enter = (
    startName: string,
    startCtx: unknown,
    startPrev: unknown,
    startEv: unknown,
    isInit: number,
    notify: number,
    initialOut: unknown[] | null,
  ): { out: readonly OutputOf<M>[]; epoch: number } => {
    if (disposed) return { out: NO_OUTPUT, epoch };
    if (!isInit) clear();

    let name = startName;
    let ctx = startCtx;
    let prev = startPrev;
    let ev = startEv;
    let outAcc = initialOut;
    let firstPass = isInit === 1;
    let steps = 0;
    const max = debugHooks.maxImmediateSteps ?? 100;
    let myEpoch = epoch;

    while (true) {
      const settled = resolveImmediateChain(
        machine,
        name,
        ctx,
        prev,
        ev,
        firstPass,
        runActions,
        outAcc,
        (hopName, hopCtx, hopPrev, _ev, hopSteps) => {
          myEpoch = ++epoch;
          if (!firstPass || hopSteps > 0) {
            if (!Object.is(hopPrev, hopCtx)) context(hopCtx);
            current(hopName);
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

      const settledOut = (outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];
      outputs(settledOut);

      const def = machine.states[name];
      if (!def) break;

      for (let i = 0; i < def.watchers.length; i++) {
        const w = def.watchers[i]!;
        const stop = effect(() => {
          const val = w.selector(context.peek());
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
                (cleanups ??= []).push(() => ac!.abort());
              }
              return ac.signal;
            },
            onCleanup: (cb) => {
              (cleanups ??= []).push(cb);
            },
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
          const cSvc = interpret(res, {
            onChange: (changed) => {
              if (disposed || epoch !== myEpoch) return;
              onChange?.(changed);
              if (!initing && activeChild === cSvc && cSvc.isFinal.peek()) {
                const data = cSvc.context.peek();
                activeChild = undefined;
                child(undefined);
                cSvc.dispose();
                send('done', { type: 'done', data });
              }
            },
            initialContext: ctx as Record<string, any>,
            event: ev,
            runActions,
          });
          if (disposed || epoch !== myEpoch) {
            cSvc.dispose();
            break;
          }
          outAcc = appendOutputs(outAcc, cSvc.outputs.peek());
          if (cSvc.isFinal.peek()) {
            const data = cSvc.context.peek();
            cSvc.dispose();
            const dEv = { type: 'done', data };
            const dT =
              def.transitions['done'] &&
              matchTransitions(def.transitions['done'], ctx, dEv, machine, name, 'done');
            if (dT) {
              if (++steps > max) throw new Error(`Infinite invoke loop at "${name}"`);
              prev = ctx;
              if (dT.m.length > 0) {
                const modRes = runStepModifiers(
                  dT.m,
                  ctx,
                  dEv,
                  outAcc,
                  runActions,
                  machine,
                  name,
                  'done',
                );
                ctx = modRes.ctx;
                outAcc = modRes.out;
              }
              name = dT.to;
              ev = dEv;
              continue;
            }
            outputs((outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[]);
            break;
          }
          initing = 0;
          activeChild = cSvc;
          (cleanups ??= []).push(() => cSvc.dispose());
          child(cSvc as unknown as Service<any>);
          outputs((outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[]);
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

    const finalOut = outputs.peek();
    if (!disposed && epoch === myEpoch) {
      debugHooks.tracer?.({
        type: 'OUTPUTS',
        machine,
        machineState: { current: current.peek(), context: context.peek() },
        payload: ev,
        outputs: finalOut,
      });
    }
    if (notify && !disposed) onChange?.(service as unknown as Service<M>);
    return { out: finalOut, epoch: myEpoch };
  };

  /**
   * Dispatch an event name and optional raw payload inside a batched, untracked interpreter step.
   * Returns emitted outputs (`readonly OutputOf<M>[]`) if a transition fired, or `null` otherwise.
   */
  function send(type: string, payload?: unknown): readonly OutputOf<M>[] | null {
    if (disposed) return null;
    const activeName = current.peek();
    const hasList = machine.states[activeName]?.transitions[type] !== undefined;

    if (hasList) {
      let stepResult: { out: readonly OutputOf<M>[]; epoch: number } | null = null;
      const prevSub = _stepEnter();
      try {
        if (disposed) return null;
        const ctx = context.peek();
        const match = resolveEventTransition(
          machine,
          activeName,
          ctx,
          type,
          payload,
          runActions,
        );
        if (match.status === 2) {
          stepResult = enter(match.to, match.ctx, ctx, payload, 0, 1, match.out);
        }
      } finally {
        _stepExit(prevSub);
      }
      if (stepResult !== null) {
        if (!disposed && stepResult.out.length > 0) {
          const ep = stepResult.epoch;
          runOutputEffects(stepResult.out, service, onOutput, commands, () => makeCommandApi(ep));
        }
        return stepResult.out;
      }
    } else {
      debugHooks.tracer?.({
        type: 'INPUT',
        machine,
        machineState: { current: activeName, context: context.peek() },
        event: type,
        payload,
      });
    }

    const childSvc = child.peek();
    if (childSvc) {
      return childSvc.send(type, payload);
    }
    if (!hasList) {
      debugHooks.tracer?.({
        type: 'WARN',
        machine,
        machineState: { current: activeName, context: context.peek() },
        event: type,
        payload,
        message: `No transitions for event "${type}" from state "${activeName}".`,
      });
      debugHooks.onUnhandledEvent?.(type, activeName);
    }
    return null;
  }

  const service: SignalService<M> = {
    machine,
    current: current as SignalService<M>['current'],
    context: context as SignalService<M>['context'],
    outputs,
    child: child as SignalService<M>['child'],
    isFinal,
    get isDisposed() {
      return !!disposed;
    },
    matches: (s) => current() === s,
    send: send as SignalService<M>['send'],
    subscribe: (fn) =>
      effect(() => {
        const snap: ServiceSnapshot<M> = {
          current: current() as ServiceSnapshot<M>['current'],
          context: context(),
          isFinal: isFinal(),
          child: child(),
          outputs: outputs(),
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

  debugHooks.tracer?.({
    type: 'INIT',
    machine,
    machineState: { current: machine.initial, context: initialCtx },
    payload: initEv,
  });

  let initStep: { out: readonly OutputOf<M>[]; epoch: number } | undefined;
  const prevSub = _stepEnter();
  try {
    initStep = enter(machine.initial, initialCtx, initialCtx, initEv, 1, 0, null);
  } finally {
    _stepExit(prevSub);
  }
  if (initStep && !disposed && initStep.out.length > 0) {
    const ep = initStep.epoch;
    runOutputEffects(initStep.out, service, onOutput, commands, () => makeCommandApi(ep));
  }
  return service;
}
