/**
 * Ultra-compact, glitch-free micro-signal engine (~280 B min+gzip).
 */

export interface ReadonlySignal<T> {
  (): T;
  peek(): T;
}

export interface WritableSignal<T> extends ReadonlySignal<T> {
  (value: T): void;
}

interface Sub {
  d: Set<Set<Sub>>;
  r(): void;
}

let active: Sub | null = null;
let depth = 0;
const queue = new Set<() => void>();

const unlink = (s: Sub) => {
  for (const dep of s.d) dep.delete(s);
  s.d.clear();
};

const flush = () => {
  for (const fn of queue) {
    queue.delete(fn);
    fn();
  }
};

const notify = (subs: Set<Sub>) => {
  depth++;
  try {
    for (const s of [...subs]) s.r();
  } finally {
    if (!--depth && queue.size) flush();
  }
};

export function signal<T>(v: T): WritableSignal<T>;
export function signal<T = undefined>(): WritableSignal<T | undefined>;
export function signal<T>(v?: T): WritableSignal<T> {
  const subs = new Set<Sub>();
  const fn = ((...a: [T] | []) => {
    if (a.length) {
      if (!Object.is(v, a[0])) {
        v = a[0] as T;
        if (subs.size) notify(subs);
      }
      return;
    }
    if (active) {
      subs.add(active);
      active.d.add(subs);
    }
    return v;
  }) as WritableSignal<T>;
  fn.peek = () => v as T;
  return fn;
}

export function computed<T>(get: () => T): ReadonlySignal<T> {
  let v: T;
  let dirty = 1;
  const subs = new Set<Sub>();
  const sub: Sub = {
    d: new Set(),
    r() {
      if (!dirty) {
        dirty = 1;
        if (subs.size) notify(subs);
      }
    },
  };
  const fn = (() => {
    if (active) {
      subs.add(active);
      active.d.add(subs);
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
      for (let i = c.length; i--;) c[i]!();
    }
  };
  const exec = () => {
    if (off) return;
    unlink(sub);
    cleanup();
    const prev = active;
    active = sub;
    const local: (() => void)[] = [];
    try {
      const ret = fn((cb) => local.push(cb));
      if (typeof ret === 'function') local.push(ret);
    } finally {
      active = prev;
      if (off) for (let i = local.length; i--;) local[i]!();
      else if (local.length) clean = local;
    }
  };
  const sub: Sub = {
    d: new Set(),
    r() {
      if (!off) queue.add(exec);
    },
  };
  exec();
  return () => {
    if (!off) {
      off = 1;
      queue.delete(exec);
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
    if (!--depth && queue.size) flush();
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
