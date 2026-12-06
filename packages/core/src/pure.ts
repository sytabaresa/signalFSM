import {
  NO_OUTPUT,
  appendOutputs,
  debugHooks,
  isMachine,
  matchTransitions,
  runStepModifiers,
} from './machine.js';
import type {
  ContextFactory,
  ContextOf,
  EventsOf,
  MachineDef,
  MachineSnapshot,
  OutputOf,
  PureMachine,
  PureOptions,
  PureStepResult,
  StateOf,
} from './types.js';

/** Result of resolving synchronous state entry and `immediate` transition chains. */
export interface KernelEnterResult {
  readonly name: string;
  readonly ctx: unknown;
  readonly prev: unknown;
  readonly ev: unknown;
  readonly out: unknown[] | null;
  readonly steps: number;
}

/** Result of matching and running modifiers for a single event transition. */
export interface KernelTransitionMatch {
  /** `0` = no transition for event, `1` = guards blocked all candidates, `2` = matched. */
  readonly status: 0 | 1 | 2;
  readonly to: string;
  readonly ctx: unknown;
  readonly out: unknown[] | null;
}

/**
 * Purely compute the initial extended context of `machine`.
 * @param machine - Compiled machine definition.
 * @param initData - Optional initial context seed/override.
 * @param initEv - Optional initial event passed to `contextInit`.
 * @returns Initial context value.
 */
export function resolveInitialContext<M extends MachineDef<any, any, any>>(
  machine: M,
  initData?: unknown,
  initEv?: unknown,
): ContextOf<M> {
  if (!machine.contextInit) {
    return (initData ?? {}) as ContextOf<M>;
  }
  if (!debugHooks.wrapErrors && !debugHooks.tracer) {
    return (machine.contextInit as ContextFactory<any>)(initData, initEv);
  }
  try {
    return (machine.contextInit as ContextFactory<any>)(initData, initEv);
  } catch (err) {
    const fnName = (machine.contextInit as { name?: string }).name || '<contextInit>';
    const wrapped = debugHooks.createError
      ? debugHooks.createError({
          code: 'CONTEXT_INIT_THREW',
          when: `Executing contextInit function ${fnName}`,
          message: `Exception thrown in contextInit "${fnName}": ${err instanceof Error ? err.message : String(err)}`,
          state: machine.initial,
          payload: initEv,
          context: initData,
          fnName,
          cause: err,
        })
      : (err as Error);
    debugHooks.tracer?.({
      type: 'ERROR',
      machine,
      error: wrapped,
      message: wrapped.message,
    });
    throw wrapped;
  }
}

/**
 * Purely evaluate an event against `curName` and execute its modifiers if a transition matches.
 * @param machine - Compiled machine definition.
 * @param curName - Current active state name.
 * @param curCtx - Current context value.
 * @param type - Event name.
 * @param payload - Event payload.
 * @param runActions - Whether to execute imperative `action` (`k: 2`) callbacks.
 * @returns A {@link KernelTransitionMatch} describing whether a transition matched.
 */
export function resolveEventTransition(
  machine: MachineDef<any, any, any>,
  curName: string,
  curCtx: unknown,
  type: string,
  payload: unknown,
  runActions: boolean,
): KernelTransitionMatch {
  const tracer = debugHooks.tracer;
  tracer?.({
    type: 'INPUT',
    machine,
    machineState: { current: curName, context: curCtx },
    event: type,
    payload,
  });

  const list = machine.states[curName]?.transitions[type];
  if (!list) {
    return { status: 0, to: curName, ctx: curCtx, out: null };
  }

  const t = matchTransitions(list, curCtx, payload, machine, curName, type);
  if (!t) {
    tracer?.({
      type: 'WARN',
      machine,
      machineState: { current: curName, context: curCtx },
      event: type,
      payload,
      message: `No guards were fulfilled for event "${type}" in state "${curName}".`,
    });
    return { status: 1, to: curName, ctx: curCtx, out: null };
  }

  if (t.m.length === 0) {
    return { status: 2, to: t.to, ctx: curCtx, out: null };
  }

  const res = runStepModifiers(t.m, curCtx, payload, null, runActions, machine, curName, type);
  return { status: 2, to: t.to, ctx: res.ctx, out: res.out };
}

/**
 * Purely resolve synchronous `immediate` transition chains starting at `startName`.
 * Shared across `pure`, `interpret`, `minimal`, and `adapter`.
 * @param machine - Compiled machine definition.
 * @param startName - Target state being entered.
 * @param startCtx - Context entering `startName`.
 * @param startPrev - Previous context prior to entry.
 * @param startEv - Event payload triggering entry.
 * @param isInit - `true` during initial machine startup, `false` on transitions.
 * @param runActions - Whether to execute imperative `action` (`k: 2`) modifiers.
 * @param outAcc - Existing output accumulator from the triggering transition.
 * @param onHop - Optional hook invoked before inspecting each state (updates signals/epoch in stateful shells).
 * @param initialSteps - Starting step count (used when chaining synchronous child `done` hops).
 * @returns Settled {@link KernelEnterResult}.
 */
export function resolveImmediateChain(
  machine: MachineDef<any, any, any>,
  startName: string,
  startCtx: unknown,
  startPrev: unknown,
  startEv: unknown,
  isInit: boolean,
  runActions: boolean,
  outAcc: unknown[] | null,
  onHop?: (name: string, ctx: unknown, prev: unknown, ev: unknown, steps: number) => void,
  initialSteps = 0,
): KernelEnterResult {
  let name = startName;
  let ctx = startCtx;
  let prev = startPrev;
  const max = debugHooks.maxImmediateSteps ?? 100;
  let steps = initialSteps;
  const tracer = debugHooks.tracer;

  while (true) {
    onHop?.(name, ctx, prev, startEv, steps);

    if (!isInit || steps > 0) {
      debugHooks.onEnter?.(machine, name, ctx, prev, startEv);
      tracer?.({
        type: 'ENTER',
        machine,
        machineState: { current: name, context: ctx },
        to: name,
        payload: startEv,
      });
    }

    const def = machine.states[name];
    if (!def || def.immediates.length === 0) break;

    const imm = matchTransitions(def.immediates, ctx, startEv, machine, name, null);
    if (!imm) break;

    if (++steps > max) {
      const msg = `Infinite immediate transition loop detected at state "${name}" (exceeded ${max} steps).`;
      const loopErr = debugHooks.createError
        ? debugHooks.createError({
            code: 'INFINITE_IMMEDIATE_LOOP',
            when: `Resolving immediate transitions in state ${name}`,
            message: msg,
            state: name,
            payload: startEv,
            context: ctx,
            info: { maxImmediateSteps: max },
          })
        : new Error(msg);
      tracer?.({
        type: 'ERROR',
        machine,
        machineState: { current: name, context: ctx },
        error: loopErr,
        message: msg,
      });
      throw loopErr;
    }

    tracer?.({
      type: 'IMMEDIATE',
      machine,
      machineState: { current: name, context: ctx },
      from: name,
      to: imm.to,
      payload: startEv,
    });

    prev = ctx;
    if (imm.m.length > 0) {
      const modRes = runStepModifiers(imm.m, ctx, startEv, outAcc, runActions, machine, name, null);
      ctx = modRes.ctx;
      outAcc = modRes.out;
    }
    name = imm.to;
  }

  return { name, ctx, prev, ev: startEv, out: outAcc, steps };
}

/**
 * Settle a pure state snapshot including static child `invokeMachine` (`invokeKind === 2`) chains.
 */
function settlePureState<M extends MachineDef<any, any, any>>(
  machine: M,
  targetName: string,
  targetCtx: unknown,
  prevCtx: unknown,
  ev: unknown,
  isInit: boolean,
  runActions: boolean,
  outAcc: unknown[] | null,
): { snapshot: MachineSnapshot<M>; out: unknown[] | null } {
  let name = targetName;
  let ctx = targetCtx;
  let prev = prevCtx;
  let curEv = ev;
  let firstPass = isInit;
  let steps = 0;
  const max = debugHooks.maxImmediateSteps ?? 100;

  while (true) {
    const settled = resolveImmediateChain(
      machine,
      name,
      ctx,
      prev,
      curEv,
      firstPass,
      runActions,
      outAcc,
      undefined,
      steps,
    );
    name = settled.name;
    ctx = settled.ctx;
    prev = settled.prev;
    outAcc = settled.out;
    steps = settled.steps;
    firstPass = false;

    const def = machine.states[name];
    if (def && def.invokeKind === 2 && isMachine(def.invokeSource)) {
      const childInit = initialSnapshotInternal(
        def.invokeSource,
        ctx as Record<string, any>,
        curEv,
        runActions,
      );
      if (childInit.out !== null) {
        outAcc = appendOutputs(outAcc, childInit.out);
      }

      if (childInit.snapshot.isFinal) {
        const doneEv = { type: 'done', data: childInit.snapshot.context };
        const doneList = def.transitions['done'];
        const dT =
          doneList && matchTransitions(doneList, ctx, doneEv, machine, name, 'done');
        if (dT) {
          if (++steps > max) {
            throw new Error(`Infinite invoke loop at "${name}"`);
          }
          prev = ctx;
          if (dT.m.length > 0) {
            const modRes = runStepModifiers(
              dT.m,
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
          name = dT.to;
          curEv = doneEv;
          continue;
        }
        return {
          snapshot: {
            current: name as StateOf<M>,
            context: ctx as ContextOf<M>,
            isFinal: !!def.final,
          },
          out: outAcc,
        };
      }

      return {
        snapshot: {
          current: name as StateOf<M>,
          context: ctx as ContextOf<M>,
          isFinal: !!def.final,
          child: childInit.snapshot,
        },
        out: outAcc,
      };
    }

    return {
      snapshot: {
        current: name as StateOf<M>,
        context: ctx as ContextOf<M>,
        isFinal: !!def?.final,
      },
      out: outAcc,
    };
  }
}

function initialSnapshotInternal<M extends MachineDef<any, any, any>>(
  machine: M,
  initData: unknown,
  initEv: unknown,
  runActions: boolean,
): { snapshot: MachineSnapshot<M>; out: unknown[] | null } {
  const initialCtx = resolveInitialContext(machine, initData, initEv);
  debugHooks.tracer?.({
    type: 'INIT',
    machine,
    machineState: { current: machine.initial, context: initialCtx },
    payload: initEv,
  });
  return settlePureState(
    machine,
    machine.initial,
    initialCtx,
    initialCtx,
    initEv,
    true,
    runActions,
    null,
  );
}

/**
 * Purely compute the initial settled {@link MachineSnapshot} and startup outputs of `machine`.
 * Zero signals, zero subscriptions, and zero mutable closure state.
 * @param machine - Compiled machine definition.
 * @param options - Optional `{ initialContext, event, runActions, catchErrors }`.
 * @returns Initial {@link PureStepResult}.
 */
export function initialSnapshot<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: PureOptions<M>,
): PureStepResult<M> {
  const runActions = options?.runActions ?? false;
  try {
    const res = initialSnapshotInternal(
      machine,
      options?.initialContext,
      options?.event,
      runActions,
    );
    const outputs = (res.out ?? NO_OUTPUT) as readonly OutputOf<M>[];
    debugHooks.tracer?.({
      type: 'OUTPUTS',
      machine,
      machineState: { current: res.snapshot.current, context: res.snapshot.context },
      outputs,
    });
    return {
      state: res.snapshot,
      outputs,
      transitioned: true,
    };
  } catch (err) {
    if (options?.catchErrors && err instanceof Error) {
      return {
        state: {
          current: machine.initial,
          context: (options?.initialContext ?? {}) as ContextOf<M>,
          isFinal: !!machine.states[machine.initial]?.final,
        },
        outputs: null,
        transitioned: false,
        error: err,
      };
    }
    throw err;
  }
}

/**
 * Purely evaluate `(snapshot, event, payload)` and return `{ state, outputs, transitioned }`
 * without mutating `snapshot` or holding hidden state.
 * @param machine - Compiled machine definition.
 * @param snapshot - Previous immutable {@link MachineSnapshot}.
 * @param event - Event name to process.
 * @param payload - Optional event payload.
 * @param options - Optional `{ runActions, catchErrors }`.
 * @returns Resulting {@link PureStepResult}.
 */
export function transitionStep<M extends MachineDef<any, any, any>>(
  machine: M,
  snapshot: MachineSnapshot<M>,
  event: EventsOf<M>,
  payload?: any,
  options?: PureOptions<M>,
): PureStepResult<M> {
  const runActions = options?.runActions ?? false;
  try {
    const curName = snapshot.current;
    const curCtx = snapshot.context;
    const match = resolveEventTransition(
      machine,
      curName,
      curCtx,
      event,
      payload,
      runActions,
    );

    if (match.status === 2) {
      const settled = settlePureState(
        machine,
        match.to,
        match.ctx,
        curCtx,
        payload,
        false,
        runActions,
        match.out,
      );
      const outputs = (settled.out ?? NO_OUTPUT) as readonly OutputOf<M>[];
      debugHooks.tracer?.({
        type: 'OUTPUTS',
        machine,
        machineState: { current: settled.snapshot.current, context: settled.snapshot.context },
        event,
        payload,
        outputs,
      });
      return {
        state: settled.snapshot,
        outputs,
        transitioned: true,
      };
    }

    const def = machine.states[curName];
    if (snapshot.child && def && def.invokeKind === 2 && isMachine(def.invokeSource)) {
      const childStep = transitionStep(
        def.invokeSource,
        snapshot.child,
        event as EventsOf<typeof def.invokeSource>,
        payload,
        options,
      );
      if (childStep.error) {
        return {
          state: snapshot,
          outputs: null,
          transitioned: false,
          error: childStep.error,
        };
      }
      if (childStep.transitioned) {
        let outAcc = appendOutputs(null, childStep.outputs);
        if (childStep.state.isFinal) {
          const doneEv = { type: 'done', data: childStep.state.context };
          const doneList = def.transitions['done'];
          const dT =
            doneList && matchTransitions(doneList, curCtx, doneEv, machine, curName, 'done');
          if (dT) {
            let nextCtx: unknown = curCtx;
            if (dT.m.length > 0) {
              const modRes = runStepModifiers(
                dT.m,
                curCtx,
                doneEv,
                outAcc,
                runActions,
                machine,
                curName,
                'done',
              );
              nextCtx = modRes.ctx;
              outAcc = modRes.out;
            }
            const settledParent = settlePureState(
              machine,
              dT.to,
              nextCtx,
              curCtx,
              doneEv,
              false,
              runActions,
              outAcc,
            );
            const outputs = (settledParent.out ?? NO_OUTPUT) as readonly OutputOf<M>[];
            debugHooks.tracer?.({
              type: 'OUTPUTS',
              machine,
              machineState: {
                current: settledParent.snapshot.current,
                context: settledParent.snapshot.context,
              },
              event,
              payload,
              outputs,
            });
            return {
              state: settledParent.snapshot,
              outputs,
              transitioned: true,
            };
          }
          const outputs = (outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];
          return {
            state: {
              current: curName,
              context: curCtx,
              isFinal: snapshot.isFinal,
            },
            outputs,
            transitioned: true,
          };
        }

        const outputs = (outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];
        return {
          state: {
            current: curName,
            context: curCtx,
            isFinal: snapshot.isFinal,
            child: childStep.state,
          },
          outputs,
          transitioned: true,
        };
      }
      return {
        state: snapshot,
        outputs: null,
        transitioned: false,
      };
    }

    if (match.status === 0) {
      debugHooks.tracer?.({
        type: 'WARN',
        machine,
        machineState: { current: curName, context: curCtx },
        event,
        payload,
        message: `No transitions for event "${event}" from state "${curName}".`,
      });
      debugHooks.onUnhandledEvent?.(event, curName);
    }

    return {
      state: snapshot,
      outputs: null,
      transitioned: false,
    };
  } catch (err) {
    if (options?.catchErrors && err instanceof Error) {
      return {
        state: snapshot,
        outputs: null,
        transitioned: false,
        error: err,
      };
    }
    throw err;
  }
}

/**
 * Create a pure, stateless machine runner modeled after Kingly's `createPureStateMachine`:
 * - `compute(event, payload?, state)` evaluates `event` from `state` with zero mutable state.
 * - Passing `state === null` (or omitting `state`) initializes from `machine.initial`, runs `event`,
 *   and merges any initial + transition outputs.
 * - Also provides `.initial(initialContext?, event?)` and `.step(state, event, payload?)`.
 * @param machine - Compiled machine definition.
 * @param defaultOptions - Default pure execution options (`initialContext`, `event`, `runActions`, `catchErrors`).
 * @returns A stateless {@link PureMachine}.
 */
export function interpretPure<M extends MachineDef<any, any, any>>(
  machine: M,
  defaultOptions?: PureOptions<M>,
): PureMachine<M> {
  const compute = ((
    event: EventsOf<M>,
    payload?: any,
    state?: MachineSnapshot<M> | null,
  ): PureStepResult<M> => {
    if (state === null || state === undefined) {
      const initRes = initialSnapshot(machine, defaultOptions);
      if (initRes.error) return initRes;
      const stepRes = transitionStep(machine, initRes.state, event, payload, defaultOptions);
      if (!stepRes.transitioned) {
        return stepRes;
      }
      if (initRes.outputs && initRes.outputs.length > 0) {
        const merged = appendOutputs(
          initRes.outputs.slice(),
          stepRes.outputs,
        ) as unknown as readonly OutputOf<M>[];
        return {
          state: stepRes.state,
          outputs: merged,
          transitioned: true,
        };
      }
      return stepRes;
    }
    return transitionStep(machine, state, event, payload, defaultOptions);
  }) as PureMachine<M>;

  compute.initial = (initialContext, event) =>
    initialSnapshot(machine, {
      ...defaultOptions,
      initialContext: initialContext ?? defaultOptions?.initialContext,
      event: event !== undefined ? event : defaultOptions?.event,
    });

  compute.step = (state, event, payload) =>
    transitionStep(machine, state, event, payload, defaultOptions);

  Object.defineProperty(compute, 'machine', {
    value: machine,
    writable: false,
    enumerable: true,
  });

  return compute;
}

/** Alias for {@link interpretPure} matching Kingly's `createPureStateMachine` naming. */
export const createPureMachine = interpretPure;

/**
 * Helper used by stateful interpreters (`interpret`, `minimal`, `adapter`) to dispatch
 * emitted transducer outputs to `onOutput` and `commands` handlers.
 */
export function runOutputEffects<M extends MachineDef<any, any, any>>(
  out: readonly OutputOf<M>[],
  service: any,
  onOutput: ((output: OutputOf<M>, svc: any) => void) | undefined,
  commands: Record<string, (params: any, api: any) => void> | undefined,
  makeApi?: () => any,
): void {
  if (out.length === 0) return;
  if (!onOutput && !commands) return;

  let api: any;
  for (let i = 0; i < out.length; i++) {
    const item = out[i]!;
    onOutput?.(item, service);
    if (commands) {
      let cmdKey: string | undefined;
      let cmdParams: unknown;
      if (typeof item === 'string') {
        cmdKey = item;
      } else if (item !== null && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        if (typeof rec.command === 'string') {
          cmdKey = rec.command;
          cmdParams = 'params' in rec ? rec.params : item;
        } else if (typeof rec.type === 'string') {
          cmdKey = rec.type;
          cmdParams = 'params' in rec ? rec.params : item;
        }
      }
      const handler = cmdKey !== undefined ? commands[cmdKey] : undefined;
      if (handler) {
        api ??= makeApi ? makeApi() : undefined;
        handler(cmdParams, api);
      }
    }
  }
}

