/**
 * Ultra-compact, glitch-free, zero-Set micro-signal engine.
 * Uses flat arrays + queued flags for C/Wasm/MicroPython portability.
 */

export interface ReadonlySignal<T> {
  (): T;
  peek(): T;
}

export interface WritableSignal<T> extends ReadonlySignal<T> {
  (value: T): void;
}

export interface Sub {
  d: Sub[][];
  q: number;
  r(): void;
  e?: () => void;
}

let active: Sub | null = null;
let depth = 0;
const queue: Sub[] = [];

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

const flush = () => {
  for (let i = 0; i < queue.length; i++) {
    const s = queue[i]!;
    s.q = 0;
    s.e!();
  }
  queue.length = 0;
};

const notify = (subs: Sub[]) => {
  depth++;
  try {
    for (let i = 0; i < subs.length; i++) subs[i]!.r();
  } finally {
    if (!--depth && queue.length) flush();
  }
};

export function _stepEnter(): Sub | null {
  depth++;
  const prev = active;
  active = null;
  return prev;
}

export function _stepExit(prev: Sub | null): void {
  active = prev;
  if (!--depth && queue.length) flush();
}

export function signal<T>(v: T): WritableSignal<T>;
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
      if (!subs.includes(active)) {
        subs.push(active);
        active.d.push(subs);
      }
    }
    return v;
  }) as WritableSignal<T>;
  fn.peek = () => v as T;
  return fn;
}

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
      if (!subs.includes(active)) {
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

export function effect(
  fn: (onCleanup: (cb: () => void) => void) => void | (() => void),
): () => void {
  let off = 0;
  let clean: (() => void)[] | null = null;
  const cleanup = () => {
    if (clean) {
      const c = clean;
      clean = null;
      for (let i = c.length; i--; ) c[i]!();
    }
  };
  const exec = () => {
    if (off) return;
    unlink(sub);
    cleanup();
    const prev = active;
    active = sub;
    let local: (() => void)[] | null = null;
    try {
      const ret = fn((cb) => {
        (local ??= []).push(cb);
      });
      if (typeof ret === 'function') (local ??= []).push(ret);
    } finally {
      active = prev;
      if (local) {
        if (off) for (let i = local.length; i--; ) local[i]!();
        else clean = local;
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
      cleanup();
    }
  };
}

export function batch<T>(fn: () => T): T {
  depth++;
  try {
    return fn();
  } finally {
    if (!--depth && queue.length) flush();
  }
}

export function untrack<T>(fn: () => T): T {
  const prev = active;
  active = null;
  try {
    return fn();
  } finally {
    active = prev;
  }
}

export function isSignal(v: unknown): v is ReadonlySignal<unknown> {
  return typeof v === 'function' && 'peek' in v;
}
