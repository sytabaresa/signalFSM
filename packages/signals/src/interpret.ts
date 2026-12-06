import { createInterpreter, type AdapterService } from '@signal-fsm/core/adapter';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  SignalAdapter,
} from '@signal-fsm/core';
import { batch, computed, effect, signal, untrack } from './signals.js';

/**
 * Reactive state machine service backed by built-in micro-signals.
 */
export type SignalService<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> =
  AdapterService<M>;

/** {@link SignalAdapter} implementation backed by the built-in micro-signals engine. */
export const microSignalAdapter: SignalAdapter = {
  signal<T>(initial: T) {
    const s = signal(initial);
    return {
      get: () => s(),
      peek: () => s.peek(),
      set: (next: T) => s(next),
    };
  },
  computed<T>(fn: () => T) {
    const c = computed(fn);
    return {
      get: () => c(),
      peek: () => c.peek(),
    };
  },
  effect,
  batch,
  untrack,
};

const baseInterpret = createInterpreter(microSignalAdapter);

/**
 * Interpret a compiled {@link MachineDef} using the built-in micro-signal engine.
 * Supports reactive `current()`, `context()`, `outputs()`, `child()`, `isFinal()`, `subscribe()`, watchers, and invocations.
 * @param machine - Compiled machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns A reactive {@link SignalService}.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): SignalService<M>;
/**
 * Interpret a compiled {@link MachineDef} with positional callback arguments.
 * @param machine - Compiled machine definition.
 * @param onChange - Optional callback invoked on state transitions.
 * @param initialContext - Optional initial context override.
 * @param event - Optional initial event passed to the context factory.
 * @returns A reactive {@link SignalService}.
 */
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): SignalService<M>;
export function interpret<M extends MachineDef<any, any, any>>(
  machine: M,
  optsOrCb?: InterpretOptions<M> | OnChangeCallback<M>,
  maybeInit?: Partial<ContextOf<M>> | Record<string, any>,
  maybeEv?: unknown,
): SignalService<M> {
  const isFn = typeof optsOrCb === 'function';
  return baseInterpret(machine, {
    onChange: isFn ? optsOrCb : optsOrCb?.onChange,
    initialContext: isFn ? maybeInit : optsOrCb?.initialContext,
    event: isFn ? maybeEv : optsOrCb?.event,
  });
}

