import {
  batch,
  computed,
  effect,
  signal,
  untracked,
} from '@preact/signals-core';
import { createInterpreter, resolveInterpretOptions } from './adapter.js';
import type {
  ContextOf,
  InterpretOptions,
  MachineDef,
  OnChangeCallback,
  Service,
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
  effect(fn: (onCleanup: (cb: () => void) => void) => void | (() => void)) {
    return effect(() => {
      const cleanups: (() => void)[] = [];
      const ret = fn((cb) => cleanups.push(cb));
      if (typeof ret === 'function') {
        cleanups.push(ret);
      }
      if (cleanups.length > 0) {
        return () => {
          for (let i = cleanups.length - 1; i >= 0; i--) {
            cleanups[i]!();
          }
        };
      }
    });
  },
  batch,
  untrack: untracked,
};

const baseInterpretPreact = createInterpreter(preactAdapter);

export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): Service<M>;
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  onChange?: OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): Service<M>;
export function interpretPreact<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrOnChange?: InterpretOptions<M> | OnChangeCallback<M>,
  initialContext?: Partial<ContextOf<M>> | Record<string, any>,
  event?: unknown,
): Service<M> {
  return baseInterpretPreact(
    machine,
    optionsOrOnChange as any,
    initialContext,
    event,
  );
}

export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  optionsOrInitialContext?:
    | InterpretOptions<M>
    | Partial<ContextOf<M>>
    | Record<string, any>,
): Service<M> {
  return interpretPreact(machine, resolveInterpretOptions(optionsOrInitialContext));
}

