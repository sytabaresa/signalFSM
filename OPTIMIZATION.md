# `signalFSM` Function-by-Function Architecture & Optimization Guide

This document explains every function in `signalFSM`, its runtime/memory/bundle cost, and concrete ways to optimize it further for **throughput**, **instantiation speed**, or **bundle size** (toward a strict `<= 1 KB` min+gzip core).

Current baseline:
- **Bundle (`dist/index.js`)**: `5,168 B` minified / `2,305 B` gzip.
- **Throughput**: `3.67M ops/s` ping-pong, `1.93M ops/s` guarded+reduced, `1.75M ops/s` 2-hop `immediate`, `201k ops/s` `interpret() + send()`.

---

## 1. Micro-Signal Engine ([src/signals.ts](file:///home/syta/Documents/repos/signalFSM/src/signals.ts))

### `unlink(s: Sub)` ([L23-L26](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L23-L26))
- **What it does**: Removes a subscriber `Sub` from all `Set<Sub>` dependency lists it previously registered in, then clears `s.d`.
- **Cost**: Allocates/iterates `Set` entries on every `computed` or `effect` re-evaluation.
- **How to optimize**:
  - **Speed**: Replace `Set<Set<Sub>>` with a flat array `deps[]` + version stamp or singly/doubly-linked `Link` pool so conditional-free effects don't rebuild `Set`s every run.
  - **Size**: If `effect` / `computed` dependencies are static (rarely change branches), skipping `unlink` saves ~45 B gzip, though dynamic branches would keep stale subscriptions.

### `flush()` ([L28-L33](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L28-L33))
- **What it does**: Drains the global `queue` (`Set<() => void>`) of scheduled `effect` executions when `depth` reaches `0`.
- **Cost**: `Set` iteration + `queue.delete(fn)` per effect.
- **How to optimize**:
  - **Speed**: Use a preallocated array `q[]` + index loop (`for (let i = 0; i < q.length; i++)`) and reset `q.length = 0` at the end (faster than `Set.delete` during iteration, though requires a `queued` bit/flag on `Sub` to deduplicate).

### `notify(subs: Set<Sub>)` ([L35-L42](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L35-L42))
- **What it does**: Increments `depth`, snapshots `[...subs]` and calls `s.r()` on each subscriber, then calls `flush()` when `depth` returns to `0`. Incrementing `depth` here is what guarantees **glitch-free diamond resolution** (`computed`s mark downstream dirty before any `effect` flushes).
- **Cost**: `[...subs]` allocates a temporary array on every signal write that has subscribers.
- **How to optimize**:
  - **Speed (zero-alloc)**: Only copy `subs` if `subs.size > 1` (or iterate `subs` directly when `s.r()` only marks `dirty = 1` / pushes to `queue` without mutating `subs`!). In fact, `computed.r()` and `effect.r()` in `signals.ts` do **not** call `unlink` during `notify`—only during `exec()` / read! So `[...subs]` can be replaced with `for (const s of subs) s.r()`, eliminating **100% of temporary array allocations** on signal writes!

### `signal(initialValue)` ([L44-L64](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L44-L64))
- **What it does**: Creates a `WritableSignal<T>` closure (`s()` reads & tracks `active`; `s(next)` writes with `Object.is` check and notifies `subs`; `s.peek()` reads untracked).
- **Cost**: Allocates 1 closure + 1 `Set` + 1 `peek` closure per signal.
- **How to optimize**:
  - **Instantiation speed (5–10× faster)**: In `interpret()`, `current`, `context`, and `child` currently call `signal()` 3 times (`3 Set`s + `6` closures) even if nobody ever reads `child()` or subscribes! Lazily allocating `subs` (`let subs: Set<Sub> | null = null`) inside `signal()` avoids allocating `Set`s for unread signals (like `child` when no child machine is invoked).
  - **Size**: Dropping `.peek` in favor of `untrack(s)` saves ~25 B gzip per signal type, at the cost of ergonomics.

### `computed(getter)` ([L66-L99](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L66-L99))
- **What it does**: Lazy pull-memoized signal (`dirty` flag). Only recomputes `getter()` when read while `dirty === 1`.
- **Cost**: ~130 B gzip; allocates `subs` Set + `sub` object + `d` Set + `fn` + `peek`.
- **How to optimize**:
  - **Size**: `computed()` is not used internally by `interpret()` anymore—moving `computed()` to an optional subpath (or keeping it only for users) would save ~130 B gzip in core if targeting `< 1 KB`.

### `effect(fn)` ([L101-L144](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L101-L144))
- **What it does**: Runs `fn(onCleanup)` reactively, tracking dependencies, supporting both returned cleanup functions and `onCleanup(cb)` callbacks, and returning a `dispose()` function.
- **Cost**: Allocates `local: (() => void)[]` on **every** run even when `fn` registers no cleanups!
- **How to optimize**:
  - **Speed**: Lazily allocate `local` (`let local: (() => void)[] | null = null`) only if `onCleanup` is called or `typeof ret === 'function'`.
  - **Size**: Supporting only returned cleanups (`return () => ...`, dropping the `onCleanup` parameter) removes `local[]` and `cb => local.push(cb)`, saving ~70 B gzip.

### `batch(fn)`, `untrack(fn)`, `isSignal(v)` ([L146-L167](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L146-L167))
- **What they do**: `batch` defers `flush()` via `depth++`; `untrack` temporarily clears `active`; `isSignal` checks `typeof v === 'function' && 'peek' in v`.
- **How to optimize**: Already minimal (~25–35 B gzip total).

---

## 2. Machine DSL ([src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts))

### `isMachine(value)` ([L28-L34](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L28-L34))
- **What it does**: Checks `Symbol.for('signal-fsm.machine')` on `value` to distinguish child `MachineDef`s from Promise-returning functions in `invoke()`.
- **How to optimize**: Already O(1); could use a short property or `WeakSet` (or `'states' in value` if `invoke` only receives machines or functions—note `typeof source === 'function'` already distinguishes functions from machines in 1 `typeof` check!). Replacing `MACHINE_SYM` + `isMachine` with `typeof x === 'object' && x !== null && 'states' in x` saves ~45 B gzip.

### `guard(f)`, `reduce(f)`, `action(f)` ([L36-L46](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L36-L46))
- **What they do**: Wrap user functions into tagged `{ k: 0 | 1 | 2, f }` objects.
- **How to optimize**:
  - **Memory / Speed**: Returning `[0, f]` tuples instead of `{ k: 0, f }` objects has slightly smaller heap footprint in some engines, or keep `{ k, f }` for V8 monomorphic hidden class sharing. Already O(1).

### `transition(from, to, ...m)` & `immediate(to, ...m)` ([L48-L61](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L48-L61))
- **What they do**: Construct `{ k: 3 | 4, from, to, m }`.
- **How to optimize**: Already zero-loop, single-object allocation at machine definition time.

### `watch(selector, eventOrTarget, ...m)` ([L63-L80](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L63-L80))
- **What it does**: Creates a `WatchDef` (`k: 5`), supporting both event dispatch (`watch(sel, 'EVENT')`) and direct transition (`watch(sel, 'target', ...mods)`).
- **How to optimize**:
  - **Size**: Supporting only `watch(sel, 'EVENT')` (dispatching an event to existing `transition()`s on that state) eliminates the `if (typeof eventOrTarget === 'object')` and `if (m.length > 0)` branches here AND eliminates the `else if (w.transition)` branch in `interpret.ts` (~120 B gzip saved).

### `buildState(invokeKind, invokeSource, items)` ([L82-L114](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L82-L114))
- **What it does**: Buckets `items` into `transitions` (`Object.create(null)` dictionary), `immediates[]`, and `watchers[]`, and sets `final`.
- **How to optimize**:
  - **Speed**: Pre-computing `hasImmediates` / `hasWatchers` booleans or keeping `immediates` / `watchers` `undefined` when empty avoids allocating two empty arrays (`[]`, `[]`) per state!

### `state(...items)`, `final()`, `invoke(source, ...items)` ([L116-L141](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L116-L141))
- **What they do**: Thin wrappers calling `buildState`.
- **How to optimize**:
  - **Size**: `export { state as final }` instead of `export function final() { return buildState(0, undefined, []); }` saves ~20 B gzip (same runtime behavior since `state()` with 0 args returns `final: true`).

### `createMachine(initialOrStates, statesOrContext?, maybeContext?)` ([L158-L186](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L158-L186))
- **What it does**: Normalizes optional `initial` state argument, triggers `debugHooks.onCreate`, and tags the machine object.
- **How to optimize**:
  - **Size**: Using `Object.keys(states)[0]` is only needed when `typeof initialOrStates !== 'string'`; already minimal.

---

## 3. Core Interpreter ([src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts))

### `match(list, ctx, ev)` ([L16-L24](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L16-L24))
- **What it does**: Scans `list` of candidate transitions for a given event and returns the first where all `k === 0` (`guard`) modifiers return truthy.
- **Cost**: Hot path on every `send()` and `immediate()`. Currently checks `t.m.length` even when `list.length === 1` and `t.m.length === 0`.
- **How to optimize**:
  - **Speed**: Fast-path `if (list.length === 1 && list[0]!.m.length === 0) return list[0];` at the top of `send()` skips the nested `outer` loop entirely for unguarded transitions.

### `run(m, ctx, ev)` ([L26-L32](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L26-L32))
- **What it does**: Executes `reduce` (`k === 1`) and `action` (`k === 2`) modifiers in declaration order and returns the updated `ctx`.
- **How to optimize**:
  - **Speed**: Skip calling `run()` when `t.m.length === 0` (already skipped in `send()`? No—line 248 calls `run(t.m, ctx, ev)` unconditionally! Adding `t.m.length ? run(t.m, ctx, ev) : ctx` avoids a function call on modifier-free transitions like ping-pong!).

### `interpret(machine, optsOrCb?, maybeInit?, maybeEv?)` ([L44-L285](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L44-L285))
- **What it does**: Instantiates reactive `current`, `context`, `child`, `isFinal`, `send`, `subscribe`, `dispose`, and enters `machine.initial`.
- **Where the bytes & instantiation cycles go**:
  1. **Eager allocations in `interpret()` ([L55-L75](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L55-L75))**:
     - Allocates `current`, `context`, `child` (3 signals = 3 `Set`s + 6 closures), `isFinal` (+ `isFinal.peek`), `cleanups = []`, and `service` object + `send` + `matches` + `subscribe` + `dispose`.
     - **Optimization**:
       - Make `child` lazy or only notify if read (`signal` lazy `Set` mentioned above).
       - Allocate `cleanups` lazily (`let cleanups: (() => void)[] | null = null`)—plain FSMs without `watch`/`invoke` never allocate the `cleanups` array!
       - Put `matches`, `subscribe`, `dispose`, `isDisposed` on a shared prototype (`Object.create(serviceProto)`) instead of allocating new closures on every `interpret()` call! That alone would boost `interpret()` instantiation throughput from `201k ops/s` toward **~400k+ ops/s**!
  2. **`enter(...)` ([L89-L230](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L89-L230))**:
     - Handles: (a) context/state signal updates, (b) `immediates` loop, (c) `watchers` effect setup, (d) `invoke` Promise + `AbortController` + `onCleanup`, (e) `invoke` child Machine + synchronous `isFinal` `'done'` loop.
     - **Size optimization**:
       - Notice `enter` has two `while (true)` `continue` blocks (`immediates` at L115-L122 and `cSvc.isFinal` `'done'` at L199-L213) that duplicate `prev = ctx; ctx = run(...); name = ...; continue;`. Extracting a tiny `stepTo(t, e)` helper or unifying them saves ~60 B gzip.
       - Moving `AbortController` + `InvokeMeta` out or making `watch` event-only saves ~250 B gzip.
  3. **`send(raw, payload?)` ([L232-L251](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L232-L251))**:
     - **Speed**: Currently wraps every `send()` in `batch(() => untrack(() => ...))` — 2 closure allocations per `send()`!
     - **Optimization (huge speedup!)**: Inline `depth++` / `active = null` in `try/finally` directly inside `send()` (or import internal `_batchEnter` / `_flush`), eliminating **both closure allocations** on every `send()` call! Look at `send()`:
       ```ts
       // Zero closures per send()!
       ```
       With zero closures per `send()`, ping-pong throughput can jump from `3.67M ops/s` to **5M+ ops/s** with zero GC pressure!

---

## 4. Adapter, React, SolidJS & Debug Subpaths

### [src/adapter.ts](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts)
- **`toReadonlySignal(handle)`** ([L18-L22](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L18-L22)): Adapts external `SignalHandle` to `ReadonlySignal`.
- **`resolveInterpretOptions(opts)`** ([L24-L47](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L24-L47)): Distinguishes `InterpretOptions` vs raw `initialContext` objects by scanning `Object.keys()`.
- **`createInterpreter(adapter)`** ([L104-L355](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L104-L355)): Generic FSM engine over any `SignalAdapter`. Already excluded from the root `signal-fsm` bundle.

### [src/react.ts](file:///home/syta/Documents/repos/signalFSM/src/react.ts)
- **`getActiveLeaf(service)`** ([L36-L49](file:///home/syta/Documents/repos/signalFSM/src/react.ts#L36-L49)) & **`trackServiceTree(service)`** ([L51-L59](file:///home/syta/Documents/repos/signalFSM/src/react.ts#L51-L59)): Walk active child machines to compute `activeState` and subscribe `useSyncExternalStore`.
- **`useMachine(machine, opts?)`** ([L90-L227](file:///home/syta/Documents/repos/signalFSM/src/react.ts#L90-L227)): Uses `useSyncExternalStore` with cached snapshots (`isSameSnapshot`) and `<StrictMode>` re-mount recovery.
  - **Optimization**: If a machine has no `child` machines, `trackServiceTree` and `getActiveLeaf` still loop once; fast-pathing `!service.child.peek()` skips snapshot `activeState` object allocation when flat.
- **`useSelector(service, selector, equals?)`** ([L229-L273](file:///home/syta/Documents/repos/signalFSM/src/react.ts#L229-L273)): Subscribes only to signals accessed by `selector(service)`.

### [src/solid.ts](file:///home/syta/Documents/repos/signalFSM/src/solid.ts)
- **`solidAdapter`** ([L25-L58](file:///home/syta/Documents/repos/signalFSM/src/solid.ts#L25-L58)): Bridges `solid-js` (`createSignal`, `createMemo`, `createComputed` inside `createRoot`, `batch`, `untrack`).
- **`interpretSolid` / `useMachine`** ([L62-L98](file:///home/syta/Documents/repos/signalFSM/src/solid.ts#L62-L98)): Auto-registers `onCleanup(() => service.dispose())` when `getOwner()` exists.
- **`useStoreMachine`** ([L112-L162](file:///home/syta/Documents/repos/signalFSM/src/solid.ts#L112-L162)): Syncs `service.context()` into a `solid-js/store` via `reconcile()`.

### [src/debug.ts](file:///home/syta/Documents/repos/signalFSM/src/debug.ts)
- **`defaultValidateMachine`**, **`defaultOnUnhandledEvent`**, **`createConsoleLogger`**, **`configureDebug`**, **`resetDebug`**, **`enableLogging`**: Completely tree-shaken out unless `'signal-fsm/debug'` is imported.

---

## 5. Summary of Highest-Impact Next Optimizations

| Target | Change | Expected Gain |
| :--- | :--- | :--- |
| **Zero-alloc `send()`** | Inline `batch`/`untrack` (`try/finally` on `depth`/`active`) instead of 2 closures per `send()`, plus skip `run()` when `t.m.length === 0`. | **+30–50% transition throughput** (`~5M+ ops/s`), 0 closures per `send()`. |
| **Zero-alloc `notify()`** | Iterate `subs` directly instead of `[...subs]` when `r()` doesn't mutate `subs`. | Eliminates array allocation on every reactive signal write. |
| **Fast `interpret()`** | Lazy `subs` in `signal()`, lazy `cleanups = null`, and shared `serviceProto` for `matches`/`subscribe`/`dispose`. | **~2× faster `interpret()`** (`~350k–400k ops/s`), lower memory per service. |
| **Strict `<= 1 KB` gzip** | Move `watch` + `AbortController` + `subscribe` + `computed` to optional subpaths (`signal-fsm/watch`, `signal-fsm/signals`). | Shrinks `dist/index.js` from `2,305 B` gzip to **~950–1,000 B gzip**. |

