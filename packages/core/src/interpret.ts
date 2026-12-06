import {
  _stepEnter,
  _stepExit,
  effect,
  signal,
  untrack,
} from './signals.js';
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
 * Supports reactive `current()`, `context()`, `child()`, `isFinal()`, `subscribe()`, watchers, and invocations.
 * @param machine - Compiled machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A reactive {@link SignalService}.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): SignalService<M> {
  const onChange = options?.onChange;
  const initData = options?.initialContext;
  const initEv = options?.event;

  const current = signal<string>(machine.initial);
  const initialCtx = untrack(() =>
    machine.contextInit
      ? (machine.contextInit as ContextFactory<any>)(initData, initEv)
      : (initData ?? {}),
  );
  const context = signal<any>(initialCtx);
  const outputs = signal<readonly any[]>(NO_OUTPUT);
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

  /**
   * Enter `name`, update reactive signals, resolve immediate transitions, start watchers, and run invocations.
   * @param name - Target state name.
   * @param ctx - Context entering the state.
   * @param prev - Previous context before the transition.
   * @param ev - Event payload that caused entry.
   * @param isInit - `1` during initial startup, `0` on subsequent transitions.
   * @param notify - `1` to invoke `onChange` after settling, `0` to suppress.
   */
  const enter = (
    name: string,
    ctx: unknown,
    prev: unknown,
    ev: unknown,
    isInit: number,
    notify: number,
    outAcc?: unknown[],
  ) => {
    if (disposed) return;
    if (!isInit) clear();

    let steps = 0;
    const max = debugHooks.maxImmediateSteps ?? 100;

    if (isInit && debugHooks.tracer) {
      debugHooks.tracer({ type: 'INIT', state: name, context: ctx, event: ev });
    }

    while (true) {
      const myEpoch = ++epoch;

      if (!isInit || steps) {
        if (!Object.is(prev, ctx)) context(ctx);
        current(name);
        debugHooks.onEnter?.(machine, name, ctx, prev, ev);
        debugHooks.tracer?.({
          type: 'ENTER',
          to: name,
          context: ctx,
          prevContext: prev,
          event: ev,
        });
      }

      const def = machine.states[name];
      if (!def) break;

      const imm = def.immediates.length
        ? matchTransitions(def.immediates, ctx, ev, name)
        : undefined;
      if (imm) {
        if (++steps > max) throw new Error(`Infinite immediate loop at "${name}"`);
        debugHooks.tracer?.({ type: 'IMMEDIATE', from: name, to: imm.to, context: ctx });
        prev = ctx;
        ctx = imm.m.length ? runModifiers(imm.m, ctx, ev, outAcc, name, null) : ctx;
        name = imm.to;
        continue;
      }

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
          });
          if (disposed || epoch !== myEpoch) {
            cSvc.dispose();
            break;
          }
          if (cSvc.isFinal.peek()) {
            const data = cSvc.context.peek();
            cSvc.dispose();
            const dEv = { type: 'done', data };
            const dT =
              def.transitions['done'] &&
              matchTransitions(def.transitions['done'], ctx, dEv, name);
            if (dT) {
              if (++steps > max) throw new Error(`Infinite invoke loop at "${name}"`);
              prev = ctx;
              ctx = dT.m.length ? runModifiers(dT.m, ctx, dEv, outAcc, name, 'done') : ctx;
              name = dT.to;
              ev = dEv;
              continue;
            }
            break;
          }
          initing = 0;
          activeChild = cSvc;
          (cleanups ??= []).push(() => cSvc.dispose());
          child(cSvc as unknown as Service<any>);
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

    const settledOutputs = outAcc && outAcc.length > 0 ? outAcc : NO_OUTPUT;
    if (!isInit || settledOutputs.length > 0) {
      outputs(settledOutputs);
    }
    debugHooks.tracer?.({
      type: 'OUTPUTS',
      state: name,
      context: ctx,
      outputs: settledOutputs,
    });

    if (notify && !disposed) onChange?.(service as unknown as Service<M>);
  };

  /**
   * Dispatch an event name and optional raw payload inside a batched, untracked interpreter step.
   * @param type - Event name.
   * @param payload - Optional raw event payload.
   * @returns Emitted outputs array (or `NO_OUTPUT`), or `null` if no transition fired.
   */
  function send(type: string, payload?: unknown): readonly OutputOf<M>[] | null {
    if (disposed) return null;
    const activeName = current.peek();
    const list = machine.states[activeName]?.transitions[type];
    debugHooks.tracer?.({
      type: 'INPUT',
      state: activeName,
      event: type,
      payload,
      context: context.peek(),
    });
    if (list) {
      const prevSub = _stepEnter();
      try {
        if (disposed) return null;
        const ctx = context.peek();
        const t = matchTransitions(list, ctx, payload, activeName);
        if (t) {
          const outAcc: OutputOf<M>[] = [];
          const nextCtx = t.m.length
            ? runModifiers(t.m, ctx, payload, outAcc, activeName, type)
            : ctx;
          enter(t.to, nextCtx, ctx, payload, 0, 1, outAcc);
          return outAcc.length > 0 ? outAcc : NO_OUTPUT;
        }
      } finally {
        _stepExit(prevSub);
      }
      debugHooks.onAllGuardsFailed?.(type, activeName, payload);
    }
    const activeChild = child.peek();
    if (activeChild) {
      return activeChild.send(type, payload);
    } else if (!list) {
      debugHooks.onUnhandledEvent?.(type, activeName);
    }
    return null;
  }

  const service: SignalService<M> = {
    machine,
    current: current as SignalService<M>['current'],
    context: context as SignalService<M>['context'],
    outputs: outputs as SignalService<M>['outputs'],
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
          outputs: outputs(),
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

  const prevSub = _stepEnter();
  try {
    const initOut: unknown[] = [];
    enter(machine.initial, initialCtx, initialCtx, initEv, 1, 0, initOut);
  } finally {
    _stepExit(prevSub);
  }
  return service;
}

