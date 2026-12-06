import {
  batch,
  createComputed,
  createMemo,
  createRoot,
  createSignal,
  getOwner,
  onCleanup,
  untrack,
} from 'solid-js';
import { createStore, reconcile, type Store } from 'solid-js/store';
import { createInterpreter, type AdapterService } from '@signal-fsm/core/adapter';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  ReadonlySignal,
  Service,
  SignalAdapter,
  StateOf,
} from '@signal-fsm/core';

/** {@link SignalAdapter} implementation backed by SolidJS primitives (`createSignal`, `createMemo`, `createComputed`, `batch`, `untrack`). */
export const solidAdapter: SignalAdapter = {
  signal<T>(initial: T) {
    const [read, write] = createSignal<T>(initial, { equals: Object.is });
    return {
      get: read,
      peek: () => untrack(read),
      set: (next: T) => {
        write(() => next);
      },
    };
  },
  computed<T>(fn: () => T) {
    const memo = createMemo(fn);
    return {
      get: memo,
      peek: () => untrack(memo),
    };
  },
  effect(fn: () => void | (() => void)) {
    return createRoot((dispose) => {
      createComputed(() => {
        const ret = fn();
        if (typeof ret === 'function') {
          onCleanup(ret);
        }
      });
      return dispose;
    });
  },
  batch,
  untrack,
};

const baseInterpretSolid = createInterpreter(solidAdapter);

/**
 * Interpret a compiled {@link MachineDef} using SolidJS signals.
 * Automatically disposes the service via `onCleanup` when called inside an active Solid reactive owner.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A Solid-reactive {@link AdapterService}.
 */
export function interpretSolid<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): AdapterService<M>;
/**
 * Interpret a compiled {@link MachineDef} using positional callback arguments.
 * @param machine - Compiled state machine definition.
 * @param onChange - Optional callback invoked on state transitions.
 * @param initialContext - Optional initial context override.
 * @param event - Optional initial event passed to the context factory.
 * @returns A Solid-reactive {@link AdapterService}.
 */
export function interpretSolid<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): AdapterService<M>;
export function interpretSolid<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): AdapterService<M> {
  const opts =
    typeof optionsOrOnChange === 'function'
      ? { onChange: optionsOrOnChange, initialContext, event }
      : optionsOrOnChange;
  const service = baseInterpretSolid(machine, opts);
  if (getOwner() !== null) {
    onCleanup(() => service.dispose());
  }
  return service;
}

/**
 * SolidJS hook/primitive that interprets `machine` and ties its lifecycle to the current owner.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A Solid-reactive {@link AdapterService}.
 */
export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): AdapterService<M> {
  return interpretSolid(machine, options);
}

/** SolidJS service interface exposing `context` as a fine-grained reactive `solid-js/store` {@link Store}. */
export interface StoreMachineService<M extends MachineDef<any, any, any>> {
  readonly machine: M;
  readonly current: ReadonlySignal<StateOf<M>>;
  readonly context: Store<ContextOf<M>>;
  readonly outputs: AdapterService<M>['outputs'];
  readonly child: AdapterService<M>['child'];
  readonly isFinal: { (): boolean; peek(): boolean };
  readonly isDisposed: boolean;
  matches(state: StateOf<M>): boolean;
  readonly send: AdapterService<M>['send'];
  dispose(): void;
}

/**
 * SolidJS primitive that reconciles machine context updates into a fine-grained `solid-js/store` `Store`,
 * enabling nested property tracking (`service.context.foo.bar`) without full-object re-renders.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A {@link StoreMachineService}.
 */
export function useStoreMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): StoreMachineService<M> {
  const service = useMachine(machine, options);
  const initialCtx = untrack(() => service.context.peek());
  const cloned =
    initialCtx !== null && typeof initialCtx === 'object' && !Array.isArray(initialCtx)
      ? { ...(initialCtx as Record<string, any>) }
      : initialCtx;

  const [store, setStore] = createStore<any>(cloned);
  let initialized = false;

  const stopSync = createRoot((dispose) => {
    createComputed(() => {
      const next = service.context();
      if (!initialized) {
        initialized = true;
        return;
      }
      setStore(reconcile(next));
    });
    return dispose;
  });

  /** Stop store reconciliation and dispose the underlying machine service. */
  const disposeAll = () => {
    stopSync();
    service.dispose();
  };

  if (getOwner() !== null) {
    onCleanup(disposeAll);
  }

  return {
    machine: service.machine,
    current: service.current,
    context: store as Store<ContextOf<M>>,
    outputs: service.outputs,
    child: service.child,
    isFinal: service.isFinal,
    get isDisposed() {
      return service.isDisposed;
    },
    matches: service.matches,
    send: service.send,
    dispose: disposeAll,
  };
}

