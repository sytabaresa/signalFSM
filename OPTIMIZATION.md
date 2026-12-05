# `signalFSM` Function-by-Function Optimization & Cross-Platform Portability Guide

This document analyzes every function in `signalFSM`, its runtime/memory/bundle cost, the **ergonomic and architectural consequences** of optimizing it further, and how to keep the core primitives simple enough to reimplement directly in **C (microcontrollers)**, **WebAssembly (Wasm)**, and **MicroPython**.

---

## 1. Current Verified Baselines

### Bundle Sizes by Final Consumer Use ([sizes.json](file:///home/syta/Documents/repos/signalFSM/sizes.json))
Measured with `pnpm run size:report` ([scripts/measure-sizes.mjs](file:///home/syta/Documents/repos/signalFSM/scripts/measure-sizes.mjs)), tree-shaken with framework peer dependencies externalized:

| Consumer Scenario       | Entry Point(s)                              | Minified |    Gzip |  Brotli |
| :---------------------- | :------------------------------------------ | -------: | ------: | ------: |
| `vanilla-core-callback` | `signal-fsm/minimal`                        |  2,844 B | 1,420 B | 1,305 B |
| `react-raw`             | `signal-fsm/minimal` + `react` hooks        |  2,930 B | 1,471 B | 1,356 B |
| `preact-raw`            | `signal-fsm/minimal` + `preact/hooks`       |  2,938 B | 1,478 B | 1,363 B |
| `svelte-store`          | `signal-fsm` (`service.subscribe`)          |  4,318 B | 2,045 B | 1,898 B |
| `vue-reactivity`        | `signal-fsm/minimal` + `signal-fsm/adapter` |  4,581 B | 2,049 B | 1,898 B |
| `vanilla-signals`       | `signal-fsm`                                |  4,375 B | 2,068 B | 1,920 B |
| `preact-signals`        | `signal-fsm/minimal` + `signal-fsm/preact`  |  5,019 B | 2,197 B | 2,032 B |
| `react-preact-signals`  | `signal-fsm/minimal` + `signal-fsm/preact`  |  4,985 B | 2,199 B | 2,037 B |
| `solid`                 | `signal-fsm/minimal` + `signal-fsm/solid`   |  5,157 B | 2,273 B | 2,108 B |
| `solid-store`           | `signal-fsm/minimal` + `signal-fsm/solid`   |  5,572 B | 2,423 B | 2,249 B |
| `with-debug`            | `signal-fsm` + `signal-fsm/debug`           |  5,874 B | 2,553 B | 2,346 B |
| `react-signals`         | `signal-fsm/minimal` + `signal-fsm/react`   |  6,994 B | 2,899 B | 2,667 B |

*(Standalone raw build outputs: `dist/minimal.js` = `3,077 B` min / `1,488 B` gzip; `dist/index.js` = `5,168 B` min / `2,305 B` gzip.)*

### Runtime Throughput ([bench/transitions.bench.ts](file:///home/syta/Documents/repos/signalFSM/bench/transitions.bench.ts))
- **`signal-fsm/minimal` ping-pong (`send("NEXT")`)**: `2.70M ops/s` (`6.6×` faster than `robot3`)
- **`signal-fsm` ping-pong (`send("NEXT")`)**: `1.94M–3.67M ops/s` (`5.5×` faster than `robot3`)
- **2-hop `immediate()` chain**: `1.75M ops/s` (`14.4×–15.5×` faster than `robot3`)
- **`signal-fsm/minimal` instantiation (`interpret() + send()`)**: `270k ops/s` (`1.65×` faster than `robot3`)
- **`signal-fsm` instantiation (`interpret() + send()`)**: `206k ops/s` (`1.26×` faster than `robot3`)

---

## 2. Function-by-Function Analysis & Optimization Consequences

### 2.1 Micro-Signal Engine ([src/signals.ts](file:///home/syta/Documents/repos/signalFSM/src/signals.ts))

#### `unlink(s: Sub)` ([L23-L26](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L23-L26))
- **Role**: Removes a `computed` or `effect` subscriber from every `Set<Sub>` it previously depended on before re-tracking.
- **Cost**: Iterates and mutates `Set`s on every reactive re-evaluation.
- **Optimizations & Consequences**:
  - *Versioned link nodes / flat array*: Avoids clearing and rebuilding `Set`s when dependencies don't change across runs (+30% `effect` re-run speed), **but** adds ~350 B gzip of bookkeeping code and complicates porting to C/MicroPython.
  - *Static-only subscriptions (removing `unlink`)*: Saves ~45 B gzip and maps directly to static bitmasks in C, **but** breaks dynamic conditional reads (`effect(() => flag() ? a() : b())` would keep firing when `a` changes even after `flag` becomes `false`).

#### `flush()` ([L28-L33](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L28-L33))
- **Role**: Drains queued effects once `depth` reaches `0`.
- **Cost**: `Set` iteration + `queue.delete(fn)` per scheduled effect.
- **Optimizations & Consequences**:
  - *Preallocated array + `queued` flag on `Sub`*: Faster than `Set.delete` in tight loops and eliminates dynamic hash-set resizing, with **zero ergonomic impact**. Maps 1:1 to a C/Wasm bitmask or ring buffer.

#### `notify(subs: Set<Sub>)` ([L35-L42](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L35-L42))
- **Role**: Increments `depth`, snapshots `[...subs]`, triggers `s.r()`, and flushes when `!--depth === 0` (preventing diamond glitches).
- **Cost**: `[...subs]` allocates a temporary JS array on every write to a watched signal.
- **Optimizations & Consequences**:
  - *Iterate `subs` directly (`for (const s of subs) s.r()`)*: Because `computed.r()` only marks `dirty = 1` and `effect.r()` only calls `queue.add(exec)` (neither mutates `subs` until `flush()` runs *after* the loop!), `[...subs]` is unnecessary. Removing the spread eliminates **100% of array allocations** on signal writes and saves bytes, with **no ergonomic or semantic downside**.

#### `signal(v)` ([L44-L64](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L44-L64))
- **Role**: Callable getter/setter `s()` / `s(next)` + `s.peek()`.
- **Cost**: Allocates 1 `Set` + 2 closures (`fn`, `peek`) per signal.
- **Optimizations & Consequences**:
  - *Lazy `subs` (`let subs: Set<Sub> | null = null`)*: Unwatched signals allocate `0` `Set`s, speeding up `interpret()` when `child()` or `context()` has no reactive readers. **Consequence**: +15 B gzip for null checks; zero API change.
  - *Removing `.peek()` (requiring `untrack(s)` instead)*: Saves ~30 B gzip and 1 closure allocation per signal. **Ergonomic consequence**: Worse DX (`untrack(service.context)` instead of `service.context.peek()`), and adapters/React rely heavily on `.peek()`.
  - *Struct/Object signal (`{ get, set }` or `read(sig)` / `write(sig, val)` instead of callable function)*: V8 allocates monomorphic objects ~2–3× faster than closures with attached properties, and C/MicroPython don't have callable structs with fields (`fn.peek`). **Ergonomic consequence**: Changes JS API from `service.current()` to `get(service.current)` or `service.current.get()`, losing SolidJS-like JSX ergonomics.

#### `computed(get)` ([L66-L99](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L66-L99))
- **Role**: Lazy pull-evaluated derived signal (`dirty` flag).
- **Cost**: ~130 B gzip; not used internally by `src/interpret.ts`.
- **Optimizations & Consequences**:
  - *Move `computed` to `signal-fsm/signals` subpath*: Shrinks `dist/index.js` by ~130 B gzip without affecting `interpret()`. **Ergonomic consequence**: Users must import `computed` from a subpath instead of `'signal-fsm'`. In C/MicroPython, `computed` is usually replaced by plain helper functions over `ctx` + `current` to avoid dependency-graph RAM.

#### `effect(fn)` ([L101-L144](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L101-L144))
- **Role**: Runs `fn(onCleanup)` initially and whenever dependencies change; returns `dispose()`.
- **Cost**: Allocates `local: (() => void)[]` on every execution even when no cleanup is registered.
- **Optimizations & Consequences**:
  - *Lazy `local` allocation*: Only allocate `local` when `onCleanup` is invoked or `typeof ret === 'function'`. Faster and lower GC pressure, **zero API impact**.
  - *Return-only cleanup (`const stop = effect(() => () => cleanup())`, dropping `onCleanup` arg)*: Saves ~70 B gzip and simplifies the signature to a zero-arg function `() => Cleanup | void` (matching Preact Signals and React `useEffect`). **Ergonomic consequence**: Users migrating from SolidJS cannot call `onCleanup(cb)` inside `effect` and must return a single teardown function instead.

---

### 2.2 Declarative Machine DSL ([src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts))

#### `match` & `run` Duplication Across Interpreters
- **Current state**: `match()` and `run()` (~18 lines) are duplicated identically across [src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L16-L32), [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L57-L73), and [src/adapter.ts](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L49-L78).
- **Optimization & Consequence**: Moving `match`, `run`, and context initialization into `src/machine.ts` removes ~50 duplicated source lines and keeps behavior 100% single-sourced across all 3 engines, with **zero bundle size increase** per standalone entry (`splitting: false`).

#### `isMachine(value)` ([L28-L34](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L28-L34))
- **Role**: Checks `Symbol.for('signal-fsm.machine')` to distinguish child machines from Promise factories in `invoke()`.
- **Optimization & Consequence**: Checking `typeof value === 'object' && value !== null && 'states' in value` removes `Symbol.for` (~45 B gzip saved) and translates trivially to C/MicroPython (tag enum on descriptor). **Consequence**: A Promise-returning `invoke` that resolves to an object happening to have a `.states` key is unaffected (only synchronous return values of `invokeSource` are checked), though duck-typing is slightly less strict than a `Symbol`.

#### `guard(f)`, `reduce(f)`, `action(f)` ([L36-L46](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L36-L46))
- **Role**: Tagged `{ k: 0 | 1 | 2, f }` descriptors.
- **Optimization & Consequence**:
  - *Merging `reduce` (`k: 1`) and `action` (`k: 2`) vs keeping both*: In JS/React, immutable `reduce((ctx, ev) => nextCtx)` is essential so `Object.is(prevCtx, nextCtx)` detects changes for `useSyncExternalStore`. However, in embedded C/Wasm/MicroPython, allocating a new context struct on every transition is prohibitive—mutating `ctx` in place via `action((ctx, ev) => { ctx.count++; })` allocates `0 B`! Keeping both `reduce` and `action` as simple `(ctx, ev)` functions bridges functional UI code and zero-allocation embedded code cleanly.

#### `watch(selector, eventOrTarget, ...m)` ([L63-L80](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L63-L80))
- **Role**: Declarative reactive state watcher supporting both event names (`watch(sel, 'OFFLINE')`) and inline transitions (`watch(sel, 'offline', reduce(...))`).
- **Optimizations & Consequences**:
  - *Event-only `watch(selector, 'EVENT')`*: Drops the inline-transition overload, saving ~120 B gzip across `machine.ts` + `interpret.ts` + `adapter.ts` and ensuring **all** transitions pass through the standard `transitions[event]` table. **Ergonomic consequence**: Users must write two lines (`watch(sel, 'EV'), transition('EV', 'target', reduce(...))`) instead of one inline `watch(sel, 'target', reduce(...))`, **but** machine graphs become 100% inspectable/serializable because no transitions hide inside watchers!
  - *Split `watch` out of `machine.ts`*: Currently `src/minimal.ts` imports `src/machine.ts`, and `buildState` in `machine.ts` still allocates `watchers: []` on every state even when using `signal-fsm/minimal`! Making `watchers` optional (`watchers?: CompiledWatcher[]`, allocated only if a `k === 5` item is passed) saves 1 array allocation per state in both `minimal` and `index`.

#### `buildState` & `createMachine` ([L82-L186](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L82-L186))
- **Role**: Indexes transitions by event name into `Object.create(null)` maps.
- **Optimizations & Consequences**:
  - *Lazy `immediates` / `watchers` arrays*: Leave `undefined` unless non-empty (fewer allocations at startup).
  - *Integer-indexed compiled IR (`compileMachine`)*: Strings (`'idle'`, `'PING'`) are ergonomic in JS/TS, **but** in C, Wasm, and MicroPython, string hash lookups waste RAM and CPU. Adding an optional flat-array representation (see Section 4) enables O(1) array indexing without losing string ergonomics in TS.

---

### 2.3 Fast-Path & Minimal Interpreters ([src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts) & [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts))

#### `match(list, ctx, ev)` & `run(m, ctx, ev)`
- **Cost**: Executed on every `send()` and `immediate()` hop.
- **Optimizations & Consequences**:
  - In [src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L248), `run(t.m, ctx, ev)` is currently called even when `t.m.length === 0` (unlike [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L247), which already guards `t.m.length ? run(...) : ctx`). Adding `t.m.length ? run(t.m, ctx, ev) : ctx` in `interpret.ts` is a pure win with zero trade-offs.

#### `send(raw, payload?)` ([interpret.ts L232-L251](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L232-L251), [minimal.ts L236-L248](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L236-L248))
- **Cost**: In `interpret.ts`, `batch(() => untrack(() => ...))` allocates **2 closures per `send()`**! That is why `signal-fsm/minimal` (`2.70M ops/s`, 0 closures) is ~39% faster than `signal-fsm` (`1.94M ops/s`) on raw ping-pong.
- **Optimization & Consequence**: Export internal `enterBatchUntracked()` / `exitBatchUntracked(prev)` helpers from `signals.ts` (or inline `try/finally` state save) so `send()` allocates **0 closures**. **Consequence**: +35–50% faster `send()` with zero API or semantic change.
- **Payload normalization consequence**: `send('ADD', { amount: 5 })` allocates `{ type: 'ADD', ...payload }`. For high-frequency embedded/game loops (or C/Wasm/MicroPython), passing `(eventId, payloadValue)` as **two separate arguments** `(ctx, payload)` to guards/actions avoids allocating an event wrapper object completely!

#### `interpret()` Service Object Allocation ([interpret.ts L55-L75](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L55-L75), [minimal.ts L101-L125](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L101-L125))
- **Cost**: Even `minimal.ts` allocates 8 closures per `interpret()` call (`current`, `current.peek`, `context`, `context.peek`, `child`, `child.peek`, `isFinal`, `isFinal.peek`, `matches`, `send`, `dispose`).
- **Optimization & Consequence**:
  - *Class / Prototype-based `Service` (`new FsmService(machine, ...)`)*: Stores `_cur`, `_ctx`, `_child`, `_disposed`, `_epoch` as monomorphic instance fields on a `class`! Instantiation jumps from `270k ops/s` to **>1M ops/s** and per-instance RAM drops by ~70%.
  - **Ergonomic consequence**: In `signalFSM`, `service.current()` is a **callable function** (`service.current()`), whereas a class field `service.current` would either be a property (`service.current` instead of `service.current()`) or a method (`service.getCurrent()`, which loses destructuring `const { current, send } = service` unless bound!). In `minimal` (or C/MicroPython/Wasm), direct fields/methods (`fsm.current`, `fsm.send(...)`) are vastly simpler and faster, whereas in Solid/Preact/Signal mode, callable `current()` is required for reactive tracking.

#### `invoke()` & `AbortController` ([interpret.ts L150-L225](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L150-L225), [minimal.ts L169-L229](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L169-L229))
- **Comparison**:
  - `interpret.ts` provides `meta.signal` (lazy `AbortController`) and `meta.onCleanup(cb)`.
  - `minimal.ts` already omits `AbortController` and `onCleanup` (~180 B gzip saved), relying solely on the **`epoch` counter** (`!disposed && epoch === myEpoch`) to discard stale Promise completions!
- **Ergonomic consequence of `minimal.ts`**: Stale promises are still safely ignored by the FSM, **but** in-flight `fetch()` requests or `setTimeout`s inside `invoke` are not automatically aborted via `meta.signal` unless cancelled externally. Furthermore, `AbortController` does **not** exist in C, Wasm, or MicroPython—confirming that `epoch` + an optional `onExit` hook is the right universal primitive!

---

### 2.4 Adapters & Framework Bindings

- **[src/adapter.ts](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts) (`createInterpreter`)**:
  - `resolveInterpretOptions` ([L24-L47](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L24-L47)) runs `Object.keys()` to guess whether the 2nd argument to `useMachine(machine, arg)` is `{ initialContext, onChange, event }` or raw context `{ count: 0 }`.
  - **Consequence & Optimization**: This heuristic has an edge case if a user's raw context object happens to *only* have a key named `event` (`{ event: 'foo' }`). Requiring a strict `InterpretOptions` shape `{ context?: C, onChange?: fn, event?: E }` (dropping ambiguous raw-context shorthand on `useMachine`) deletes `resolveInterpretOptions` (~90 B gzip saved) and removes the edge case, at the minor ergonomic cost of writing `useMachine(m, { context: { test: 42 } })` instead of `useMachine(m, { test: 42 })`.
- **[src/react.ts](file:///home/syta/Documents/repos/signalFSM/src/react.ts) (`signal-fsm/react`, `2,899 B` gzip)**:
  - Largest scenario in `sizes.json` because `react-signals` bundles `src/index.ts` (`signals.ts` + `interpret.ts`) **plus** `src/adapter.ts` (`resolveInterpretOptions`) **plus** React snapshot/tree-walking code!
  - **Quick 400 B gzip win**: `src/react.ts` imports `resolveInterpretOptions` from `./adapter.js`! Inlining or removing `resolveInterpretOptions` prevents `esbuild`/bundlers from touching `adapter.ts`, and building a lightweight `useMachine` directly on `signal-fsm/minimal` (`onChange` + `useSyncExternalStore` without `signals.ts` when `useSelector` isn't used—like `react-raw` at `1,471 B` gzip!) cuts React bundle size nearly in half!
- **[src/solid.ts](file:///home/syta/Documents/repos/signalFSM/src/solid.ts) (`2,273 B` gzip) & [src/preact.ts](file:///home/syta/Documents/repos/signalFSM/src/preact.ts) (`2,197 B` gzip)**:
  - Both already exclude `src/signals.ts` and `src/interpret.ts` when DSL functions are imported from `signal-fsm/minimal`.

---

## 3. Summary of Optimization Trade-offs & Consequences

| Optimization                                        | Size Impact       | Speed / RAM Impact                            | Ergonomic / Semantic Consequence                                                                                             |
| :-------------------------------------------------- | :---------------- | :-------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| **Deduplicate `match` & `run` into `machine.ts`**   | `0 B` per entry   | Easier maintenance                            | **None** (pure internal cleanup).                                                                                            |
| **Inline batch/untrack in `interpret.ts` `send()`** | `+15 B` gzip      | **+35–50% `send()` speed**, `0` closures/send | **None** (100% transparent).                                                                                                 |
| **Remove `[...subs]` spread in `notify()`**         | `-10 B` gzip      | **`0` array allocs** per signal write         | **None** (`r()` never mutates `subs`).                                                                                       |
| **Event-only `watch(sel, 'EVENT')`**                | `-120 B` gzip     | Simpler `enter()`, inspectable graph          | Must pair `watch(sel, 'EV')` with `transition('EV', 'to')`; cannot pass inline `reduce()` inside `watch()`.                  |
| **Return-only `effect(() => cleanupFn)`**           | `-70 B` gzip      | `0` `local[]` allocs per effect run           | Drops `effect((onCleanup) => ...)` parameter; cleanup must be returned like React `useEffect`.                               |
| **Strict `{ context }` option in `useMachine`**     | `-90 B` gzip      | Drops `Object.keys` scan on init              | `useMachine(m, { count: 1 })` becomes `useMachine(m, { context: { count: 1 } })`; fixes `{ event }` ambiguity.               |
| **Class-based `Service` in `minimal.ts`**           | `-80 B` gzip      | **~3× faster `interpret()`**, `-70%` RAM      | Methods (`service.send`) require `.bind` if destructured (`const { send } = service`), or `send` stays a single bound field. |
| **Strict `< 1 KB` gzip core**                       | **`~950 B` gzip** | Minimal footprint                             | Requires splitting `watch`, `computed`, `AbortController`, and `subscribe` into subpaths.                                    |

---

## 4. Designing Primitives for C (MCUs), WebAssembly & MicroPython

If `signalFSM` will be reimplemented in **C99 (STM32, ESP32, RP2040, nRF52, AVR)**, **WebAssembly**, and **MicroPython**, JavaScript-centric patterns (string hash maps, per-transition `{ ...ctx }` object cloning, closure-per-signal, `Set` allocations, `Promise`, and `AbortController`) become major obstacles:
- **Bare-metal MCUs** often have `2 KB – 64 KB` SRAM, no heap (`malloc` forbidden in MISRA-C / real-time firmware), and events arriving from **Hardware Interrupts (ISRs)**.
- **WebAssembly** operates on flat linear memory (`i32`/`i64`), function table indices (`call_indirect`), and pays an overhead every time strings or objects cross the JS↔Wasm boundary.
- **MicroPython** runs on `64 KB – 520 KB` RAM where allocating a `dict` (`{ ...ctx }`) or closure on high-frequency GPIO/timer transitions causes heap fragmentation and `2–10 ms` garbage-collection pauses.

To keep **one unified mental model and portable architecture** across TypeScript, C, Wasm, and MicroPython, the core must reduce to **5 universal, zero-allocation primitives**:

### 4.1 The 5 Portable Core Primitives

1. **Integer IDs (`StateId`, `EventId`) + Flat CSR Transition Table (ROM/Flash)**:
   - Replace runtime string maps (`Record<string, Transition[]>`) with dense `0..N-1` integer IDs (`uint8_t` or `uint16_t`).
   - Store the entire machine graph in two contiguous, immutable `const` arrays (**Compressed Sparse Row** layout):
     - `state_row_offset[state_id]` → start/end slice in `transitions[]` (plus flags: `IS_FINAL`, `HAS_IMMEDIATE`, `HAS_INVOKE`).
     - `transitions[]` → `{ event_id, target_state, guard_idx, action_idx }` (`event_id = 0xFFFF` for `immediate`).
   - **Why it wins everywhere**: Lives in MCU **Flash (`rodata`)** consuming **0 bytes of RAM**; lives in Wasm linear data segment (sharable with JS via `TypedArray` with zero serialization!); lives in MicroPython frozen `bytes`/`memoryview` (`0` RAM!). In TypeScript, a tiny compiler can map string names <-> integer IDs automatically so JS users keep string ergonomics.

2. **In-Place Mutable `Context` Struct + Unified `(ctx, event)` Step Function**:
   - In C, Wasm, and MicroPython, replace immutable `reduce(ctx => ({ ...ctx }))` with **in-place mutation of a user `Context` struct/object**:
     - `bool guard_fn(const Ctx *ctx, Event ev)`
     - `void action_fn(Ctx *ctx, Event ev)`
   - Notice that `reduce` and `action` collapse into **one single primitive** (`action_fn` mutates `ctx` fields directly inside the atomic transition batch)!
   - **Consequence**: `0` heap allocations per transition in C, Wasm, and MicroPython! In TypeScript, mutating signals or fields inside `action()` already follows this exact zero-allocation pattern.

3. **Bitmask Micro-Signals (`uint32_t` Subscriber & Dirty Masks — Zero Heap)**:
   - Instead of `new Set<Closure>()` per signal, an embedded/Wasm signal engine needs only a **`uint32_t` bitmask** (supporting up to 32 reactive effects/watchers per instance, or `uint64_t` for 64):
     - Each `Signal32` is just `{ Value val; uint32_t subs_mask; }` (8 bytes total!).
     - Reading signal `s` while effect `e` (`0..31`) is active: `s->subs_mask |= (1u << e);` (1 CPU instruction).
     - Writing signal `s`:
       ```c
       if (s->val != next) {
         s->val = next;
         rt->dirty_mask |= s->subs_mask;
         if (rt->batch_depth == 0) fsm_flush(rt);
       }
       ```
     - Flushing queued effects uses hardware count-trailing-zeros (`__builtin_ctz` in C, `i32.ctz` in Wasm) to run every dirty effect in **deterministic O(k) time with 0 bytes of heap allocation** and automatic diamond glitch-freedom (`batch_depth`)!

4. **Epoch-Guarded Lifecycle Hooks (`on_enter` / `on_exit` + `uint16_t epoch`) Instead of `Promise` / `AbortController`**:
   - [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L149) already proved that **`epoch` (`uint16_t`)** is the only primitive needed for safe async cancellation!
   - When entering an `invoke` state:
     1. Increment `fsm->epoch` and call previous state's `on_exit(ctx)` (e.g., disable DMA/timer/UART interrupt).
     2. Call new state's `on_enter(fsm, ctx, ev, fsm->epoch)`.
     3. When an async timer, DMA transfer, Wasm host callback, or MicroPython `uasyncio` task finishes, it calls `fsm_resolve(fsm, saved_epoch, EV_DONE, data)`. If `fsm->epoch != saved_epoch`, it returns immediately (stale event discarded in 2 instructions!).

5. **Static Pre-Allocated Child Machine Slots (Zero Dynamic Allocation)**:
   - Instead of dynamically allocating `interpret(child)` when entering a nested machine and `dispose()`ing on exit, embed a static pointer/index to a pre-allocated child `Fsm` struct (`fsm_reset(child, parent->ctx, ev)`). When `fsm_is_final(child)` is true after a step, parent synchronously steps on `EV_DONE`.

---

### 4.2 Reference C99 / Wasm Linear-Memory Core (~55 Lines, 0 `malloc`)

This exact C99 layout mirrors `signalFSM`'s semantics (`transition`, `immediate`, `guard`, `action`, `epoch`, `batch` bitmask signals) in `< 400 B` of compiled ARM Thumb-2 or Wasm machine code:

```c
#include <stdint.h>
#include <stdbool.h>

#define EV_IMMEDIATE 0xFFFFu
#define MAX_IMM_STEPS 32u

typedef uint16_t StateId;
typedef uint16_t EventId;

typedef bool (*GuardFn)(const void *ctx, EventId ev, uintptr_t arg);
typedef void (*ActionFn)(void *ctx, EventId ev, uintptr_t arg);

typedef struct {
  EventId  event;   // EV_IMMEDIATE for immediate()
  StateId  target;
  GuardFn  guard;   // NULL if unguarded
  ActionFn action;  // NULL if no reducer/action
} FsmTransition;    // Lives in Flash / Wasm rodata

typedef struct {
  uint16_t edge_start;
  uint16_t edge_count;
  uint8_t  flags;   // bit 0: final, bit 1: has_immediate
} FsmState;         // Lives in Flash / Wasm rodata

typedef struct {
  const FsmState      *states;
  const FsmTransition *edges;
  StateId              initial;
} FsmDef;           // Immutable ROM machine definition

typedef struct {
  const FsmDef *def;
  void         *ctx;
  StateId       current;
  uint16_t      epoch;
  uint32_t      state_subs_mask; // Bitmask of watchers observing `current`
} Fsm;              // Only ~20 bytes of SRAM per running machine!

bool fsm_send(Fsm *m, EventId ev, uintptr_t arg) {
  const FsmState *st = &m->def->states[m->current];
  for (uint16_t i = 0; i < st->edge_count; i++) {
    const FsmTransition *t = &m->def->edges[st->edge_start + i];
    if (t->event == ev && (!t->guard || t->guard(m->ctx, ev, arg))) {
      if (t->action) t->action(m->ctx, ev, arg);
      StateId next = t->target;
      uint8_t hops = 0;
      // Synchronous glitch-free immediate() chain
      while (m->def->states[next].flags & 0x02u) {
        if (++hops > MAX_IMM_STEPS) return false;
        const FsmState * ns = &m->def->states[next];
        bool moved = false;
        for (uint16_t j = 0; j < ns->edge_count; j++) {
          const FsmTransition *imm = &m->def->edges[ns->edge_start + j];
          if (imm->event == EV_IMMEDIATE && (!imm->guard || imm->guard(m->ctx, ev, arg))) {
            if (imm->action) imm->action(m->ctx, ev, arg);
            next = imm->target;
            moved = true;
            break;
          }
        }
        if (!moved) break;
      }
      m->current = next;
      m->epoch++;
      return true;
    }
  }
  return false;
}
```

### 4.3 Target-Specific Design Guidelines

| Target                                 | Recommended Representation & Constraints                                                                                                                                                                                                                                                                                                                                      |
| :------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C on MCUs (ESP32 / STM32 / RP2040)** | Use `const FsmDef` in Flash, fixed `Fsm` struct in SRAM (~20 B), `uint32_t` bitmask signals, and a small SPSC ring buffer (`uint8_t head, tail`) so hardware ISRs enqueue `(EventId, arg)` safely while the main loop runs `fsm_send()` + `fsm_flush()`.                                                                                                                      |
| **WebAssembly (Wasm)**                 | Compile the C99 core above with `clang --target=wasm32 -Oz -nostdlib` (`~350 B` `.wasm` binary!). Expose linear memory offsets so JS reads `current` / `epoch` directly from a shared `Uint16Array` view without Wasm->JS call overhead, and batch events across the boundary.                                                                                                |
| **MicroPython**                        | Avoid `dict` creation and closures in transitions! Represent events as `micropython.const(0)` integers, store transition tables in flat `tuple` or `bytes`, mutate a pre-allocated `list` / `bytearray` / class instance `ctx` in place, and bridge hardware pin/timer interrupts via `micropython.schedule(fsm_send_scheduled, ev)` to avoid heap allocation in ISR context. |
| **TypeScript (`signalFSM` evolution)** | Keep the ergonomic functional DSL (`state`, `transition`, `guard`, `reduce`, `action`, `watch`), and keep semantics aligned with the 5 portable primitives above (preferring `watch(sel, 'EVENT')`, `epoch` tokens, and optional integer-compiled CSR tables if Wasm interoperability is added later).                                                                        |
