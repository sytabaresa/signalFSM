# `signalFSM` Architecture

`signalFSM` (`signal-fsm`) is a zero-dependency, TypeScript-first finite state machine library built natively on a **reactive Signals graph**. Instead of mutating a service prototype and invoking imperative `onChange` callbacks like `robot3`, `signalFSM` exposes `current`, `context`, `child`, and `isFinal` as reactive primitives from the ground up.

---

## 1. High-Level Layered Design

```mermaid
flowchart TD
  subgraph EntryPoints["Package Subpath Exports"]
    IDX["signal-fsm (src/index.ts)"]
    MIN["signal-fsm/minimal (src/minimal.ts)"]
    ADP["signal-fsm/adapter (src/adapter.ts)"]
    RCT["signal-fsm/react (src/react.ts)"]
    SLD["signal-fsm/solid (src/solid.ts)"]
    PRT["signal-fsm/preact (src/preact.ts)"]
    DBG["signal-fsm/debug (src/debug.ts)"]
  end

  subgraph Core["Zero-Dependency Core"]
    SIG["Micro-Signals Engine (src/signals.ts)"]
    DSL["Declarative DSL (src/machine.ts)"]
    INT["Fast-Path Interpreter (src/interpret.ts)"]
  end

  IDX --> SIG
  IDX --> DSL
  IDX --> INT
  INT --> SIG
  INT --> DSL

  MIN --> DSL
  ADP --> DSL
  RCT --> IDX
  RCT --> ADP
  SLD --> ADP
  PRT --> ADP
  DBG --> DSL
```

1. **Micro-Signals Engine ([src/signals.ts](file:///home/syta/Documents/repos/signalFSM/src/signals.ts))**: Provides glitch-free `signal`, `computed`, `effect`, `batch`, and `untrack`.
2. **Declarative Machine DSL ([src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts))**: Pure, immutable state-graph builders (`createMachine`, `state`, `final`, `transition`, `immediate`, `watch`, `guard`, `reduce`, `action`, `invoke`) that pre-index transitions into prototype-less lookup tables.
3. **Fast-Path Interpreter ([src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts))**: Binds directly to the built-in micro-signals with zero adapter indirection for maximum transition and instantiation speed.
4. **Zero-Signal Minimal ([src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts))**: Re-exports the DSL (`createMachine`, `state`, `final`, `transition`, `immediate`, `guard`, `reduce`, `action`, `invoke`) plus a minimal callback-only `interpret()` (`3,077 B` min / `1,488 B` gzip) with zero imports from `src/signals.ts`. Ideal for embedded JS runtimes, callback-only usage, and avoiding `signals.ts` in Solid/Preact/custom-adapter bundles.
5. **Adapter & Framework Layers ([src/adapter.ts](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts), [src/react.ts](file:///home/syta/Documents/repos/signalFSM/src/react.ts), [src/solid.ts](file:///home/syta/Documents/repos/signalFSM/src/solid.ts), [src/preact.ts](file:///home/syta/Documents/repos/signalFSM/src/preact.ts))**: Isolate `createInterpreter(SignalAdapter)` and framework bindings (`useSyncExternalStore` for React, native `solid-js` signals/stores for SolidJS, `@preact/signals-core` for Preact) so unused runtimes add zero bytes to the core bundle.
6. **Opt-in Debug & Validation ([src/debug.ts](file:///home/syta/Documents/repos/signalFSM/src/debug.ts))**: Tree-shakeable hooks (`debugHooks.onCreate`, `onEnter`, `onUnhandledEvent`) that validate machine graphs and log transitions only when imported.

---

## 2. Reactive Signal Graph & Glitch-Free Diamond Resolution

`signalFSM`'s built-in reactive engine uses a **push-dirty, pull-compute** model for `computed()` and batched **topological flush** for `effect()`:

- **Reads (`s()`)**: If `active` (a `computed` or `effect` subscriber) is set, the signal adds `active` to its `subs` `Set` and registers that `Set` in `active.d` for automatic cleanup on re-run.
- **Writes (`s(next)`)**: Checks `!Object.is(v, next)`. If changed, `notify(subs)` increments `depth`, marks downstream `computed`s dirty (propagating to their subscribers), and queues downstream `effect`s into a deduplicated `Set`.
- **Diamond Glitch Freedom**: Because `notify()` increments `depth` before notifying subscribers and only calls `flush()` when `depth` returns to `0`, a diamond graph (`A -> B`, `A -> C`, `B + C -> Sum -> Effect`) marks both `B` and `C` dirty before `Effect` runs once and pulls the consistent `Sum`.
- **Atomic Transitions**: `send()` executes inside `batch(() => untrack(() => ...))`:
  - `untrack` ensures reading external signals inside `guard()`, `reduce()`, or `action()` reads their live value **without** leaking subscriptions into any outer `effect` that called `send()`.
  - `batch` guarantees that updating `context`, `current`, `child`, and any external signals mutated inside `action()` flushes to subscribers in a single atomic transaction.

---

## 3. Declarative DSL & Pre-Compiled Machine Graph

A machine definition (`MachineDef`) is a static, reusable blueprint with zero per-instance runtime state:

- **Tagged Modifiers**: `guard` (`k: 0`), `reduce` (`k: 1`), and `action` (`k: 2`) preserve declaration order in a single `m[]` array per transition, allowing interleaved `reduce -> action -> reduce` pipelines while keeping `action`-only transitions reference-identical (`Object.is(prevCtx, nextCtx)`).
- **State Bucketing (`buildState`)**: Each `state()` / `invoke()` partitions its items once at definition time into:
  - `transitions`: `Object.create(null)` map from `eventName -> CompiledTransition[]` (O(1) property lookup with no prototype chain).
  - `immediates`: `CompiledTransition[]` evaluated synchronously on state entry.
  - `watchers`: `CompiledWatcher[]` (`watch(selector, eventOrTarget, ...mods)`).
  - `invokeKind`: `0` (none), `1` (Promise/factory function), `2` (static child `MachineDef`).

---

## 4. State-Entry Lifecycle & Cancellation (`epoch` Model)

Rather than driving `invoke` and `immediate` via an `effect(() => current())` (which misses self-transitions `A -> A` and introduces async `queueMicrotask` glitches), `interpret()` drives state entry deterministically inside `enter()`:

```mermaid
sequenceDiagram
  participant Caller
  participant Send as send(event)
  participant Enter as enter(state)
  participant Mods as guards / reduce / action
  participant Hooks as watchers / invoke

  Caller->>Send: send('FETCH')
  Send->>Mods: batch + untrack: match guards & run steps
  Mods-->>Enter: target state + nextCtx
  Enter->>Enter: clear() previous cleanups & ++epoch
  loop while matching immediate() exists
    Enter->>Mods: evaluate immediate guards & steps
    Mods-->>Enter: next hop (sync, max 100 steps)
  end
  Enter->>Enter: update context() & current() once
  Enter->>Hooks: start watch() effects & invoke()
  Note over Hooks: Async Promise checks (!disposed && epoch === myEpoch)
```

Key guarantees of this design:
- **Synchronous `immediate` chains**: Multi-hop `immediate` transitions resolve synchronously inside the same `batch()` before subscribers flush, so UIs never render transient intermediate states.
- **Self-transition safety**: Every entry increments `epoch` and runs `clear()` (aborting any lazy `AbortController`, disposing active child machines, and stopping `watch` effects), so `A -> A` cleanly cancels the previous `invoke` and starts a fresh one.
- **Stale Promise protection**: Async `invoke` `.then`/`.catch` handlers check `!disposed && epoch === myEpoch` before dispatching `'done'` or `'error'`.
- **Recursive Child Machines**: When an `invoke`d child machine reaches a `final` state, the parent disposes the child, clears `child(undefined)`, and dispatches `{ type: 'done', data: childContext }`. If the child settles synchronously during initialization (e.g., `immediate` to `final`), the parent transitions synchronously in the same `enter()` loop.

---

## 5. Framework & External Signal Integration

| Target                       | Entry Point          | Mechanism                                                                                                                                                                               |
| :--------------------------- | :------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vanilla / Node / Workers** | `signal-fsm`         | Direct micro-signals: `service.current()`, `service.context()`, `service.dispose()`.                                                                                                    |
| **Embedded / Callback-Only** | `signal-fsm/minimal` | Zero-signal DSL + callback `interpret(machine, onChange)` (`1,488 B` gzip).                                                                                                             |
| **Svelte Stores**            | `signal-fsm`         | `service.subscribe(fn)` implements the Svelte `{ subscribe }` store contract (`$service`).                                                                                              |
| **Raw React 18/19**          | `signal-fsm/react`   | `useMachine` & `useSelector` built on `useSyncExternalStore` with cached snapshots, dynamic `machine` prop swapping, `<StrictMode>` re-mount recovery, and leaf `activeState` tracking. |
| **SolidJS**                  | `signal-fsm/solid`   | `solidAdapter` bridges `createSignal`, `createMemo`, `createComputed` (inside `createRoot`), `batch`, and `untrack`, plus `useStoreMachine` (`solid-js/store` + `reconcile`).           |
| **Preact Signals**           | `signal-fsm/preact`  | `preactAdapter` bridges `@preact/signals-core` (`signal`, `computed`, `effect`, `batch`, `untracked`).                                                                                  |
| **Custom Signal Runtimes**   | `signal-fsm/adapter` | `createInterpreter(SignalAdapter)` runs the exact same state-entry & transition semantics over `@vue/reactivity`, Angular Signals, `signal-polyfill`, or callback-only adapters.        |

