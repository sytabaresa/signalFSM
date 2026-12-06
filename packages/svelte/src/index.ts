import { effect, interpret, untrack } from '@signal-fsm/signals';
import type {
  InterpretOptions,
  MachineDef,
  Service,
  ServiceSnapshot,
} from '@signal-fsm/core';

/** Svelte-compatible readable store wrapper around a {@link Service}. */
export interface SvelteMachineStore<M extends MachineDef<any, any, any>> {
  subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void;
}

/**
 * Wrap an existing {@link Service} in a Svelte-compatible `{ subscribe }` readable store.
 * @param service - Running state machine service.
 * @returns A {@link SvelteMachineStore} emitting {@link ServiceSnapshot} objects.
 */
export function toSvelteStore<M extends MachineDef<any, any, any>>(
  service: Service<M>,
): SvelteMachineStore<M> {
  return {
    subscribe(listener: (snapshot: ServiceSnapshot<M>) => void): () => void {
      return effect(() => {
        const snap: ServiceSnapshot<M> = {
          current: service.current(),
          context: service.context(),
          outputs: service.outputs(),
          isFinal: service.isFinal(),
          child: service.child(),
        };
        untrack(() => listener(snap));
      });
    },
  };
}

/**
 * Interpret a compiled {@link MachineDef} and expose it as a Svelte store alongside `send`, `matches`, and `dispose`.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 */
export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
) {
  const service = interpret(machine, options);
  const { subscribe } = toSvelteStore(service);
  return {
    subscribe,
    send: service.send,
    matches: service.matches,
    dispose: service.dispose,
    service,
  };
}

