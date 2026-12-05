import {
  computed,
  effect,
  getCurrentScope,
  onScopeDispose,
  pauseTracking,
  resetTracking,
  shallowRef,
  stop,
} from '@vue/reactivity';
import { createInterpreter, type AdapterService } from '@signal-fsm/core/adapter';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  SignalAdapter,
} from '@signal-fsm/core';

/** {@link SignalAdapter} implementation backed by `@vue/reactivity` (`shallowRef`, `computed`, `effect`, `stop`). */
export const vueAdapter: SignalAdapter = {
  signal<T>(initial: T) {
    const ref = shallowRef<T>(initial);
    return {
      get: () => ref.value,
      peek: () => {
        pauseTracking();
        try {
          return ref.value;
        } finally {
          resetTracking();
        }
      },
      set: (next: T) => {
        ref.value = next;
      },
    };
  },
  computed<T>(fn: () => T) {
    const c = computed(fn);
    return {
      get: () => c.value,
      peek: () => {
        pauseTracking();
        try {
          return c.value;
        } finally {
          resetTracking();
        }
      },
    };
  },
  effect(fn: () => void | (() => void)) {
    let cleanup: (() => void) | undefined;
    const runner = effect(
      () => {
        if (cleanup) {
          const c = cleanup;
          cleanup = undefined;
          c();
        }
        const ret = fn();
        if (typeof ret === 'function') {
          cleanup = ret;
        }
      },
      {
        onStop() {
          if (cleanup) {
            const c = cleanup;
            cleanup = undefined;
            c();
          }
        },
      },
    );
    return () => stop(runner);
  },
  batch<T>(fn: () => T): T {
    return fn();
  },
  untrack<T>(fn: () => T): T {
    pauseTracking();
    try {
      return fn();
    } finally {
      resetTracking();
    }
  },
};

const baseInterpretVue = createInterpreter(vueAdapter);

/**
 * Interpret a compiled {@link MachineDef} using `@vue/reactivity` signals.
 * Automatically disposes the service via `onScopeDispose` when called inside an active Vue effect scope.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A Vue-reactive {@link AdapterService}.
 */
export function interpretVue<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): AdapterService<M>;
/**
 * Interpret a compiled {@link MachineDef} using positional callback arguments.
 * @param machine - Compiled state machine definition.
 * @param onChange - Optional callback invoked on state transitions.
 * @param initialContext - Optional initial context override.
 * @param event - Optional initial event passed to the context factory.
 * @returns A Vue-reactive {@link AdapterService}.
 */
export function interpretVue<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): AdapterService<M>;
export function interpretVue<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): AdapterService<M> {
  const opts =
    typeof optionsOrOnChange === 'function'
      ? { onChange: optionsOrOnChange, initialContext, event }
      : optionsOrOnChange;
  const service = baseInterpretVue(machine, opts);
  if (getCurrentScope() !== undefined) {
    onScopeDispose(() => service.dispose());
  }
  return service;
}

/**
 * Vue composable that interprets `machine` and binds its disposal to the current effect scope.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A Vue-reactive {@link AdapterService}.
 */
export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): AdapterService<M> {
  return interpretVue(machine, options);
}

