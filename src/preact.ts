import {
  batch,
  computed,
  effect,
  signal,
  untracked,
} from '@preact/signals-core';
import { createInterpreter, type StrictAdapterService } from './adapter.js';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  SignalAdapter,
} from './types.js';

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
  effect,
  batch,
  untrack: untracked,
};

const baseInterpretPreact = createInterpreter(preactAdapter);

export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): StrictAdapterService<M>;
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): StrictAdapterService<M>;
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): StrictAdapterService<M> {
  const opts =
    typeof optionsOrOnChange === 'function'
      ? { onChange: optionsOrOnChange, initialContext, event }
      : optionsOrOnChange;
  return baseInterpretPreact(machine, opts);
}

export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): StrictAdapterService<M> {
  return interpretPreact(machine, options);
}
