/**
 * Zero-dependency, push-pull reactive Signal engine.
 *
 * Implements a doubly-linked reactive dependency graph with bitwise state flags
 * for glitch-free diamond resolution, reusable link nodes (zero per-read
 * allocations), nested batching, untracked reads, and dual callable / `.value`
 * ergonomics.
 */

export const SIGNAL_SYMBOL: unique symbol = Symbol.for('signal-fsm.signal');

export interface ReadonlySignal<T> {
  (): T;
  readonly value: T;
  peek(): T;
  readonly [SIGNAL_SYMBOL]: true;
}

export interface WritableSignal<T> extends ReadonlySignal<T> {
  (value: T): void;
  value: T;
  set(value: T): void;
  update(updater: (prev: T) => T): void;
}

const enum ReactiveFlags {
  None = 0,
  Mutable = 1 << 0,
  Watching = 1 << 1,
  RecursedCheck = 1 << 2,
  Recursed = 1 << 3,
  Dirty = 1 << 4,
  Pending = 1 << 5,
}

interface Link {
  version: number;
  dep: ReactiveNode;
  sub: ReactiveNode;
  prevSub: Link | undefined;
  nextSub: Link | undefined;
  prevDep: Link | undefined;
  nextDep: Link | undefined;
}

interface ReactiveNode {
  deps: Link | undefined;
  depsTail: Link | undefined;
  subs: Link | undefined;
  subsTail: Link | undefined;
  flags: number;
}

export interface SignalNode<T> extends ReactiveNode {
  currentValue: T;
  pendingValue: T;
}

interface ComputedNode<T> extends ReactiveNode {
  value: T | undefined;
  getter: (prev?: T) => T;
}

interface EffectNode extends ReactiveNode {
  fn: (onCleanup: (cb: () => void) => void) => void | (() => void);
  cleanups: (() => void)[] | undefined;
}

interface Stack<T> {
  value: T;
  prev: Stack<T> | undefined;
}

let cycle = 0;
let batchDepth = 0;
let notifyIndex = 0;
let queuedLength = 0;
let activeSub: ReactiveNode | undefined;

const queuedEffects: (EffectNode | undefined)[] = [];

function isSignalNode<T>(node: ReactiveNode): node is SignalNode<T> {
  return 'pendingValue' in node;
}

function isComputedNode<T>(node: ReactiveNode): node is ComputedNode<T> {
  return 'getter' in node;
}

function link(dep: ReactiveNode, sub: ReactiveNode, version: number): void {
  const prevDep = sub.depsTail;
  if (prevDep !== undefined && prevDep.dep === dep) {
    return;
  }
  const nextDep = prevDep !== undefined ? prevDep.nextDep : sub.deps;
  if (nextDep !== undefined && nextDep.dep === dep) {
    nextDep.version = version;
    sub.depsTail = nextDep;
    return;
  }
  const prevSub = dep.subsTail;
  if (prevSub !== undefined && prevSub.version === version && prevSub.sub === sub) {
    return;
  }
  const newLink: Link = {
    version,
    dep,
    sub,
    prevDep,
    nextDep,
    prevSub,
    nextSub: undefined,
  };
  sub.depsTail = newLink;
  dep.subsTail = newLink;
  if (nextDep !== undefined) {
    nextDep.prevDep = newLink;
  }
  if (prevDep !== undefined) {
    prevDep.nextDep = newLink;
  } else {
    sub.deps = newLink;
  }
  if (prevSub !== undefined) {
    prevSub.nextSub = newLink;
  } else {
    dep.subs = newLink;
  }
}

function unlink(l: Link, sub: ReactiveNode = l.sub): Link | undefined {
  const dep = l.dep;
  const prevDep = l.prevDep;
  const nextDep = l.nextDep;
  const prevSub = l.prevSub;
  const nextSub = l.nextSub;

  if (nextDep !== undefined) {
    nextDep.prevDep = prevDep;
  } else {
    sub.depsTail = prevDep;
  }
  if (prevDep !== undefined) {
    prevDep.nextDep = nextDep;
  } else {
    sub.deps = nextDep;
  }

  if (nextSub !== undefined) {
    nextSub.prevSub = prevSub;
  } else {
    dep.subsTail = prevSub;
  }
  if (prevSub !== undefined) {
    prevSub.nextSub = nextSub;
  } else if ((dep.subs = nextSub) === undefined) {
    unwatched(dep);
  }
  return nextDep;
}

function unwatched(node: ReactiveNode): void {
  if (!(node.flags & ReactiveFlags.Mutable)) {
    disposeEffectNode(node as EffectNode);
  } else if (node.depsTail !== undefined) {
    node.depsTail = undefined;
    node.flags = ReactiveFlags.Mutable | ReactiveFlags.Dirty;
    purgeDeps(node);
  }
}

function purgeDeps(sub: ReactiveNode): void {
  let dep = sub.deps;
  while (dep !== undefined) {
    dep = unlink(dep, sub);
  }
  sub.depsTail = undefined;
}

function startTracking(sub: ReactiveNode): void {
  ++cycle;
  sub.depsTail = undefined;
  sub.flags = (sub.flags & ~(ReactiveFlags.Recursed | ReactiveFlags.Dirty | ReactiveFlags.Pending)) | ReactiveFlags.RecursedCheck;
}

function endTracking(sub: ReactiveNode): void {
  const depsTail = sub.depsTail;
  let toRemove = depsTail !== undefined ? depsTail.nextDep : sub.deps;
  while (toRemove !== undefined) {
    toRemove = unlink(toRemove, sub);
  }
  sub.flags &= ~ReactiveFlags.RecursedCheck;
}

function updateSignal<T>(s: SignalNode<T>): boolean {
  s.flags = ReactiveFlags.Mutable;
  const prev = s.currentValue;
  const next = s.pendingValue;
  s.currentValue = next;
  return !Object.is(prev, next);
}

function updateComputed<T>(c: ComputedNode<T>): boolean {
  const prevSub = activeSub;
  activeSub = c;
  startTracking(c);
  try {
    const oldValue = c.value;
    const newValue = c.getter(oldValue);
    if (!Object.is(oldValue, newValue)) {
      c.value = newValue;
      return true;
    }
    return false;
  } finally {
    activeSub = prevSub;
    endTracking(c);
  }
}

function isValidLink(checkLink: Link, sub: ReactiveNode): boolean {
  let l = sub.depsTail;
  while (l !== undefined) {
    if (l === checkLink) {
      return true;
    }
    l = l.prevDep;
  }
  return false;
}

function checkDirty(l: Link, sub: ReactiveNode): boolean {
  let stack: Stack<Link> | undefined;
  let checkDepth = 0;
  let dirty = false;

  top: while (true) {
    const dep = l.dep;
    const flags = dep.flags;

    if (sub.flags & ReactiveFlags.Dirty) {
      dirty = true;
    } else if ((flags & (ReactiveFlags.Mutable | ReactiveFlags.Dirty)) === (ReactiveFlags.Mutable | ReactiveFlags.Dirty)) {
      if (isComputedNode(dep) ? updateComputed(dep) : updateSignal(dep as SignalNode<unknown>)) {
        const subs = dep.subs;
        if (subs !== undefined && subs.nextSub !== undefined) {
          shallowPropagate(subs);
        }
        dirty = true;
      }
    } else if ((flags & (ReactiveFlags.Mutable | ReactiveFlags.Pending)) === (ReactiveFlags.Mutable | ReactiveFlags.Pending)) {
      if (l.nextSub !== undefined || l.prevSub !== undefined) {
        stack = { value: l, prev: stack };
      }
      l = dep.deps!;
      sub = dep;
      ++checkDepth;
      continue;
    }

    if (!dirty) {
      const nextDep = l.nextDep;
      if (nextDep !== undefined) {
        l = nextDep;
        continue;
      }
    }

    while (checkDepth > 0) {
      --checkDepth;
      const firstSub = sub.subs!;
      const hasMultipleSubs = firstSub.nextSub !== undefined;
      if (hasMultipleSubs) {
        l = stack!.value;
        stack = stack!.prev;
      } else {
        l = firstSub;
      }

      if (dirty) {
        if (isComputedNode(sub) ? updateComputed(sub) : updateSignal(sub as SignalNode<unknown>)) {
          if (hasMultipleSubs) {
            shallowPropagate(sub.subs!);
          }
          sub = l.sub;
          continue;
        }
        dirty = false;
      } else {
        sub.flags &= ~ReactiveFlags.Pending;
      }

      sub = l.sub;
      const nextDep = l.nextDep;
      if (nextDep !== undefined) {
        l = nextDep;
        continue top;
      }
    }

    return dirty;
  }
}

function shallowPropagate(l: Link): void {
  let curr: Link | undefined = l;
  do {
    const sub = curr.sub;
    const flags = sub.flags;
    if ((flags & (ReactiveFlags.Pending | ReactiveFlags.Dirty)) === ReactiveFlags.Pending) {
      sub.flags = flags | ReactiveFlags.Dirty;
      if ((flags & (ReactiveFlags.Watching | ReactiveFlags.RecursedCheck)) === ReactiveFlags.Watching) {
        queuedEffects[queuedLength++] = sub as EffectNode;
      }
    }
    curr = curr.nextSub;
  } while (curr !== undefined);
}

function propagate(l: Link): void {
  let next = l.nextSub;
  let stack: Stack<Link | undefined> | undefined;
  let curr: Link = l;

  top: do {
    const sub = curr.sub;
    let flags = sub.flags;

    if (
      !(
        flags &
        (ReactiveFlags.RecursedCheck | ReactiveFlags.Recursed | ReactiveFlags.Dirty | ReactiveFlags.Pending)
      )
    ) {
      sub.flags = flags | ReactiveFlags.Pending;
    } else if (!(flags & (ReactiveFlags.RecursedCheck | ReactiveFlags.Recursed))) {
      flags = ReactiveFlags.None;
    } else if (!(flags & ReactiveFlags.RecursedCheck)) {
      sub.flags = (flags & ~ReactiveFlags.Recursed) | ReactiveFlags.Pending;
    } else if (!(flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)) && isValidLink(curr, sub)) {
      sub.flags = flags | ReactiveFlags.Recursed | ReactiveFlags.Pending;
      flags &= ReactiveFlags.Mutable;
    } else {
      flags = ReactiveFlags.None;
    }

    if (flags & ReactiveFlags.Watching) {
      queuedEffects[queuedLength++] = sub as EffectNode;
    }

    if (flags & ReactiveFlags.Mutable) {
      const subSubs = sub.subs;
      if (subSubs !== undefined) {
        const nextSub = (curr = subSubs).nextSub;
        if (nextSub !== undefined) {
          stack = { value: next, prev: stack };
          next = nextSub;
        }
        continue;
      }
    }

    if ((curr = next!) !== undefined) {
      next = curr.nextSub;
      continue;
    }

    while (stack !== undefined) {
      curr = stack.value!;
      stack = stack.prev;
      if (curr !== undefined) {
        next = curr.nextSub;
        continue top;
      }
    }

    break;
  } while (true);
}

function runEffectCleanups(e: EffectNode): void {
  const cleanups = e.cleanups;
  if (cleanups !== undefined) {
    e.cleanups = undefined;
    for (let i = cleanups.length - 1; i >= 0; i--) {
      cleanups[i]!();
    }
  }
}

function disposeEffectNode(e: EffectNode): void {
  if (e.flags === ReactiveFlags.None) return;
  e.flags = ReactiveFlags.None;
  purgeDeps(e);
  runEffectCleanups(e);
}

function runEffect(e: EffectNode): void {
  const flags = e.flags;
  if (flags & ReactiveFlags.Dirty || (flags & ReactiveFlags.Pending && checkDirty(e.deps!, e))) {
    runEffectCleanups(e);
    const prevSub = activeSub;
    activeSub = e;
    startTracking(e);
    const cleanups: (() => void)[] = [];
    const onCleanup = (cb: () => void) => {
      cleanups.push(cb);
    };
    try {
      const ret = e.fn(onCleanup);
      if (typeof ret === 'function') {
        cleanups.push(ret);
      }
    } finally {
      activeSub = prevSub;
      endTracking(e);
      if (e.flags === ReactiveFlags.None) {
        // Disposed synchronously during its own run
        for (let i = cleanups.length - 1; i >= 0; i--) {
          cleanups[i]!();
        }
      } else if (cleanups.length > 0) {
        e.cleanups = cleanups;
      }
    }
  } else {
    e.flags &= ~ReactiveFlags.Pending;
  }
}

function flush(): void {
  while (notifyIndex < queuedLength) {
    const e = queuedEffects[notifyIndex];
    queuedEffects[notifyIndex++] = undefined;
    if (e !== undefined && e.flags & ReactiveFlags.Watching) {
      runEffect(e);
    }
  }
  notifyIndex = 0;
  queuedLength = 0;
}

// --- Internal Node Primitives (used directly by interpreter hot path) ---

export function createSignalNode<T>(initialValue: T): SignalNode<T> {
  return {
    currentValue: initialValue,
    pendingValue: initialValue,
    subs: undefined,
    subsTail: undefined,
    deps: undefined,
    depsTail: undefined,
    flags: ReactiveFlags.Mutable,
  };
}

export function readSignalNode<T>(node: SignalNode<T>): T {
  if (node.flags & ReactiveFlags.Dirty) {
    if (updateSignal(node)) {
      const subs = node.subs;
      if (subs !== undefined) {
        shallowPropagate(subs);
      }
    }
  }
  let sub = activeSub;
  while (sub !== undefined) {
    if (sub.flags & (ReactiveFlags.Mutable | ReactiveFlags.Watching)) {
      link(node, sub, cycle);
      break;
    }
    sub = sub.subs?.sub;
  }
  return node.pendingValue;
}

export function peekSignalNode<T>(node: SignalNode<T>): T {
  return node.pendingValue;
}

export function writeSignalNode<T>(node: SignalNode<T>, nextValue: T): boolean {
  if (Object.is(node.pendingValue, nextValue)) {
    return false;
  }
  node.pendingValue = nextValue;
  node.flags = ReactiveFlags.Mutable | ReactiveFlags.Dirty;
  const subs = node.subs;
  if (subs !== undefined) {
    propagate(subs);
    if (batchDepth === 0) {
      flush();
    }
  }
  return true;
}

function readComputedNode<T>(node: ComputedNode<T>): T {
  const flags = node.flags;
  if (
    flags & ReactiveFlags.Dirty ||
    (flags & ReactiveFlags.Pending &&
      (checkDirty(node.deps!, node) || ((node.flags = flags & ~ReactiveFlags.Pending), false)))
  ) {
    if (updateComputed(node)) {
      const subs = node.subs;
      if (subs !== undefined) {
        shallowPropagate(subs);
      }
    }
  }
  if (activeSub !== undefined) {
    link(node, activeSub, cycle);
  }
  return node.value!;
}

function peekComputedNode<T>(node: ComputedNode<T>): T {
  const prev = activeSub;
  activeSub = undefined;
  try {
    return readComputedNode(node);
  } finally {
    activeSub = prev;
  }
}

export function wrapReadonlySignal<T>(node: SignalNode<T>): ReadonlySignal<T> {
  const fn = (() => readSignalNode(node)) as ReadonlySignal<T>;
  Object.defineProperty(fn, 'value', {
    get() {
      return readSignalNode(node);
    },
    enumerable: true,
  });
  Object.defineProperty(fn, 'peek', {
    value: () => node.pendingValue,
    enumerable: true,
  });
  Object.defineProperty(fn, SIGNAL_SYMBOL, { value: true });
  return fn;
}

// --- Public Signal API ---

export function signal<T>(initialValue: T): WritableSignal<T>;
export function signal<T = undefined>(): WritableSignal<T | undefined>;
export function signal<T>(initialValue?: T): WritableSignal<T> {
  const node = createSignalNode(initialValue as T);
  const fn = function (this: unknown, ...args: [T] | []): T | void {
    if (args.length > 0) {
      writeSignalNode(node, args[0] as T);
      return;
    }
    return readSignalNode(node);
  } as WritableSignal<T>;

  Object.defineProperties(fn, {
    value: {
      get() {
        return readSignalNode(node);
      },
      set(next: T) {
        writeSignalNode(node, next);
      },
      enumerable: true,
    },
    peek: {
      value: () => node.pendingValue,
      enumerable: true,
    },
    set: {
      value: (next: T) => {
        writeSignalNode(node, next);
      },
      enumerable: true,
    },
    update: {
      value: (updater: (prev: T) => T) => {
        writeSignalNode(node, updater(node.pendingValue));
      },
      enumerable: true,
    },
    [SIGNAL_SYMBOL]: {
      value: true,
    },
  });

  return fn;
}

export function computed<T>(getter: (prev?: T) => T): ReadonlySignal<T> {
  const node: ComputedNode<T> = {
    value: undefined,
    subs: undefined,
    subsTail: undefined,
    deps: undefined,
    depsTail: undefined,
    flags: ReactiveFlags.Mutable | ReactiveFlags.Dirty,
    getter,
  };

  const fn = (() => readComputedNode(node)) as ReadonlySignal<T>;
  Object.defineProperties(fn, {
    value: {
      get() {
        return readComputedNode(node);
      },
      enumerable: true,
    },
    peek: {
      value: () => peekComputedNode(node),
      enumerable: true,
    },
    [SIGNAL_SYMBOL]: {
      value: true,
    },
  });

  return fn;
}

export function effect(
  fn: (onCleanup: (cb: () => void) => void) => void | (() => void),
): () => void {
  const node: EffectNode = {
    fn,
    cleanups: undefined,
    subs: undefined,
    subsTail: undefined,
    deps: undefined,
    depsTail: undefined,
    flags: ReactiveFlags.Watching | ReactiveFlags.Dirty,
  };

  const prevSub = activeSub;
  activeSub = node;
  try {
    runEffect(node);
  } finally {
    activeSub = prevSub;
  }

  return () => {
    disposeEffectNode(node);
  };
}

export function batch<T>(fn: () => T): T {
  ++batchDepth;
  try {
    return fn();
  } finally {
    if (--batchDepth === 0) {
      flush();
    }
  }
}

export function untrack<T>(fn: () => T): T {
  const prevSub = activeSub;
  activeSub = undefined;
  try {
    return fn();
  } finally {
    activeSub = prevSub;
  }
}

export function isSignal(value: unknown): value is ReadonlySignal<unknown> {
  return (
    typeof value === 'function' &&
    Boolean((value as unknown as Record<symbol, unknown>)[SIGNAL_SYMBOL])
  );
}

