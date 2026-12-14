import {
  createMemo,
  createReaction,
  createRenderEffect,
  createRoot,
  createSignal,
  createStore,
  flush,
  getOwner,
  onCleanup,
  reconcile,
  untrack,
  type Store,
} from 'solid-js';
import { createInterpreter, type AdapterService } from '@signalfsm/core/adapter';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  ReadonlySignal,
  Service,
  SignalAdapter,
  StateOf,
} from '@signalfsm/core';

let peeking = false;

/**
 * {@link SignalAdapter} implementation backed by SolidJS 2.0 primitives (`createSignal`, `createMemo`, `createReaction`, `flush`, `untrack`).
 *
 * In Solid 2.0, signal writes inside `flush(...)` are deferred until `flush` exits,
 * so `untrack(signal)` and `untrack(memo)` return pre-flush values during `onChange`
 * callbacks. Tracking `latest` synchronously ensures `peek()` and `isFinal.peek()`
 * always see the current state and context inside `invoke` child `onChange` handlers.
 */
export const solidAdapter: SignalAdapter = {
  signal<T>(initial: T) {
    let latest = initial;
    const [read, write] = createSignal<T>(initial as Exclude<T, Function>, {
      equals: Object.is,
      ownedWrite: true,
    });
    return {
      get: () => (peeking ? latest : read()),
      peek: () => latest,
      set: (next: T) => {
        latest = next;
        write(() => next);
      },
    };
  },
  computed<T>(fn: () => T) {
    const memo = createMemo<T>(fn);
    return {
      get: memo,
      peek: () => {
        const prev = peeking;
        peeking = true;
        try {
          return untrack(fn);
        } finally {
          peeking = prev;
        }
      },
    };
  },
  effect(fn: () => void | (() => void)) {
    return createRoot((dispose) => {
      let cleanup: void | (() => void);
      let disposed = false;
      const run = () => {
        if (disposed) return;
        if (typeof cleanup === 'function') {
          cleanup();
          cleanup = undefined;
        }
        track(() => {
          cleanup = fn();
        });
      };
      const track = createReaction(run);
      run();
      onCleanup(() => {
        disposed = true;
        if (typeof cleanup === 'function') {
          cleanup();
          cleanup = undefined;
        }
      });
      return dispose;
    });
  },
  batch: flush,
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
): AdapterService<M> {
  const service = baseInterpretSolid(machine, options);
  if (getOwner()) {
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

/** SolidJS service interface exposing `context` as a fine-grained reactive `solid-js` {@link Store}. */
export interface StoreMachineService<M extends MachineDef<any, any, any>> {
  readonly machine: M;
  readonly current: ReadonlySignal<StateOf<M>>;
  readonly context: Store<ContextOf<M>>;
  readonly child: AdapterService<M>['child'];
  readonly isFinal: { (): boolean; peek(): boolean };
  readonly isDisposed: boolean;
  matches(state: StateOf<M>): boolean;
  readonly send: AdapterService<M>['send'];
  dispose(): void;
}

/**
 * SolidJS primitive that reconciles machine context updates into a fine-grained `solid-js` `Store`,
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
    initialCtx && typeof initialCtx === 'object' && !Array.isArray(initialCtx)
      ? { ...(initialCtx as Record<string, any>) }
      : initialCtx;

  const [store, setStore] = createStore<any>(cloned);

  const stopSync = createRoot((dispose) => {
    createRenderEffect(
      () => service.context(),
      (next) => {
        setStore(reconcile(next));
      },
      { defer: true },
    );
    return dispose;
  });

  /** Stop store reconciliation and dispose the underlying machine service. */
  const disposeAll = () => {
    stopSync();
    service.dispose();
  };

  if (getOwner()) {
    onCleanup(disposeAll);
  }

  return {
    machine: service.machine,
    current: service.current,
    context: store as Store<ContextOf<M>>,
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

