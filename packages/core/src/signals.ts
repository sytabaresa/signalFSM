/**
 * Ultra-compact, glitch-free, zero-Set micro-signal engine.
 * Uses return-only effect cleanups and flat arrays for C/Wasm/MicroPython portability.
 */

/** A reactive read-only signal that tracks subscribers when invoked inside an effect or computed. */
export interface ReadonlySignal<T> {
  /** Read the current value and subscribe if inside a tracking scope. */
  (): T;
  /** Read the current value without subscribing to updates. */
  peek(): T;
}

/** A reactive writable signal that reads when called with 0 arguments and writes when called with 1 argument. */
export interface WritableSignal<T> extends ReadonlySignal<T> {
  /** Update the signal value and notify subscribers if changed (`!Object.is`). */
  (value: T): void;
}

/** Internal subscriber node representing a computed or effect computation. */
export interface Sub {
  /** Dependency subscriber arrays this node is currently registered in. */
  d: Sub[][];
  /** Queued flag (`1` when scheduled in the flush queue, `0` otherwise). */
  q: number;
  /** Re-run / invalidate callback invoked when a dependency changes. */
  r(): void;
  /** Effect execution callback (only present on `effect` subscribers). */
  e?: () => void;
}

let active: Sub | null = null;
let depth = 0;
const queue: Sub[] = [];

/**
 * Detach a subscriber node from all dependency lists using O(1) swap-and-pop.
 * @param s - Subscriber node to unlink.
 */
const unlink = (s: Sub) => {
  const deps = s.d;
  for (let i = 0; i < deps.length; i++) {
    const arr = deps[i]!;
    const idx = arr.indexOf(s);
    if (idx !== -1) {
      const last = arr.length - 1;
      if (idx !== last) arr[idx] = arr[last]!;
      arr.pop();
    }
  }
  deps.length = 0;
};

/**
 * Flush all queued effect executions after the outermost batch or notification completes.
 */
const flush = () => {
  for (let i = 0; i < queue.length; i++) {
    const s = queue[i]!;
    s.q = 0;
    s.e!();
  }
  queue.length = 0;
};

/**
 * Notify all direct subscribers of a signal or computed within a batching depth frame.
 * @param subs - Array of subscribers to invalidate.
 */
const notify = (subs: Sub[]) => {
  depth++;
  try {
    for (let i = 0; i < subs.length; i++) subs[i]!.r();
  } finally {
    if (!--depth && queue.length) flush();
  }
};

/**
 * Enter a non-tracking, batched interpreter step.
 * @returns The previous active subscriber to restore in {@link _stepExit}.
 */
export function _stepEnter(): Sub | null {
  depth++;
  const prev = active;
  active = null;
  return prev;
}

/**
 * Exit an interpreter step, restoring the previous subscriber and flushing queued effects if at depth 0.
 * @param prev - Subscriber returned by {@link _stepEnter}.
 */
export function _stepExit(prev: Sub | null): void {
  active = prev;
  if (!--depth && queue.length) flush();
}

/**
 * Create a reactive writable signal.
 * @param v - Initial value of the signal.
 * @returns A callable {@link WritableSignal} with a `.peek()` helper.
 */
export function signal<T>(v: T): WritableSignal<T>;
/**
 * Create an uninitialized reactive writable signal (`undefined` initial value).
 * @returns A callable {@link WritableSignal} holding `T | undefined`.
 */
export function signal<T = undefined>(): WritableSignal<T | undefined>;
export function signal<T>(v?: T): WritableSignal<T> {
  let subs: Sub[] | null = null;
  const fn = ((...a: [T] | []) => {
    if (a.length) {
      if (!Object.is(v, a[0])) {
        v = a[0] as T;
        if (subs !== null && subs.length) notify(subs);
      }
      return;
    }
    if (active) {
      subs ??= [];
      if (subs.indexOf(active) === -1) {
        subs.push(active);
        active.d.push(subs);
      }
    }
    return v;
  }) as WritableSignal<T>;
  fn.peek = () => v as T;
  return fn;
}

/**
 * Create a lazy derived signal that recomputes only when its tracked dependencies change.
 * @param get - Pure derivation function evaluated inside a tracked scope.
 * @returns A {@link ReadonlySignal} exposing the cached derived value.
 */
export function computed<T>(get: () => T): ReadonlySignal<T> {
  let v: T;
  let dirty = 1;
  let subs: Sub[] | null = null;
  const sub: Sub = {
    d: [],
    q: 0,
    r() {
      if (!dirty) {
        dirty = 1;
        if (subs !== null && subs.length) notify(subs);
      }
    },
  };
  const fn = (() => {
    if (active) {
      subs ??= [];
      if (subs.indexOf(active) === -1) {
        subs.push(active);
        active.d.push(subs);
      }
    }
    if (dirty) {
      unlink(sub);
      const prev = active;
      active = sub;
      try {
        v = get();
        dirty = 0;
      } finally {
        active = prev;
      }
    }
    return v;
  }) as ReadonlySignal<T>;
  fn.peek = () => untrack(fn);
  return fn;
}

/**
 * Run a reactive side effect immediately and re-run it whenever tracked dependencies update.
 * @param fn - Effect callback; may return a cleanup function run before the next execution or on dispose.
 * @returns A disposal function that stops tracking and runs any pending cleanup.
 */
export function effect(fn: () => void | (() => void)): () => void {
  let off = 0;
  let clean: (() => void) | undefined;
  const exec = () => {
    if (off) return;
    unlink(sub);
    if (clean) {
      const c = clean;
      clean = undefined;
      c();
    }
    const prev = active;
    active = sub;
    let ret: void | (() => void) = undefined;
    try {
      ret = fn();
    } finally {
      active = prev;
      if (typeof ret === 'function') {
        if (off) ret();
        else clean = ret;
      }
    }
  };
  const sub: Sub = {
    d: [],
    q: 0,
    e: exec,
    r() {
      if (!off && !sub.q) {
        sub.q = 1;
        queue.push(sub);
      }
    },
  };
  exec();
  return () => {
    if (!off) {
      off = 1;
      sub.q = 0;
      unlink(sub);
      if (clean) {
        const c = clean;
        clean = undefined;
        c();
      }
    }
  };
}

/**
 * Group multiple signal writes into a single flush at the end of the outermost batch.
 * @param fn - Callback performing batched writes.
 * @returns The value returned by `fn`.
 */
export function batch<T>(fn: () => T): T {
  depth++;
  try {
    return fn();
  } finally {
    if (!--depth && queue.length) flush();
  }
}

/**
 * Execute a callback without subscribing the current reactive scope to any signals read inside it.
 * @param fn - Callback to execute untracked.
 * @returns The value returned by `fn`.
 */
export function untrack<T>(fn: () => T): T {
  const prev = active;
  active = null;
  try {
    return fn();
  } finally {
    active = prev;
  }
}

