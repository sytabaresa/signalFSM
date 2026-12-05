import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import {
  effect,
  interpret,
  untrack,
  type ContextOf,
  type InterpretOptions,
  type MachineDef,
  type SendFunction,
  type Service,
  type StateOf,
} from '@signal-fsm/core';

/** Snapshot of the deepest active child (or root) state machine service. */
export interface ActiveStateSnapshot {
  readonly current: string;
  readonly context: any;
  readonly isFinal: boolean;
  readonly service: Service<any>;
}

/** React-rendered snapshot returned by {@link useMachine}. */
export interface ReactMachineSnapshot<M extends MachineDef<any, any, any>> {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
  readonly isFinal: boolean;
  readonly child: Service<M>['child'] extends () => infer R ? R : Service<any> | undefined;
  readonly activeState: ActiveStateSnapshot;
}

/** Return value of {@link useMachine}, combining reactive state fields with `matches`, `send`, and `service`. */
export interface UseMachineResult<M extends MachineDef<any, any, any>>
  extends ReactMachineSnapshot<M> {
  readonly matches: (state: StateOf<M>) => boolean;
  readonly send: SendFunction<
    M extends MachineDef<any, any, any> ? Parameters<Service<M>['send']>[0] extends infer E ? (E extends string ? E : never) : never : never
  > &
    Service<M>['send'];
  readonly service: Service<M>;
}

/**
 * Walk down active child services to capture the deepest running leaf state snapshot.
 * @param service - Starting service node.
 * @returns An {@link ActiveStateSnapshot} of the leaf service.
 */
function getActiveLeaf(service: Service<any>): ActiveStateSnapshot {
  let cursor: Service<any> = service;
  while (true) {
    const nextChild = cursor.child.peek();
    if (nextChild === undefined) break;
    cursor = nextChild;
  }
  return {
    current: cursor.current.peek(),
    context: cursor.context.peek(),
    isFinal: cursor.isFinal.peek(),
    service: cursor,
  };
}

/**
 * Read reactive signals across the entire active parent/child service chain so `effect`
 * subscribes to changes at every level.
 * @param service - Root service to track.
 */
function trackServiceTree(service: Service<any>): void {
  let cursor: Service<any> | undefined = service;
  while (cursor !== undefined) {
    cursor.current();
    cursor.context();
    cursor.isFinal();
    cursor = cursor.child();
  }
}

/**
 * Build an immutable {@link ReactMachineSnapshot} from a service using untracked `.peek()` reads.
 * @param service - Running service instance.
 * @returns A {@link ReactMachineSnapshot}.
 */
function createSnapshot<M extends MachineDef<any, any, any>>(
  service: Service<M>,
): ReactMachineSnapshot<M> {
  const current = service.current.peek();
  const context = service.context.peek();
  const isFinal = service.isFinal.peek();
  const child = service.child.peek() as ReactMachineSnapshot<M>['child'];
  return {
    current,
    context,
    isFinal,
    child,
    activeState:
      child === undefined
        ? { current, context, isFinal, service }
        : getActiveLeaf(child),
  };
}

/**
 * Shallowly compare two {@link ReactMachineSnapshot} objects (including active child leaf state)
 * so `useSyncExternalStore` avoids redundant re-renders.
 * @param a - Previous snapshot.
 * @param b - Next snapshot.
 * @returns `true` if both snapshots represent the same observable state.
 */
function isSameSnapshot<M extends MachineDef<any, any, any>>(
  a: ReactMachineSnapshot<M>,
  b: ReactMachineSnapshot<M>,
): boolean {
  if (
    !Object.is(a.current, b.current) ||
    !Object.is(a.context, b.context) ||
    a.isFinal !== b.isFinal ||
    a.child !== b.child
  ) {
    return false;
  }
  if (a.child === undefined) return true;
  return (
    a.activeState.service === b.activeState.service &&
    Object.is(a.activeState.current, b.activeState.current) &&
    Object.is(a.activeState.context, b.activeState.context) &&
    a.activeState.isFinal === b.activeState.isFinal
  );
}

/**
 * React hook that interprets a compiled {@link MachineDef} and subscribes via `useSyncExternalStore`.
 * Safely handles React StrictMode double-invocation and disposes the service on unmount.
 * @param machine - Compiled state machine definition.
 * @param options - Optional `{ onChange, initialContext, event }` configuration.
 * @returns Current snapshot (`current`, `context`, `isFinal`, `child`, `activeState`), `matches`, `send`, and `service`.
 */
export function useMachine<M extends MachineDef<any, any, any>>(
  machine: M,
  options?: InterpretOptions<M>,
): {
  readonly current: StateOf<M>;
  readonly context: ContextOf<M>;
  readonly isFinal: boolean;
  readonly child: Service<M>['child'] extends () => infer R ? R : Service<any> | undefined;
  readonly activeState: ActiveStateSnapshot;
  readonly matches: (state: StateOf<M>) => boolean;
  readonly send: Service<M>['send'];
  readonly service: Service<M>;
} {
  const initialRef = useRef(options);
  initialRef.current = options;

  const machineRef = useRef<M>(machine);
  const serviceRef = useRef<Service<M> | null>(null);
  const snapshotRef = useRef<ReactMachineSnapshot<M> | null>(null);
  const onStoreChangeRef = useRef<(() => void) | null>(null);
  const stopSubRef = useRef<(() => void) | null>(null);

  /** Interpret `targetMachine` and initialize `serviceRef` and `snapshotRef`. */
  const startService = (targetMachine: M): Service<M> => {
    const svc = interpret(targetMachine, initialRef.current);
    machineRef.current = targetMachine;
    serviceRef.current = svc;
    snapshotRef.current = createSnapshot(svc);
    return svc;
  };

  /** Ensure an undisposed service exists for `targetMachine`, recreating it if needed. */
  const ensureAliveService = (targetMachine: M): Service<M> => {
    if (
      serviceRef.current === null ||
      serviceRef.current.isDisposed ||
      machineRef.current !== targetMachine
    ) {
      if (serviceRef.current !== null && !serviceRef.current.isDisposed) {
        serviceRef.current.dispose();
      }
      return startService(targetMachine);
    }
    return serviceRef.current;
  };

  if (serviceRef.current === null) {
    startService(machine);
  }

  /** Attach a reactive signal effect that notifies React when the service tree changes. */
  const attachEffect = (svc: Service<M>, onStoreChange: () => void): (() => void) => {
    let firstRun = true;
    return effect(() => {
      trackServiceTree(svc);
      if (firstRun) {
        firstRun = false;
        return;
      }
      untrack(onStoreChange);
    });
  };

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      onStoreChangeRef.current = onStoreChange;
      const svc = ensureAliveService(machine);
      const stop = attachEffect(svc, onStoreChange);
      stopSubRef.current = stop;
      return () => {
        stop();
        if (stopSubRef.current === stop) {
          stopSubRef.current = null;
        }
        if (onStoreChangeRef.current === onStoreChange) {
          onStoreChangeRef.current = null;
        }
      };
    },
    // Re-subscribe cleanly when machine identity changes
    [machine],
  );

  const getSnapshot = useCallback((): ReactMachineSnapshot<M> => {
    const svc = serviceRef.current!;
    const next = createSnapshot(svc);
    const prev = snapshotRef.current;
    if (prev !== null && isSameSnapshot(prev, next)) {
      return prev;
    }
    snapshotRef.current = next;
    return next;
  }, []);

  useEffect(() => {
    if (
      serviceRef.current === null ||
      serviceRef.current.isDisposed ||
      machineRef.current !== machine
    ) {
      const nextSvc = ensureAliveService(machine);
      stopSubRef.current?.();
      if (onStoreChangeRef.current !== null) {
        stopSubRef.current = attachEffect(nextSvc, onStoreChangeRef.current);
        onStoreChangeRef.current();
      }
    }

    return () => {
      stopSubRef.current?.();
      stopSubRef.current = null;
      if (serviceRef.current !== null && !serviceRef.current.isDisposed) {
        serviceRef.current.dispose();
      }
    };
  }, [machine]);

  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const send = useCallback(
    ((...args: Parameters<Service<M>['send']>) => {
      const svc = serviceRef.current;
      if (svc !== null && !svc.isDisposed) {
        (svc.send as (...a: any[]) => void)(...args);
      }
    }) as Service<M>['send'],
    [],
  );

  const matches = useCallback(
    (stateName: StateOf<M>) => snapshot.current === stateName,
    [snapshot.current],
  );

  return {
    current: snapshot.current,
    context: snapshot.context,
    isFinal: snapshot.isFinal,
    child: snapshot.child,
    activeState: snapshot.activeState,
    matches,
    send,
    service: serviceRef.current!,
  };
}

/**
 * Subscribe a React component to a derived slice of a running {@link Service},
 * re-rendering only when `equals(prev, next)` returns `false`.
 * @param service - Running service instance (e.g. from `useMachine().service`).
 * @param selector - Signal-reading selector function.
 * @param equals - Equality comparator (defaults to `Object.is`).
 * @returns The selected value `T`.
 */
export function useSelector<M extends MachineDef<any, any, any>, T>(
  service: Service<M>,
  selector: (service: Service<M>) => T,
  equals: (prev: T, next: T) => boolean = Object.is,
): T {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;

  const equalsRef = useRef(equals);
  equalsRef.current = equals;

  const valueRef = useRef<T | undefined>(undefined);
  const hasValueRef = useRef(false);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      let initialized = false;
      return effect(() => {
        const next = selectorRef.current(service);
        if (!initialized) {
          initialized = true;
          if (!hasValueRef.current || !equalsRef.current(valueRef.current as T, next)) {
            valueRef.current = next;
            hasValueRef.current = true;
          }
          return;
        }
        if (!equalsRef.current(valueRef.current as T, next)) {
          valueRef.current = next;
          untrack(onStoreChange);
        }
      });
    },
    [service],
  );

  const getSnapshot = useCallback((): T => {
    const next = untrack(() => selectorRef.current(service));
    if (hasValueRef.current && equalsRef.current(valueRef.current as T, next)) {
      return valueRef.current as T;
    }
    valueRef.current = next;
    hasValueRef.current = true;
    return next;
  }, [service]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

