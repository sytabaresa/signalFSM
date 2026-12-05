import {
  batch,
  computed,
  effect,
  signal,
  untracked,
} from '@preact/signals-core';
import { createInterpreter, type AdapterService } from '@signal-fsm/core/adapter';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  SignalAdapter,
} from '@signal-fsm/core';

/** {@link SignalAdapter} implementation backed by `@preact/signals-core`. */
export const preactAdapter: SignalAdapter = {
  signal<T>(initial: T) {
    const s = signal<T>(initial);
    return {
      get: () => s.value,
      peek: () => s.peek(),
      set: (next: T) => {
        s.value = next;
      },
    };
  },
  computed<T>(fn: () => T) {
    const c = computed(fn);
    return {
      get: () => c.value,
      peek: () => c.peek(),
    };
  },
  effect(fn: () => void | (() => void)) {
    return effect(fn);
  },
  batch,
  untrack: untracked,
};

const baseInterpretPreact = createInterpreter(preactAdapter);

/**
 * Interpret a compiled {@link MachineDef} using `@preact/signals-core` signals.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A Preact-reactive {@link AdapterService}.
 */
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): AdapterService<M>;
/**
 * Interpret a compiled {@link MachineDef} using positional callback arguments.
 * @param machine - Compiled state machine definition.
 * @param onChange - Optional callback invoked on state transitions.
 * @param initialContext - Optional initial context override.
 * @param event - Optional initial event passed to the context factory.
 * @returns A Preact-reactive {@link AdapterService}.
 */
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): AdapterService<M>;
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): AdapterService<M> {
  const opts =
    typeof optionsOrOnChange === 'function'
      ? { onChange: optionsOrOnChange, initialContext, event }
      : optionsOrOnChange;
  return baseInterpretPreact(machine, opts);
}

/**
 * Create a Preact Signals machine service (alias for {@link interpretPreact}).
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A Preact-reactive {@link AdapterService}.
 */
export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): AdapterService<M> {
  return interpretPreact(machine, options);
}

