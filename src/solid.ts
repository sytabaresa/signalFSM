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
import { createInterpreter, resolveInterpretOptions } from './adapter.js';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  ReadonlySignal,
  Service,
  SignalAdapter,
  StateOf,
} from './types.js';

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
  effect(fn: (registerCleanup: (cb: () => void) => void) => void | (() => void)) {
    return createRoot((dispose) => {
      createComputed(() => {
        const ret = fn(onCleanup);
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

export function interpretSolid<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): Service<M>;
export function interpretSolid<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): Service<M>;
export function interpretSolid<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): Service<M> {
  const service = baseInterpretSolid(
    machine,
    optionsOrOnChange as any,
    initialContext,
    event,
  );
  if (getOwner() !== null) {
    onCleanup(() => service.dispose());
  }
  return service;
}

export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrInitialContext?:
    | InterpretOptions<M>
    | Partial<ContextOf<M>>
    | Record<string, any>,
): Service<M> {
  return interpretSolid(machine, resolveInterpretOptions(optionsOrInitialContext));
}

export interface StoreMachineService<M extends MachineDef<any, any, any>> {
  readonly machine: M;
  readonly current: ReadonlySignal<StateOf<M>>;
  readonly context: Store<ContextOf<M>>;
  readonly child: Service<M>['child'];
  readonly isFinal: { (): boolean; peek(): boolean };
  readonly isDisposed: boolean;
  matches(state: StateOf<M>): boolean;
  readonly send: Service<M>['send'];
  dispose(): void;
}

export function useStoreMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrInitialContext?:
    | InterpretOptions<M>
    | Partial<ContextOf<M>>
    | Record<string, any>,
): StoreMachineService<M> {
  const service = useMachine(machine, optionsOrInitialContext);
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
