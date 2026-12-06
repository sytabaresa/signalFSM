# `signalFSM` Architecture

`signalFSM` (`@signal-fsm/core` and `signal-fsm`) is a zero-dependency, TypeScript-first finite state machine library built natively on a **reactive Signals graph**. Instead of mutating a service prototype and invoking imperative `onChange` callbacks like `robot3`, `signalFSM` exposes `current`, `context`, `outputs`, `child`, and `isFinal` as reactive primitives from the ground up.

---

## 1. High-Level Layered Design

```mermaid
flowchart TD
  subgraph EntryPoints["Package Subpath Exports"]
    IDX["@signal-fsm/core (packages/core/src/index.ts)"]
    MIN["@signal-fsm/core/minimal (packages/core/src/minimal.ts)"]
    ADP["@signal-fsm/core/adapter (packages/core/src/adapter.ts)"]
    RCT["@signal-fsm/react (packages/react/src/index.ts)"]
    SLD["@signal-fsm/solid (packages/solid/src/index.ts)"]
    PRT["@signal-fsm/preact (packages/preact/src/index.ts)"]
    VUE["@signal-fsm/vue (packages/vue/src/index.ts)"]
    WSM["@signal-fsm/wasm (packages/wasm/src/index.ts)"]
    DBG["@signal-fsm/core/debug (packages/core/src/debug.ts)"]
  end

  subgraph Core["Zero-Dependency Core"]
    SIG["Micro-Signals Engine (packages/core/src/signals.ts)"]
    DSL["Declarative DSL (packages/core/src/machine.ts)"]
    ADP_CORE["Unified Adapter Interpreter (packages/core/src/adapter.ts)"]
    INT["Micro-Signals Consumer (packages/core/src/interpret.ts)"]
  end

  IDX --> SIG
  IDX --> DSL
  IDX --> INT
  INT --> SIG
  INT --> ADP_CORE
  ADP_CORE --> DSL

  MIN --> DSL
  ADP --> ADP_CORE
  RCT --> IDX
  RCT --> ADP_CORE
  SLD --> ADP_CORE
  PRT --> ADP_CORE
  VUE --> ADP_CORE
  WSM --> IDX
  DBG --> DSL
```

1. **Micro-Signals Engine ([signals.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/signals.ts))**: Provides glitch-free `signal`, `computed`, `effect`, `batch`, and `untrack`.
2. **Declarative Machine DSL ([machine.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/machine.ts))**: Pure, immutable state-graph builders (`createMachine`, `state`, `final`, `transition`, `immediate`, `watch`, `guard`, `reduce`, `action`, `output`, `transduce`, `invoke`) that pre-index transitions into prototype-less lookup tables.
3. **Unified Adapter Interpreter ([adapter.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/adapter.ts)) & Micro-Signals Consumer ([interpret.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/interpret.ts))**: `createInterpreter(SignalAdapter)` in `adapter.ts` implements the shared stateful interpreter loop (tracking `outputs` and returning `outputs | null` from `send()`) with zero `signals.ts` imports. `interpret.ts` simply passes `microSignalAdapter` (backed by `signals.ts`) to `createInterpreter` (`8,435 B` min / `3,521 B` gzip for `@signal-fsm/core`).
4. **Zero-Signal Minimal ([minimal.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/minimal.ts))**: Re-exports the DSL (`createMachine`, `state`, `final`, `transition`, `immediate`, `guard`, `reduce`, `action`, `output`, `transduce`, `invoke`) plus a minimal callback-only `interpret()` (`4,375 B` min / `1,935 B` gzip) with zero imports from `signals.ts` and no `Set`, `Symbol.for`, or `AbortController`. Ideal for embedded JS runtimes and callback-only usage.
5. **Adapter & Framework Layers ([adapter.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/adapter.ts), `@signal-fsm/react`, `@signal-fsm/solid`, `@signal-fsm/preact`, `@signal-fsm/vue`, `@signal-fsm/wasm`)**: Isolate `createInterpreter(SignalAdapter)` and framework/Wasm bindings so unused runtimes add zero bytes to the core bundle.
6. **Opt-in Debug, Contracts & Tracer ([debug.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/debug.ts))**: Isolates all debugging logic (`fsmContracts`, `checkContracts`, `SignalFsmError`, `strictGuardReturn`, `wrapErrors`, `TraceMessage` `tracer` / `createConsoleTracer`, and `configureDebug`) behind `debugHooks` so production core bundles incur zero overhead when `debug` is not imported.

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

- **Tagged Modifiers**: `guard` (`k: 0`), `reduce` (`k: 1`), `action` (`k: 2`), `output` (`k: 6`), and `transduce` (`k: 7`) preserve declaration order in a single `m[]` array per transition, allowing interleaved `reduce -> action -> output -> transduce` pipelines while keeping `action`-only transitions reference-identical (`Object.is(prevCtx, nextCtx)`).
- **Transducer Outputs (`NO_OUTPUT`)**: `output()` and `transduce()` emit declarative outputs accumulated across a transition and any synchronous `immediate` / child `done` hops. `service.send(event, payload)` returns `null` if no transition fired, the shared `NO_OUTPUT` (`[]`) sentinel if a transition fired without outputs, or the emitted outputs array, while updating `service.outputs()`.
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

| Target | Entry Point | Mechanism |
| :--- | :--- | :--- |
| **Vanilla / Node / Workers** | `@signal-fsm/core` / `signal-fsm` | Direct micro-signals: `service.current()`, `service.context()`, `service.outputs()`, `service.dispose()`. |
| **Embedded / Callback-Only** | `@signal-fsm/core/minimal` | Zero-signal DSL + callback `interpret(machine, onChange)` (`1,935 B` gzip). |
| **Svelte Stores** | `@signal-fsm/core` | `service.subscribe(fn)` implements the Svelte `{ subscribe }` store contract (`$service`). |
| **Raw React 18/19** | `@signal-fsm/react` | `useMachine` & `useSelector` built on `useSyncExternalStore` with cached snapshots, dynamic `machine` prop swapping, `<StrictMode>` re-mount recovery, and leaf `activeState` tracking. |
| **SolidJS** | `@signal-fsm/solid` | `solidAdapter` bridges `createSignal`, `createMemo`, `createComputed` (inside `createRoot`), `batch`, and `untrack`, plus `useStoreMachine` (`solid-js/store` + `reconcile`). |
| **Preact Signals** | `@signal-fsm/preact` | `preactAdapter` bridges `@preact/signals-core` (`signal`, `computed`, `effect`, `batch`, `untracked`). |
| **Vue Reactivity** | `@signal-fsm/vue` | `vueAdapter` bridges `@vue/reactivity` (`shallowRef`, `computed`, `effect`, `stop`). |
| **WebAssembly** | `@signal-fsm/wasm` | Compiles static transition/guard tables into a Zig/Wasm state engine with JS signal bindings. |
| **Custom Signal Runtimes** | `@signal-fsm/core/adapter` | `createInterpreter(SignalAdapter)` runs the exact same state-entry & transition semantics over custom reactive engines or callback-only adapters. |

