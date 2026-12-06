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
  output,
  transduce,
  NO_OUTPUT,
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
  OutputFactory,
  TransduceFunction,
  TransducerResult,
  Guard,
  Reducer,
  Action,
  Output,
  Transducer,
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
  OutputOf,
  ChildMachineOf,
  DirectSendFunction,
  CommandApi,
  CommandHandlers,
  OnChangeCallback,
  OnOutputCallback,
  InterpretOptions,
  Service,
  DebugHooks,
} from './types.js';

/**
 * Minimal zero-signal service returned by `@signal-fsm/core/minimal`'s {@link interpret}.
 * Exposes `.current()`, `.context()`, `.outputs()`, `.child()`, `.isFinal()`, and `send(type, payload?)`.
 */
export type CoreService<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> = Omit<
  Service<M>,
  'subscribe'
>;

/**
 * Interpret a compiled machine without any signal graph or reactive subscriptions.
 * Delegates synchronous transition and immediate resolution to the pure kernel in `pure.ts`.
 * @param machine - Compiled {@link MachineDef} created by `createMachine`.
 * @param options - Optional `{ onChange, onOutput, commands, initialContext, event, runActions }` configuration.
 * @returns A lightweight {@link CoreService} instance.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): CoreService<M> {
  const onChange = options?.onChange;
  const onOutput = options?.onOutput;
  const commands = options?.commands;
  const initData = options?.initialContext;
  const initEv = options?.event;
  const runActions = options?.runActions ?? true;

  let cur: string = machine.initial;
  let ctx: any = resolveInitialContext(machine, initData, initEv);
  let lastOutputs: readonly OutputOf<M>[] = NO_OUTPUT;

  let disposed = 0;
  let epoch = 0;
  let activeChild: CoreService<any> | undefined;

  /** Read the current state name. */
  const current = (() => cur) as CoreService<M>['current'];
  current.peek = () => cur as ReturnType<CoreService<M>['current']>;

  /** Read the current context value. */
  const context = (() => ctx) as CoreService<M>['context'];
  context.peek = () => ctx;

  /** Read the outputs emitted by the most recent transition step. */
  const outputs = (() => lastOutputs) as CoreService<M>['outputs'];
  outputs.peek = () => lastOutputs;

  /** Read the currently active child machine service, if any. */
  const child = (() => activeChild) as CoreService<M>['child'];
  child.peek = () => activeChild as ReturnType<CoreService<M>['child']>;

  /** Check whether the current state is a final state. */
  const isFinal = (() => !!machine.states[cur]?.final) as CoreService<M>['isFinal'];
  isFinal.peek = () => !!machine.states[cur]?.final;

  /** Dispose any running child service before leaving the current state. */
  const clear = () => {
    if (activeChild) {
      const c = activeChild;
      activeChild = undefined;
      c.dispose();
    }
  };

  const makeMinimalCommandApi = (expectedEpoch: number): CommandApi<M> => ({
    send: send as CommandApi<M>['send'],
    getContext: () => ctx,
    signal: {
      get aborted() {
        return !!disposed || epoch !== expectedEpoch;
      },
    } as AbortSignal,
  });

  /**
   * Enter `startName` via the pure kernel and resolve immediate transitions and invocations.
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
    let nextCtx = startCtx;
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
        nextCtx,
        prev,
        ev,
        firstPass,
        runActions,
        outAcc,
        (hopName, hopCtx, _hopPrev, _ev, hopSteps) => {
          myEpoch = ++epoch;
          if (!firstPass || hopSteps > 0) {
            ctx = hopCtx;
            cur = hopName;
          }
        },
        steps,
      );

      name = settled.name;
      nextCtx = settled.ctx;
      prev = settled.prev;
      outAcc = settled.out;
      steps = settled.steps;
      firstPass = false;
      lastOutputs = (outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];

      const def = machine.states[name];
      if (!def) break;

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
            runActions,
          });
          if (disposed || epoch !== myEpoch) {
            cSvc.dispose();
            break;
          }
          outAcc = appendOutputs(outAcc, cSvc.outputs());
          if (cSvc.isFinal()) {
            const data = cSvc.context();
            cSvc.dispose();
            const dEv = { type: 'done', data };
            const dT =
              def.transitions['done'] &&
              matchTransitions(def.transitions['done'], nextCtx, dEv, machine, name, 'done');
            if (dT) {
              if (++steps > max) throw new Error(`Infinite invoke loop at "${name}"`);
              prev = nextCtx;
              if (dT.m.length > 0) {
                const modRes = runStepModifiers(
                  dT.m,
                  nextCtx,
                  dEv,
                  outAcc,
                  runActions,
                  machine,
                  name,
                  'done',
                );
                nextCtx = modRes.ctx;
                outAcc = modRes.out;
              }
              name = dT.to;
              ev = dEv;
              continue;
            }
            lastOutputs = (outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];
            break;
          }
          initing = 0;
          activeChild = cSvc;
          lastOutputs = (outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];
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

    if (!disposed && epoch === myEpoch) {
      debugHooks.tracer?.({
        type: 'OUTPUTS',
        machine,
        machineState: { current: cur, context: ctx },
        payload: ev,
        outputs: lastOutputs,
      });
    }
    if (notify && !disposed) onChange?.(service as unknown as Service<M>);
    return { out: lastOutputs, epoch: myEpoch };
  };

  /**
   * Dispatch an event name and optional raw payload to the current state.
   */
  function send(type: string, payload?: unknown): readonly OutputOf<M>[] | null {
    if (disposed) return null;
    const activeName = cur;
    const hasList = machine.states[activeName]?.transitions[type] !== undefined;
    if (hasList) {
      const match = resolveEventTransition(
        machine,
        activeName,
        ctx,
        type,
        payload,
        runActions,
      );
      if (match.status === 2) {
        const stepRes = enter(match.to, match.ctx, ctx, payload, 0, 1, match.out);
        if (!disposed && stepRes.out.length > 0) {
          const ep = stepRes.epoch;
          runOutputEffects(stepRes.out, service, onOutput, commands, () =>
            makeMinimalCommandApi(ep),
          );
        }
        return stepRes.out;
      }
    } else {
      debugHooks.tracer?.({
        type: 'INPUT',
        machine,
        machineState: { current: activeName, context: ctx },
        event: type,
        payload,
      });
    }

    if (activeChild) {
      return activeChild.send(type, payload);
    }
    if (!hasList) {
      debugHooks.tracer?.({
        type: 'WARN',
        machine,
        machineState: { current: activeName, context: ctx },
        event: type,
        payload,
        message: `No transitions for event "${type}" from state "${activeName}".`,
      });
      debugHooks.onUnhandledEvent?.(type, activeName);
    }
    return null;
  }

  const service: CoreService<M> = {
    machine,
    current,
    context,
    outputs,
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

  debugHooks.tracer?.({
    type: 'INIT',
    machine,
    machineState: { current: machine.initial, context: ctx },
    payload: initEv,
  });

  const initStep = enter(machine.initial, ctx, ctx, initEv, 1, 0, null);
  if (!disposed && initStep.out.length > 0) {
    const ep = initStep.epoch;
    runOutputEffects(initStep.out, service, onOutput, commands, () => makeMinimalCommandApi(ep));
  }
  return service;
}
