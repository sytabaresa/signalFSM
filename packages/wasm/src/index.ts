import {
  NO_OUTPUT,
  batch,
  debugHooks,
  effect,
  isMachine,
  signal,
  untrack,
  type ContextFactory,
  type InterpretOptions,
  type InvokeMeta,
  type MachineDef,
  type OutputOf,
  type Service,
  type ServiceSnapshot,
  type TransitionModifier,
} from '@signal-fsm/core';

function appendWasmOutputs(acc: unknown[] | null, val: unknown): unknown[] | null {
  if (val === undefined) return acc;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      if (val[i] !== undefined) (acc ??= []).push(val[i]);
    }
    return acc;
  }
  (acc ??= []).push(val);
  return acc;
}

function runModifiers(
  m: TransitionModifier[],
  ctx: unknown,
  ev: unknown,
  outAcc: unknown[] | null,
): { ctx: unknown; out: unknown[] | null } {
  for (let i = 0; i < m.length; i++) {
    const mod = m[i]!;
    if (mod.k === 1) ctx = mod.f(ctx, ev);
    else if (mod.k === 2) mod.f(ctx, ev);
    else if (mod.k === 6) outAcc = appendWasmOutputs(outAcc, mod.f(ctx, ev));
    else if (mod.k === 7) {
      const res = mod.f(ctx, ev);
      ctx = res.context;
      outAcc = appendWasmOutputs(outAcc, res.outputs);
    }
  }
  return { ctx, out: outAcc };
}

function matchTransitions<T extends { readonly m: TransitionModifier[] }>(
  list: T[],
  ctx: unknown,
  ev: unknown,
): T | undefined {
  outer: for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    for (let j = 0; j < t.m.length; j++) {
      if (t.m[j]!.k === 0 && !t.m[j]!.f(ctx, ev)) continue outer;
    }
    return t;
  }
}
import { SIGNAL_FSM_WASM_BASE64 } from './wasm-bytes.js';

const EV_IMMEDIATE = 0xffff;
const EV_DONE_FALLBACK = 0xfffd;
const EV_ERROR_FALLBACK = 0xfffc;

/** Raw Wasm exports exposed by `signalfsm.wasm`. */
export interface SignalFsmWasmExports {
  readonly memory: WebAssembly.Memory;
  wasm_alloc(bytes: number): number;
  wasm_rt_create(wordCount: number): number;
  wasm_effect_reg(rtPtr: number, jsEffectId: number): number;
  wasm_effect_unreg(rtPtr: number, effectId: number): void;
  wasm_effect_run(rtPtr: number, effectId: number): void;
  wasm_batch_enter(rtPtr: number): void;
  wasm_batch_exit(rtPtr: number): void;
  wasm_sig_create(wordCount: number, initial: number): number;
  wasm_sig_get(sigPtr: number, rtPtr: number): number;
  wasm_sig_peek(sigPtr: number): number;
  wasm_sig_set(sigPtr: number, rtPtr: number, next: number): void;
  wasm_def_create(stateCount: number, edgeCount: number, initial: number): number;
  wasm_def_set_state(
    defPtr: number,
    idx: number,
    edgeStart: number,
    edgeCount: number,
    flags: number,
  ): void;
  wasm_def_set_edge(
    defPtr: number,
    idx: number,
    event: number,
    target: number,
    guardId: number,
    actionId: number,
  ): void;
  wasm_fsm_create(defPtr: number, rtPtr: number, sigCurrentPtr: number, fsmId: number): number;
  wasm_fsm_send(fsmPtr: number, ev: number, arg: number): number;
  wasm_fsm_resolve(fsmPtr: number, expectedEpoch: number, ev: number, arg: number): number;
  wasm_fsm_current(fsmPtr: number): number;
  wasm_fsm_epoch(fsmPtr: number): number;
  wasm_fsm_is_final(fsmPtr: number): number;
  wasm_fsm_dispose(fsmPtr: number): void;
}

/** Multi-word bitmask signal runtime hosted in Wasm linear memory (lifts 32/64 limit). */
export interface WasmSignalRuntime {
  readonly ptr: number;
  readonly wordCount: number;
  readonly capacity: number;
  /** Create a Wasm-backed integer signal tracked by this runtime. */
  createSignal(initial?: number): {
    get(): number;
    peek(): number;
    set(next: number): void;
  };
  /** Register an effect callback (returns disposal function). Supports arbitrary `capacity`. */
  effect(fn: () => void): () => void;
  /** Batch multiple writes before flushing dirty effects. */
  batch<T>(fn: () => T): T;
}

/** Instantiated `signalfsm.wasm` host handle with callback dispatchers and memory helpers. */
export interface SignalFsmWasmInstance {
  readonly exports: SignalFsmWasmExports;
  /** Register a host guard callback and return its 1-based Wasm ID. */
  registerGuard(fn: (fsmId: number, ev: number, arg: number) => boolean): number;
  /** Register a host action callback and return its 1-based Wasm ID. */
  registerAction(fn: (fsmId: number, ev: number, arg: number) => void): number;
  /** Allocate a multi-word bitset signal runtime in Wasm memory (capacity = `ceil(minSubscribers / 32) * 32`). */
  createSignalRuntime(minSubscribers?: number): WasmSignalRuntime;
}

/** Compiled CSR representation of a {@link MachineDef} inside Wasm linear memory. */
export interface CompiledWasmMachine<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
  readonly machine: M;
  readonly defPtr: number;
  readonly stateNames: readonly string[];
  readonly stateIndexByName: Readonly<Record<string, number>>;
  readonly eventIndexByName: Readonly<Record<string, number>>;
  readonly evDoneId: number;
  readonly evErrorId: number;
}

/**
 * Decode embedded base64 Wasm bytes in both browser (`atob`) and Node (`Buffer`) environments.
 * @param base64 - Base64-encoded `.wasm` binary.
 * @returns Raw `Uint8Array` bytes.
 */
function decodeBase64(base64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(base64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const nodeBuf = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (nodeBuf) {
    return Uint8Array.from(nodeBuf.from(base64, 'base64'));
  }
  throw new Error('No base64 decoder available in this environment');
}

/**
 * Instantiate `signalfsm.wasm` and wire host guard, action, and effect dispatch tables.
 * Works zero-config in browsers and Node, or accepts custom `.wasm` bytes / `Response`.
 * @param source - Optional `.wasm` bytes or `Response` (defaults to bundled `signalfsm.wasm`).
 * @returns A {@link SignalFsmWasmInstance}.
 */
export async function loadSignalFsmWasm(
  source?: BufferSource | Response | Promise<Response>,
): Promise<SignalFsmWasmInstance> {
  const guards: Array<((fsmId: number, ev: number, arg: number) => boolean) | undefined> = [
    undefined,
  ];
  const actions: Array<((fsmId: number, ev: number, arg: number) => void) | undefined> = [
    undefined,
  ];
  const effectCallbacks: Array<(() => void) | undefined> = [undefined];

  const imports: WebAssembly.Imports = {
    env: {
      host_guard(guardId: number, fsmId: number, ev: number, arg: number): number {
        const fn = guards[guardId];
        return fn && fn(fsmId, ev, arg) ? 1 : 0;
      },
      host_action(actionId: number, fsmId: number, ev: number, arg: number): void {
        actions[actionId]?.(fsmId, ev, arg);
      },
      host_effect(effectId: number): void {
        effectCallbacks[effectId]?.();
      },
    },
  };

  let instantiated: WebAssembly.WebAssemblyInstantiatedSource;
  if (source === undefined) {
    const bytes = decodeBase64(SIGNAL_FSM_WASM_BASE64);
    instantiated = await WebAssembly.instantiate(
      bytes.buffer as ArrayBuffer,
      imports,
    );
  } else if (
    typeof WebAssembly.instantiateStreaming === 'function' &&
    (source instanceof Promise || (typeof Response !== 'undefined' && source instanceof Response))
  ) {
    instantiated = await WebAssembly.instantiateStreaming(source, imports);
  } else {
    instantiated = await WebAssembly.instantiate(source as BufferSource, imports);
  }

  const exports = instantiated.instance.exports as unknown as SignalFsmWasmExports;

  return {
    exports,
    registerGuard(fn) {
      guards.push(fn);
      return guards.length - 1;
    },
    registerAction(fn) {
      actions.push(fn);
      return actions.length - 1;
    },
    createSignalRuntime(minSubscribers = 128): WasmSignalRuntime {
      const wordCount = Math.max(1, Math.ceil(minSubscribers / 32));
      const rtPtr = exports.wasm_rt_create(wordCount);
      return {
        ptr: rtPtr,
        wordCount,
        capacity: wordCount * 32,
        createSignal(initial = 0) {
          const sigPtr = exports.wasm_sig_create(wordCount, initial);
          return {
            get: () => exports.wasm_sig_get(sigPtr, rtPtr),
            peek: () => exports.wasm_sig_peek(sigPtr),
            set: (next: number) => exports.wasm_sig_set(sigPtr, rtPtr, next),
          };
        },
        effect(fn: () => void) {
          const jsId = effectCallbacks.length;
          effectCallbacks.push(fn);
          const slot = exports.wasm_effect_reg(rtPtr, jsId);
          if (slot < 0) {
            effectCallbacks[jsId] = undefined;
            throw new Error(`Wasm signal runtime capacity exceeded (${wordCount * 32})`);
          }
          exports.wasm_effect_run(rtPtr, slot);
          return () => {
            exports.wasm_effect_unreg(rtPtr, slot);
            effectCallbacks[jsId] = undefined;
          };
        },
        batch<T>(fn: () => T): T {
          exports.wasm_batch_enter(rtPtr);
          try {
            return fn();
          } finally {
            exports.wasm_batch_exit(rtPtr);
          }
        },
      };
    },
  };
}

/**
 * Compile any `@signal-fsm/core` {@link MachineDef} into Wasm linear memory CSR tables.
 * Maps string state names and event names into dense integer IDs (`0..N-1`).
 * @param wasm - Loaded {@link SignalFsmWasmInstance}.
 * @param machine - Compiled JS/TS {@link MachineDef}.
 * @param activeContexts - Optional lookup table mapping `fsmId` to runtime `{ ctx, payload }` state.
 * @returns A {@link CompiledWasmMachine} handle.
 */
export function compileMachineToWasm<M extends MachineDef<any, any, any>>(
  wasm: SignalFsmWasmInstance,
  machine: M,
  activeContexts?: Map<
    number,
    {
      ctx: unknown;
      payload: unknown;
      outAcc: unknown[] | null;
      updateCtx: (next: unknown) => void;
    }
  >,
): CompiledWasmMachine<M> {
  const stateNames = Object.keys(machine.states);
  const stateIndexByName: Record<string, number> = Object.create(null);
  for (let i = 0; i < stateNames.length; i++) {
    stateIndexByName[stateNames[i]!] = i;
  }

  const eventIndexByName: Record<string, number> = Object.create(null);
  let nextEventId = 1;
  const getEventId = (name: string): number => {
    let id = eventIndexByName[name];
    if (id === undefined) {
      id = nextEventId++;
      eventIndexByName[name] = id;
    }
    return id;
  };

  const evDoneId = getEventId('done');
  const evErrorId = getEventId('error');

  interface EdgeEntry {
    event: number;
    target: number;
    guardId: number;
    actionId: number;
  }

  const stateMeta: Array<{ edgeStart: number; edgeCount: number; flags: number }> = [];
  const flatEdges: EdgeEntry[] = [];

  const registerModifiers = (mods: TransitionModifier[]): { guardId: number; actionId: number } => {
    let guardId = 0;
    let actionId = 0;

    const hasGuards = mods.some((m) => m.k === 0);
    const hasMutators = mods.some((m) => m.k !== 0);

    if (hasGuards && activeContexts) {
      guardId = wasm.registerGuard((fsmId) => {
        const slot = activeContexts.get(fsmId);
        if (!slot) return false;
        for (let i = 0; i < mods.length; i++) {
          const mod = mods[i]!;
          if (mod.k === 0 && !mod.f(slot.ctx, slot.payload)) return false;
        }
        return true;
      });
    }

    if (hasMutators && activeContexts) {
      actionId = wasm.registerAction((fsmId) => {
        const slot = activeContexts.get(fsmId);
        if (!slot) return;
        const res = runModifiers(mods, slot.ctx, slot.payload, slot.outAcc);
        slot.outAcc = res.out;
        slot.updateCtx(res.ctx);
      });
    }

    return { guardId, actionId };
  };

  for (let i = 0; i < stateNames.length; i++) {
    const name = stateNames[i]!;
    const def = machine.states[name]!;
    const edgeStart = flatEdges.length;

    // 1. Immediate transitions
    for (let j = 0; j < def.immediates.length; j++) {
      const imm = def.immediates[j]!;
      const { guardId, actionId } = registerModifiers(imm.m);
      flatEdges.push({
        event: EV_IMMEDIATE,
        target: stateIndexByName[imm.to] ?? 0,
        guardId,
        actionId,
      });
    }

    // 2. Event-driven transitions
    for (const evName of Object.keys(def.transitions)) {
      const evId = getEventId(evName);
      const list = def.transitions[evName]!;
      for (let j = 0; j < list.length; j++) {
        const t = list[j]!;
        const { guardId, actionId } = registerModifiers(t.m);
        flatEdges.push({
          event: evId,
          target: stateIndexByName[t.to] ?? 0,
          guardId,
          actionId,
        });
      }
    }

    const edgeCount = flatEdges.length - edgeStart;
    const flags =
      (def.final ? 1 : 0) |
      (def.immediates.length > 0 ? 2 : 0) |
      (def.invokeKind !== 0 ? 4 : 0);

    stateMeta.push({ edgeStart, edgeCount, flags });
  }

  const initialIdx = stateIndexByName[machine.initial] ?? 0;
  const defPtr = wasm.exports.wasm_def_create(stateNames.length, flatEdges.length, initialIdx);

  for (let i = 0; i < stateMeta.length; i++) {
    const s = stateMeta[i]!;
    wasm.exports.wasm_def_set_state(defPtr, i, s.edgeStart, s.edgeCount, s.flags);
  }
  for (let i = 0; i < flatEdges.length; i++) {
    const e = flatEdges[i]!;
    wasm.exports.wasm_def_set_edge(defPtr, i, e.event, e.target, e.guardId, e.actionId);
  }

  return {
    machine,
    defPtr,
    stateNames,
    stateIndexByName,
    eventIndexByName,
    evDoneId: evDoneId ?? EV_DONE_FALLBACK,
    evErrorId: evErrorId ?? EV_ERROR_FALLBACK,
  };
}

let nextWasmFsmId = 1;
const activeSlots = new Map<
  number,
  {
    ctx: unknown;
    payload: unknown;
    outAcc: unknown[] | null;
    updateCtx: (next: unknown) => void;
  }
>();

/**
 * Interpret a `@signal-fsm/core` {@link MachineDef} using the compiled C→Wasm CSR engine,
 * expanded in the browser with unlimited JS reactive subscribers, `Promise`/`AbortController`
 * `invoke`, `watch()` reactive auto-transitions, and nested child machines.
 * @param wasm - Loaded {@link SignalFsmWasmInstance}.
 * @param machine - Compiled {@link MachineDef}.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A {@link Service}-compatible reactive machine service.
 */
export function interpretWasm<M extends MachineDef<any, any, any>>(
  wasm: SignalFsmWasmInstance,
  machine: M,
  options?: InterpretOptions<M>,
): Service<M> {
  const onChange = options?.onChange;
  const initData = options?.initialContext;
  const initEv = options?.event;

  const compiled = compileMachineToWasm(wasm, machine, activeSlots);
  const fsmId = nextWasmFsmId++;

  const initialCtx = untrack(() =>
    machine.contextInit
      ? (machine.contextInit as ContextFactory<any>)(initData, initEv)
      : (initData ?? {}),
  );

  const current = signal<string>(machine.initial);
  const context = signal<any>(initialCtx);
  const outputs = signal<readonly OutputOf<M>[]>(NO_OUTPUT);
  const child = signal<Service<any> | undefined>(undefined);
  const isFinal = (() => !!machine.states[current()]?.final) as Service<M>['isFinal'];
  isFinal.peek = () => !!machine.states[current.peek()]?.final;

  const slot = {
    ctx: initialCtx as unknown,
    payload: initEv as unknown,
    outAcc: null as unknown[] | null,
    updateCtx(next: unknown) {
      slot.ctx = next;
      if (!Object.is(context.peek(), next)) {
        context(next);
      }
    },
  };
  activeSlots.set(fsmId, slot);

  let disposed = false;
  let cleanups: (() => void)[] | null = null;
  let activeChild: Service<any> | undefined;

  const clearEntry = () => {
    if (activeChild) {
      const c = activeChild;
      activeChild = undefined;
      child(undefined);
      c.dispose();
    }
    if (cleanups) {
      const list = cleanups;
      cleanups = null;
      for (let i = list.length - 1; i >= 0; i--) list[i]!();
    }
  };

  const fsmPtr = wasm.exports.wasm_fsm_create(compiled.defPtr, 0, 0, fsmId);

  const syncAfterEnter = (evPayload: unknown, notify: boolean) => {
    if (disposed) return;
    const stateIdx = wasm.exports.wasm_fsm_current(fsmPtr);
    const stateName = compiled.stateNames[stateIdx]!;
    const myEpoch = wasm.exports.wasm_fsm_epoch(fsmPtr);

    current(stateName);
    debugHooks.onEnter?.(machine, stateName, slot.ctx, slot.ctx, evPayload);

    const def = machine.states[stateName];
    if (!def) return;

    // 1. Reactive watchers (unlimited in JS/Browser)
    for (let i = 0; i < def.watchers.length; i++) {
      const w = def.watchers[i]!;
      const stop = effect(() => {
        const val = w.selector(context.peek());
        if (val && !disposed && wasm.exports.wasm_fsm_epoch(fsmPtr) === myEpoch) {
          sendImpl(w.event, { type: w.event, value: val });
        }
      });
      if (disposed || wasm.exports.wasm_fsm_epoch(fsmPtr) !== myEpoch) {
        stop();
        return;
      }
      (cleanups ??= []).push(stop);
    }

    // 2. Async / child machine invoke with AbortController + Wasm epoch guard
    if (def.invokeKind !== 0) {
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
          onCleanup(cb) {
            (cleanups ??= []).push(cb);
          },
        };
        try {
          res = (def.invokeSource as (c: unknown, e: unknown, m: InvokeMeta) => unknown)(
            slot.ctx,
            evPayload,
            meta,
          );
        } catch (err) {
          res = Promise.reject(err);
        }
      }

      if (isMachine(res)) {
        let initing = true;
        const childSvc = interpretWasm(wasm, res, {
          onChange: (changed) => {
            if (disposed || wasm.exports.wasm_fsm_epoch(fsmPtr) !== myEpoch) return;
            onChange?.(changed);
            if (!initing && activeChild === childSvc && childSvc.isFinal.peek()) {
              const data = childSvc.context.peek();
              activeChild = undefined;
              child(undefined);
              childSvc.dispose();
              resolveEpoch(myEpoch, 'done', { type: 'done', data });
            }
          },
          initialContext: slot.ctx as Record<string, any>,
          event: evPayload,
        });

        if (disposed || wasm.exports.wasm_fsm_epoch(fsmPtr) !== myEpoch) {
          childSvc.dispose();
          return;
        }

        if (childSvc.isFinal.peek()) {
          const data = childSvc.context.peek();
          childSvc.dispose();
          const doneEv = { type: 'done', data };
          const doneList = def.transitions['done'];
          if (doneList && matchTransitions(doneList, slot.ctx, doneEv)) {
            resolveEpoch(myEpoch, 'done', doneEv);
          }
          return;
        }

        initing = false;
        activeChild = childSvc;
        (cleanups ??= []).push(() => childSvc.dispose());
        child(childSvc as unknown as Service<any>);
      } else {
        Promise.resolve(res).then(
          (data) => resolveEpoch(myEpoch, 'done', { type: 'done', data }),
          (error) => resolveEpoch(myEpoch, 'error', { type: 'error', error }),
        );
      }
    }

    if (notify && !disposed) {
      onChange?.(service);
    }
  };

  const resolveEpoch = (expectedEpoch: number, evName: string, evPayload: unknown) => {
    if (disposed || wasm.exports.wasm_fsm_epoch(fsmPtr) !== expectedEpoch) return;
    sendImpl(evName, evPayload);
  };

  function sendImpl(evName: string, payload?: any): readonly OutputOf<M>[] | null {
    if (disposed) return null;

    const evId = compiled.eventIndexByName[evName];
    if (evId === undefined) {
      if (activeChild) {
        return activeChild.send(evName, payload);
      }
      debugHooks.onUnhandledEvent?.(evName, current.peek());
      return null;
    }

    let stepOut: readonly OutputOf<M>[] | null = null;
    batch(() => {
      slot.payload = payload;
      slot.outAcc = null;
      clearEntry();
      const fired = wasm.exports.wasm_fsm_send(fsmPtr, evId, 0);
      if (fired) {
        stepOut = (slot.outAcc ?? NO_OUTPUT) as readonly OutputOf<M>[];
        outputs(stepOut);
        syncAfterEnter(payload, true);
      }
    });
    return stepOut;
  }

  const send = sendImpl as Service<M>['send'];

  const service: Service<M> = {
    machine,
    current: current as Service<M>['current'],
    context: context as Service<M>['context'],
    outputs,
    child: child as Service<M>['child'],
    isFinal,
    get isDisposed() {
      return disposed;
    },
    matches: (s) => current() === s,
    send,
    subscribe: (listener) =>
      effect(() => {
        const snap: ServiceSnapshot<M> = {
          current: current() as ServiceSnapshot<M>['current'],
          context: context(),
          isFinal: isFinal(),
          child: child(),
          outputs: outputs(),
        };
        untrack(() => listener(snap));
      }),
    dispose() {
      if (disposed) return;
      disposed = true;
      wasm.exports.wasm_fsm_dispose(fsmPtr);
      clearEntry();
      activeSlots.delete(fsmId);
    },
  };

  batch(() => {
    if (slot.outAcc) {
      outputs(slot.outAcc as readonly OutputOf<M>[]);
      slot.outAcc = null;
    }
    syncAfterEnter(initEv, false);
  });
  return service;
}
