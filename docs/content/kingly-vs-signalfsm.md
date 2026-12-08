# Kingly vs. `signalFSM`: Feature & Architecture Comparison

This document compares **Kingly** (`/home/syta/Documents/repos/kingly`) and **`signalFSM`** (`/home/syta/Documents/repos/signalFSM`), highlighting architectural differences, features present in Kingly that are not in `signalFSM`, and capabilities unique to `signalFSM`.

---

## 1. High-Level Comparison Matrix

| Dimension                        | Kingly                                                                                                                     | `signalFSM`                                                                                                                                                       |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **State Hierarchy**              | Nested `states` tree with JS prototypal inheritance & automatic `INIT_EVENT` entry                                         | Flat `StatesMap` (`Record<string, StateDef>`) + `invoke(childMachine)` composition                                                                                |
| **History Pseudo-States**        | Built-in `SHALLOW` (`'shallow'`) & `DEEP` (`'deep'`) via `historyState` / `makeHistoryStates`                              | Tree-shakeable `withHistory(machine)` wrapper remembers last non-final child state on re-entry (no built-in `SHALLOW`/`DEEP` pseudo-states)                       |
| **Execution Interfaces**         | Stateful `createStateMachine` & pure/stateless `createPureStateMachine` (`compute(input, fsmState)`)                       | Stateful `interpret` (`@signal-fsm/signals`, `@signal-fsm/minimal`, `createInterpreter(SignalAdapter)`)                                                           |
| **Reactivity**                   | None (imperative call `fsm(input)` or Rx `Subject` in Web Component wrapper)                                               | Native Signals (`current()`, `context()`, `outputs()`, `child()`, `isFinal()`, `subscribe()`)                                                                     |
| **Outputs / Side Effects**       | Pure Mealy transducer: action factories return `{ updates, outputs }`; `fsm(input)` returns `FSM_Outputs \| null \| Error` | Hybrid: `reduce()` for context, `action()` for side effects, `output()` & `transduce()` for declarative outputs (`send()` returns `outputs \| NO_OUTPUT \| null`) |
| **Extended State Updates**       | Centralized `fsmDef.updateState(extendedState, updates)` + `settings` passed to predicates/actions                         | Per-transition `reduce(ctx, ev)` / `transduce(ctx, ev)` modifiers (no `settings` injection)                                                                       |
| **Eventless / Auto Transitions** | `event: undefined` (`AUTO_EVENT`), forbidden on compound states or alongside competing events                              | `immediate(target, ...mods)` evaluated synchronously on state entry (supports guards + multi-hop chains)                                                          |
| **Reactive Watchers**            | Not included                                                                                                               | `watch(selector, targetOrEvent, ...mods)` tracks signal reads and auto-transitions                                                                                |
| **Async & Child Invocation**     | Not built-in (modeled externally via returned command outputs)                                                             | Built-in `invoke(fn \| childMachine)` with lazy `AbortSignal`, `onCleanup`, `done`/`error` events, and epoch cancellation                                         |
| **Static Contracts**             | 22 structural/semantic contracts in `fsmContracts` (`checkContracts`)                                                      | `checkContracts(machine)` in `@signal-fsm/core/debug` (subset of structural checks + `invoke` checks)                                                             |
| **Error Handling**               | Catches & returns `KinglyError` with `info` & `probableCause` instead of throwing                                          | Throws standard `Error` (or `SignalFsmError` when `@signal-fsm/core/debug` `wrapErrors` / `strictGuardReturn` is enabled)                                         |
| **Tracing / DevTools**           | `devTool.tracer` protocol (`INIT_INPUT_MSG`, `INPUT_MSG`, `OUTPUTS_MSG`, etc.) + Courtesan bridge                          | `TraceMessage` `tracer` (`INIT`, `INPUT`, `GUARD`, `IMMEDIATE`, `ENTER`, `OUTPUTS`, `WARN`, `ERROR`, `CONTRACTS`) in `@signal-fsm/core/debug`                     |
| **Diagram Converters**           | `toPlantUml(fsmDef)` & `toDagreVisualizerFormat(fsmDef)`                                                                   | Not included                                                                                                                                                      |
| **UI / Platform Targets**        | `makeWebComponentFromFsm` (`HTMLElement` / `customElements.define`)                                                        | React, Solid, Preact, Svelte, Vue, WebAssembly (`@signal-fsm/wasm`), C99 (`targets/c`), MicroPython/Python (`targets/micropython`)                                |
| **Type Safety**                  | JSDoc annotations (plain JS)                                                                                               | TypeScript-first (`StateOf`, `ContextOf`, `EventsOf`, `OutputOf`, `ChildMachineOf`)                                                                               |

---

## 2. Features in Kingly Not Included in `signalFSM`

### 2.1 Hierarchical (Compound / Nested) Control States
- **Kingly**: Declares `states` as an arbitrarily nested object tree (`buildNestedStateStructure` in `src/synchronous_fsm.js`). Child states inherit parent event handlers via JavaScript prototypal delegation, and entering a compound state automatically triggers its `INIT_EVENT` (`'init'`) transition (including guarded initial transitions) to enter an initial substate.
- **`signalFSM`**: Uses a flat `StatesMap` (`Record<string, StateDef>` in `packages/core/src/types.ts`). Hierarchical behavior is modeled by spawning independent child machines via `invoke(childMachine, ...)` (which forwards unhandled parent events to `service.child()` and emits `'done'` when the child reaches a `final()` state).

### 2.2 Shallow & Deep History Pseudo-States
- **Kingly**: Provides `SHALLOW` (`'shallow'`) and `DEEP` (`'deep'`) history pseudo-states via `historyState(historyType, controlState)` and `makeHistoryStates(states)` (`src/synchronous_fsm.js`), backed by `initHistoryDataStructure`, `updateHistory`, and `computeHistoryState` (`src/helpers.js`). Exiting a compound state records the last active child (shallow) and leaf descendant (deep), falling back to the compound state's initial transition if never visited.
- **`signalFSM`**: Does not include built-in `SHALLOW`/`DEEP` history pseudo-states for nested hierarchies; instead, `@signal-fsm/core` provides a tree-shakeable `withHistory(machine)` wrapper (`packages/core/src/machine.ts`) that remembers a machine's last active non-final state across `invokeMachine` exits or standalone re-interpretations (resetting after `final()`).

### 2.3 Pure / Stateless Machine Interface (`createPureStateMachine`)
- **Kingly**: Exports `createPureStateMachine(fsmDef, settings)` (`withPureInterface` in `src/synchronous_fsm.js`), returning a pure `compute(input, fsmState)` function that accepts `{ cs, hs, es }` (or `null` to reinitialize) and returns `{ outputs, fsmState }` without holding mutable state in a service object.
- **`signalFSM`**: `interpret(machine, options)` (`@signal-fsm/signals`, `@signal-fsm/minimal`, `createInterpreter`) always instantiates a stateful `Service` instance.

### 2.4 Centralized `updateState` Reducer & `settings` Injection
- **Kingly**: Accepts a single `updateState(extendedState, updates)` function on `fsmDef` (`wrapUpdateStateFn` in `src/helpers.js`) and injects `settings` as the third argument into every predicate and action factory:
  - `predicate(extendedState, eventData, settings)`
  - `action(extendedState, eventData, settings)`
- **`signalFSM`**: Context transformations live per-transition inside `reduce(ctx, ev)` or `transduce(ctx, ev)` modifiers, and no shared `settings` object is threaded into guards/actions.

### 2.5 Full 22-Rule Contract Suite (`fsmContracts`)
- **Kingly**: `src/contracts.js` defines 22 structural and semantic contracts checked at creation time via `settings.debug.checkContracts`, including hierarchy- and history-specific rules not applicable to `signalFSM`'s flat model:
  - `noDuplicatedStates`, `noReservedStates` (`'nok'`), `atLeastOneState`
  - `isInitialControlStateDeclared`, `isInitialStateOriginState`, `validInitialConfig`, `validInitialTransition`
  - `initEventOnlyInCompoundStates`, `validInitialTransitionForCompoundState`
  - `validEventLessTransitions` (forbids competing events on a state with an eventless transition)
  - `allStateTransitionsOnOneSingleRow`
  - `noConflictingTransitionsWithAncestorState`
  - `isHistoryStatesExisting`, `isHistoryStatesTargetStates`, `isHistoryStatesCompoundStates`
  - `eventsAreStrings`, `haveTransitionsValidTypes`, `areEventsDeclared`, `areStatesDeclared`, `isValidSelfTransition`, `isValidFsmDef`, `isValidSettings`
- **`signalFSM`**: `@signal-fsm/core/debug` implements `checkContracts(machine)` covering flat-graph invariants (`atLeastOneState`, `validStateNames`, `isInitialStateDeclared`, `allTargetStatesDeclared`, `noStationaryImmediate`, `noImmediateCycles`, `validEventLessTransitions`, `noShadowedTransitions`, `noUnreachableStates`, `invokeErrorTransition`, `validChildMachineDoneContract`).

### 2.6 Errors Returned as Values (`KinglyError`)
- **Kingly**: Wraps contract violations, invalid event formats (`isEventStruct`), non-boolean guard returns, invalid action factory returns (missing `{ updates, outputs }`), and exceptions in predicates/actions/`updateState` into `KinglyError` instances and **returns** them from `createStateMachine` / `fsm(input)` rather than throwing.
- **`signalFSM`**: Throws `Error` (or `SignalFsmError` when `@signal-fsm/core/debug` is configured with `wrapErrors: true` / `strictGuardReturn: true` / `throwOnUnhandledEvent: true`).

### 2.7 Diagram & Visualizer Converters
- **Kingly**: `src/converter.js` exports:
  - `toPlantUml(fsmDef, settings)` — generates PlantUML state diagrams including nested compound blocks, `[*]` entry transitions, history pseudo-states, guards, and actions.
  - `toDagreVisualizerFormat(fsmDef)` — serializes the state tree and transitions to JSON for Dagre graph rendering.
- **`signalFSM`**: No diagram or visualizer export utilities are included.

### 2.8 Web Component Factory (`makeWebComponentFromFsm`)
- **Kingly**: `makeWebComponentFromFsm({ name, eventHandler, fsm, commandHandlers, effectHandlers, options })` (`src/synchronous_fsm.js`) registers a native `HTMLElement` via `customElements.define` wired to an observable `eventHandler` subject and command/effect handlers.
- **`signalFSM`**: Provides bindings for React, SolidJS, Preact, Svelte, and Vue rather than a custom-element Web Component factory.

### 2.9 Explicit Runtime `events` List & Output-Merging Helpers
- **Kingly**: Requires `fsmDef.events` to declare all valid event names upfront (validated by `areEventsDeclared`), and exports `mergeActionFactories` and `mergeOutputsFn` (`src/helpers.js`, `src/synchronous_fsm.js`) to combine multiple action factories and flatten outputs.
- **`signalFSM`**: Event names are inferred statically at compile time via `EventsOf<M>` (`packages/core/src/types.ts`), and modifiers in a transition array compose sequentially with automatic output concatenation across `immediate` and synchronous child `done` hops.

### 2.10 Courtesan Browser Extension Bridge
- **Kingly**: `devtool/index.js` formats trace messages (`INIT_INPUT_MSG`, `INPUT_MSG`, `OUTPUTS_MSG`, `INTERNAL_INPUT_MSG`, `INTERNAL_OUTPUTS_MSG`, `DEBUG_MSG`, `WARN_MSG`, `ERROR_MSG`, `MACHINE_CREATION_ERROR_MSG`, `CONTRACTS_EVAL`) and emits them directly to the Courtesan devtool extension.
- **`signalFSM`**: `@signal-fsm/core/debug` provides a `TraceMessage` callback (`debugHooks.tracer`) and `createConsoleTracer`, without a browser extension bridge.

---

## 3. Features in `signalFSM` Not Included in Kingly

For completeness, `signalFSM` provides several capabilities outside Kingly's scope:

1. **Native Reactive Signals Graph**: Built-in push-pull micro-signals (`@signal-fsm/signals`) with glitch-free diamond DAG resolution, exposing `service.current()`, `service.context()`, `service.outputs()`, `service.child()`, `service.isFinal()`, and `service.subscribe()`.
2. **Reactive `watch()` Auto-Transitions**: Declaratively observe external signals or context derivations and transition automatically when a condition becomes truthy.
3. **Built-in Async `invoke()` Lifecycle**: First-class `Promise` / async function and dynamic child-machine invocation with lazy `AbortSignal`, `onCleanup` teardown, `'done'` / `'error'` events, and `epoch`-based stale-async cancellation.
4. **Imperative `action()` + Transducer `output()` / `transduce()`**: Supports both quick imperative side effects (`action`) and Kingly-style pure command emission (`output`, `transduce`, `NO_OUTPUT`) in the same transition pipeline.
5. **Pluggable Signal Engines & Framework Packages**: Zero-signal `@signal-fsm/minimal`, custom `createInterpreter(SignalAdapter)`, and first-class `@signal-fsm/react`, `@signal-fsm/solid`, `@signal-fsm/preact`, `@signal-fsm/svelte`, and `@signal-fsm/vue` packages.
6. **Multi-Language & Wasm Targets**: WebAssembly CSR runtime (`@signal-fsm/wasm`), zero-`malloc` C99 (`targets/c`), and MicroPython/Python (`targets/micropython`).
7. **Full TypeScript Inference**: Strict compile-time inference of states (`StateOf<M>`), context (`ContextOf<M>`), events (`EventsOf<M>`), outputs (`OutputOf<M>`), and child machines (`ChildMachineOf<M>`).

