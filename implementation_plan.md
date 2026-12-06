# Kingly-Inspired Enhancements for `signalFSM`

## Goal Description

Evolve `signalFSM` (`@signal-fsm/core` and `signal-fsm`) to incorporate four architectural strengths from **Kingly** while preserving `signalFSM`'s zero-dependency footprint, monomorphic V8 shapes, reactive Signals integration, and 100% backward compatibility with existing machines and framework adapters (`react`, `solid`, `preact`, `vue`, `wasm`):

1. **Pure / Stateless Machine Core & Polymorphic `interpret`**: Refactor the duplicated stateful transition loops in [interpret.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/interpret.ts), [minimal.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/minimal.ts), and [adapter.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/adapter.ts) onto a single **pure functional transition kernel** (`pure.ts`), and expose a Kingly-style pure/stateless interface (`interpretPure` / `interpret(machine, { mode: 'pure' })`, `initialSnapshot`, `transitionStep`) alongside reactive, minimal, and custom-adapter scenarios.
2. **Transducer Output / Command Model Reconciliation**: Reconcile `signalFSM`'s reactive state + imperative `action()` model (Moore + side effects) with Kingly's pure `{ updates, outputs }` transducer model (Mealy commands) via pure `output()` and `transduce()` modifiers, `send()` output propagation, reactive `service.outputs`, and optional declarative `commands` / `onOutput` effect runners.
3. **Shallow & Deep History Pseudo-States via Public API Composition**: Implement `SHALLOW` and `DEEP` history pseudo-states (`historyState`, `shallowHistory`, `deepHistory`, `compound`, `composeRegions`) **strictly on top of `signalFSM`'s public DSL API** (`createMachine`, `state`, `final`, `transition`, `immediate`, `guard`, `reduce`, `invoke`, `watch`)—without adding history fields or prototype chains to the core interpreter implementation.
4. **Validation, Error Handling & Debug Tooling**: Enhance [debug.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/debug.ts) with Kingly-inspired structural contracts (`checkContracts`), rich `SignalFsmError` diagnostics, a structured DevTool `tracer` message protocol (`INIT`, `INPUT`, `GUARD`, `IMMEDIATE`, `OUTPUTS`, `WARN`, `ERROR`, `CONTRACTS`), and diagram exporters (`toPlantUml`, `toMermaid`).

---

## Architecture Overview

```mermaid
flowchart TD
  subgraph DSL["Public Declarative DSL"]
    M["machine.ts (createMachine, state, final, transition, immediate, guard, reduce, action, output, transduce)"]
    H["history.ts (composeRegions, compound, historyState, shallowHistory, deepHistory)"]
  end

  subgraph PureCore["Pure Functional Kernel (Zero Signals / Zero Side Effects)"]
    P["pure.ts (initialSnapshot, transitionStep, createPureMachine / interpretPure)"]
  end

  subgraph Shells["Interpreter Scenarios"]
    S["interpret.ts (Micro-Signals Service + Watchers + Async Invoke + Command Runner)"]
    MIN["minimal.ts (Zero-Signal Callback Service)"]
    ADP["adapter.ts (External SignalAdapter: Solid, Preact, Vue)"]
    CMP["compat.ts (Polymorphic interpret: 'signals' | 'pure' | 'minimal' | adapter)"]
  end

  subgraph Tooling["Opt-In Validation, Error & Trace Tooling"]
    DBG["debug.ts (checkContracts, SignalFsmError, tracer protocol, toPlantUml / toMermaid)"]
  end

  H -->|"Compiles via public API"| M
  M --> P
  P --> S
  P --> MIN
  P --> ADP
  S --> CMP
  P --> CMP
  MIN --> CMP
  ADP --> CMP
  DBG -.->|"Hooks intodebugHooks"| M
  DBG -.->|"Traces steps, guards & errors"| P
```

---

## User Review Required

> [!IMPORTANT]
> **`service.send(event, payload)` Return Value & Transducer Reconciliation**
> Currently `SendFunction` is typed as returning `void` (`undefined`), and [action.test.ts](file:///home/syta/Documents/repos/signalFSM/tests/core/action.test.ts#L33-L47) explicitly asserts that `action()` discards its return value.
> To reconcile both modes cleanly with **zero breaking changes**:
> - `action(fn)` (`k: 2`) remains strictly for imperative side effects whose return value is ignored.
> - New `output(fnOrValue)` (`k: 6`) and Kingly-style `transduce((ctx, ev) => ({ context, outputs }))` (`k: 7`) emit pure declarative outputs/commands in exact modifier declaration order.
> - `send(event, payload)` returns `readonly OutputOf<M>[] | null`:
>   - `null` when **no transition fired** (unhandled event or all guards returned `false`), matching Kingly's `null` semantics.
>   - Shared frozen `NO_OUTPUT` (`[]`, **zero heap allocation**) when a transition fired with no `output`/`transduce` modifiers.
>   - `[cmd1, cmd2, ...]` concatenated across the transition and any synchronous `immediate` / child `done` hops when outputs were emitted.

> [!IMPORTANT]
> **API-Only History Composition (`composeRegions` + `compound` + `historyState`)**
> Why state-graph composition instead of mutating `invoke()` runtime internals?
> In [interpret.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/interpret.ts#L95), self-transitions on an `invoke` state call `clear()` (aborting and restarting the child service), and child context updates are isolated from parent context unless synchronized. By compiling `compound(id, childMachine, ...transitions)` + `historyState('shallow' | 'deep', id)` at the **public API level** into standard `state()`, `immediate()`, `transition()`, `guard()`, and `reduce()` calls:
> - **Zero changes** are made to `StateDef` or the interpreter internals.
> - History state (`{ shallow, deep }`) lives immutably inside `context` (updated via `reduce` using Kingly's ancestor-chain algorithm), so it works identically in **Pure/Stateless mode**, **Micro-Signals**, **Minimal**, **Solid/Preact/Vue/React**, and **Wasm**.
> - Compound regions compose existing `MachineDef`s (wiring child `final()` states to parent `transition('done', ...)` via `immediate`, and inheriting parent transitions like `'PAUSE'` across child states).

---

## Open Questions

> [!NOTE]
> Please confirm or adjust your preferences on these three design details before implementation:
> 1. **Compound State Naming Convention**: In `compound('workspace', editorMachine, ...)`, should composed child state names default to namespaced `'workspace.viewing'` (prevents collisions when reusing the same `MachineDef` in multiple regions, with `{ prefix?: boolean }` to opt out for flat Kingly-style names), or default to unprefixed `'viewing'`? *(Plan defaults to namespaced `'workspace.viewing'` with `{ prefix?: boolean }` option.)*
> 2. **Imperative `action()` Behavior in Pure Mode (`interpretPure`)**: When stepping a machine via the pure interface (`interpretPure` / `transitionStep`), should imperative `action()` modifiers be **skipped by default** (`runActions: false`, enforcing strict purity while still running `reduce`, `output`, and `transduce`) or executed unless `{ runActions: false }` is passed? *(Plan defaults to `runActions: false` in `interpretPure` / `transitionStep` for true referential transparency, configurable via `{ runActions?: boolean }`.)*
> 3. **Diagram Exporters in `@signal-fsm/core/debug`**: Should `debug.ts` include `toPlantUml(machine)` and `toMermaid(machine)` alongside contracts, `SignalFsmError`, and the DevTool `tracer`? *(Plan includes both in `@signal-fsm/core/debug` since it is tree-shaken from production core bundles.)*

---

## Proposed Changes

### 1. Core Types & Transducer Modifiers (`types.ts` & `machine.ts`)

Extend the modifier algebra with pure `Output` (`k: 6`) and `Transducer` (`k: 7`) descriptors, add `PureSnapshot` / `PureMachine` / `CommandHandlers` / `TraceMessage` types, and preserve all monomorphic invariants (`_m === 1`, shared `EMPTY` array, zero `Set` / `Symbol.for` / `AbortController`).

#### [MODIFY] [types.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/types.ts)
- Add transducer modifier types and output type inference (`OutputOf<M>`):
  ```ts
  export type OutputFactory<C = any, E = any, O = any> = (context: C, event: E) => O;

  export interface Output<C = any, E = any, O = any> {
    readonly k: 6;
    readonly f: OutputFactory<C, E, O>;
  }

  export interface TransducerResult<C = any, O = any> {
    readonly context: C;
    readonly outputs?: readonly O[] | O;
  }

  export type TransduceFunction<C = any, E = any, O = any> = (
    context: C,
    event: E,
  ) => TransducerResult<C, O>;

  export interface Transducer<C = any, E = any, O = any> {
    readonly k: 7;
    readonly f: TransduceFunction<C, E, O>;
  }

  export type TransitionModifier<C = any, E = any, O = any> =
    | Guard<C, E>
    | Reducer<C, E>
    | Action<C, E>
    | Output<C, E, O>
    | Transducer<C, E, O>;
  ```
- Add Pure / Stateless types (`MachineSnapshot<M>`, `PureStepResult<M>`, `PureMachine<M>`, `PureOptions`):
  ```ts
  export interface MachineSnapshot<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
    readonly current: StateOf<M>;
    readonly context: ContextOf<M>;
    readonly isFinal: boolean;
    readonly child?: MachineSnapshot<any>;
  }

  export interface PureStepResult<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
    readonly state: MachineSnapshot<M>;
    /** Array of emitted outputs when a transition fired, or `null` if no transition matched. */
    readonly outputs: readonly OutputOf<M>[] | null;
    readonly transitioned: boolean;
    readonly error?: Error;
  }

  /** Kingly-style pure compute interface: `(event, payload?, state?) => PureStepResult<M>`, plus `.initial()` and `.step()`. */
  export interface PureMachine<M extends MachineDef<any, any, any> = MachineDef<any, any, any>> {
    (
      event: EventsOf<M>,
      payload?: any,
      state?: MachineSnapshot<M> | null,
    ): PureStepResult<M>;
    initial(initialContext?: Partial<ContextOf<M>>, event?: unknown): PureStepResult<M>;
    step(
      state: MachineSnapshot<M>,
      event: EventsOf<M>,
      payload?: any,
    ): PureStepResult<M>;
    readonly machine: M;
  }
  ```
- Update `SendFunction<E, O>` to return `readonly O[] | null`, add `readonly outputs: ReadonlySignal<readonly OutputOf<M>[]>` to `Service<M>`, and add `onOutput` + `commands` to `InterpretOptions<M>`:
  ```ts
  export interface CommandApi<M extends MachineDef<any, any, any>> {
    readonly send: SendFunction<EventsOf<M>, OutputOf<M>>;
    getContext(): ContextOf<M>;
    readonly signal: AbortSignal;
  }

  export type CommandHandlers<M extends MachineDef<any, any, any>> = Record<
    string,
    (params: any, api: CommandApi<M>) => void
  >;
  ```
- Extend `DebugHooks` with `tracer?: (msg: TraceMessage) => void`, `onAllGuardsFailed`, `strictGuardReturn`, and modifier error wrapping hooks.

#### [MODIFY] [machine.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/machine.ts)
- Export `NO_OUTPUT` (aliased to shared `EMPTY`), `output(fnOrValue)`, and `transduce(fn)`:
  ```ts
  export const NO_OUTPUT: readonly never[] = EMPTY;

  export function output<C = any, E = any, O = any>(
    fnOrValue: OutputFactory<C, E, O> | O,
  ): Output<C, E, O> {
    const f: OutputFactory<C, E, O> =
      typeof fnOrValue === 'function'
        ? (fnOrValue as OutputFactory<C, E, O>)
        : () => fnOrValue;
    return { k: 6, f };
  }

  export function transduce<C = any, E = any, O = any>(
    f: TransduceFunction<C, E, O>,
  ): Transducer<C, E, O> {
    return { k: 7, f };
  }
  ```

---

### 2. Pure Functional Transition Kernel & Unified Interpreters (`pure.ts`, `interpret.ts`, `minimal.ts`, `adapter.ts`, `compat.ts`)

Make the core state machine execution a **pure function** (like Kingly's `compute(input, fsmState)`), and refactor all stateful interpreters to delegate their transition and `immediate` resolution to this pure kernel.

#### [NEW] [pure.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/pure.ts)
- **`resolveInitialContext(machine, initData?, initEv?)`**: Purely computes initial context.
- **`resolveEnterKernel(machine, target, ctx, prevCtx, ev, isInit, runActions, outputsAcc)`**:
  - Purely resolves synchronous `immediate` chains (enforcing `maxImmediateSteps`), evaluating guards (`matchTransitions` + debug guard tracing), running `reduce` / `output` / `transduce` (and `action` when `runActions === true`), accumulating outputs without allocating when empty (`NO_OUTPUT`), and invoking `debugHooks.onEnter` / `debugHooks.tracer`.
- **`initialSnapshot(machine, options?) -> PureStepResult<M>`**:
  - Computes initial `{ state: { current, context, isFinal, child? }, outputs, transitioned: true }`, including synchronous `invokeMachine` child initialization and synchronous child `'done'` completion chains.
- **`transitionStep(machine, snapshot, event, payload?, options?) -> PureStepResult<M>`**:
  - Purely evaluates `(snapshot, event, payload) -> { state, outputs, transitioned }` without mutating `snapshot`.
  - Supports delegating unhandled parent events to `snapshot.child` (when a synchronous child `MachineDef` is active) and propagating synchronous child `'done'` transitions back to the parent snapshot.
  - Supports Kingly-style `{ catchErrors?: boolean }` returning `{ state: snapshot, outputs: null, transitioned: false, error: SignalFsmError }` instead of throwing when a `SignalFsmError` occurs.
- **`interpretPure(machine, options?)` (alias `createPureMachine`)**:
  - Returns a callable `PureMachine<M>`:
    - `compute(event, payload?, state)` — when `state === null`, resets/reinitializes from `initialSnapshot` and processes `event` (matching Kingly's `compute(input, null)` convention); when `state` is passed, delegates to `transitionStep(machine, state, event, payload)`.
    - Also exposes `.initial(initCtx?, initEv?)` and `.step(state, event, payload?)` methods for ergonomic Redux / SSR / event-sourcing usage.

#### [MODIFY] [interpret.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/interpret.ts)
- Replace duplicated transition/immediate loop with calls to the pure kernel (`resolveInitialContext`, `resolveEnterKernel`).
- Add `outputs` signal (`const outputs = signal<readonly any[]>(NO_OUTPUT)`), return emitted `outputs | null` from `send()`, and execute `options?.onOutput` and `options?.commands` (with state-scoped `AbortSignal` cleanup) after batch exit.

#### [MODIFY] [minimal.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/minimal.ts)
- Refactor onto the shared pure kernel in `pure.ts` (zero `signals.ts`, `Set`, `Symbol.for`, or `AbortController` imports, preserving the monomorphic source test in [monomorphic.test.ts](file:///home/syta/Documents/repos/signalFSM/tests/core/monomorphic.test.ts#L106-L121)).
- Expose `.outputs()` and return `outputs | null` from `send()`, plus `onOutput` / `commands` support.

#### [MODIFY] [adapter.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/adapter.ts)
- Refactor `enter` and `send` onto the shared pure kernel inside `adapter.batch(() => adapter.untrack(...))`, adding `outputs` signal handle, `send()` output return, and `onOutput` / `commands` support across `@signal-fsm/solid`, `@signal-fsm/preact`, and `@signal-fsm/vue`.

#### [MODIFY] [compat.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/compat.ts)
- Add polymorphic `interpret` scenario overloads:
  - `interpret(machine, { mode: 'pure', ... })` -> `PureMachine<M>`
  - `interpret(machine, { mode: 'minimal', ... })` -> `CoreService<M>`
  - `interpret(machine, { adapter: SignalAdapter, ... })` -> `AdapterService<M>`
  - `interpret(machine, optionsOrCallback?)` -> `Service<M>` (default micro-signals, 100% backward compatible).

---

### 3. Shallow & Deep History Pseudo-States via Public API Composition (`history.ts`)

Implement hierarchical compound regions and `SHALLOW` / `DEEP` history pseudo-states in a dedicated module that imports **only public DSL constructors** (`createMachine`, `state`, `final`, `transition`, `immediate`, `guard`, `reduce`, `invoke`, `watch`).

#### [NEW] [history.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/history.ts)
- **Constants & Pseudo-State Target Builders**:
  - `export const SHALLOW = 'shallow' as const;`
  - `export const DEEP = 'deep' as const;`
  - `export function historyState<R extends string>(type: 'shallow' | 'deep', region: R): `${R}.$H` | `${R}.$H*`` (Kingly-compatible signature)
  - `export function shallowHistory<R extends string>(region: R): `${R}.$H``
  - `export function deepHistory<R extends string>(region: R): `${R}.$H*``
- **Region Composition Builders (`compound` & `composeRegions`)**:
  - `compound(regionName, childMachineOrRegionMap, ...parentItems)`:
    - Accepts either an existing compiled `MachineDef` or a nested `{ initial, states }` map (allowing arbitrary multi-level compound nesting), plus parent-level transitions (`transition('PAUSE', 'idle')`, `transition('done', 'completed')`, `watch(...)`).
  - `composeRegions(regionsConfig, options?) -> StatesMap`:
    - Compiles compound descriptors into standard `StateDef`s using **only public API functions**:
      1. **Compound Entry State (`region`)**: `state(immediate(initialChildKey))` — entering the compound region normally always enters its initial child state.
      2. **Shallow History Pseudo-State (`${region}.$H`)**: `state(...directChildImmediates, immediate(initialChildKey))` where each direct child `C` has `immediate(C, guard((ctx) => getHistory(ctx, 'shallow', region) === C))`. If `C` is itself a nested compound state, entering `C` triggers `C`'s normal entry `immediate` to `C`'s initial substate (true shallow history).
      3. **Deep History Pseudo-State (`${region}.$H*`)**: `state(...leafDescendantImmediates, immediate(initialChildKey))` where each leaf descendant `L` has `immediate(L, guard((ctx) => getHistory(ctx, 'deep', region) === L))`, restoring the exact nested leaf state in one synchronous `immediate` hop.
      4. **Ancestor History Recording (`reduce`)**: Every transition exiting a state `S` inside ancestor regions `[R_1, ..., R_k]` prepends a pure `reduce` modifier updating `ctx.__history` (configurable key, plain JSON-serializable object, zero `Symbol`s):
         - `shallow[R_i] = directChildOf(R_i, S)`
         - `deep[R_i] = S`
      5. **Parent Event Inheritance & `'done'` Composition Event**:
         - Non-`'done'` parent transitions on `compound(...)` are appended after child transitions on each state in the region (child transitions take priority, or parent-first if configured).
         - If the composed `childMachine` has `final()` states and `compound(...)` declares `transition('done', target, ...mods)`, those `final()` states are compiled as `state(immediate(target, ...mods))`, propagating completion across arbitrary nesting levels!
- **Query Helpers**:
  - `isInRegion(currentState: string, region: string): boolean`
  - `getHistorySnapshot(context: unknown): { shallow: Record<string, string>; deep: Record<string, string> }`

```mermaid
stateDiagram-v2
  [*] --> dashboard
  dashboard --> workspace : OPEN
  dashboard --> workspace_H : RESUME_SHALLOW
  dashboard --> workspace_H_deep : RESUME_DEEP

  state workspace {
    [*] --> viewing
    viewing --> editing : EDIT
    state editing {
      [*] --> normal
      normal --> bold : BOLD
    }
    state "H" as workspace_H
    state "H*" as workspace_H_deep
    workspace_H --> editing : shallow['workspace'] == 'editing' (enters normal)
    workspace_H_deep --> bold : deep['workspace'] == 'editing.bold'
  }

  workspace --> dashboard : MINIMIZE (records shallow='editing', deep='editing.bold')
```

---

### 4. Kingly-Inspired Validation, Error Handling & Debug Tooling (`debug.ts`)

Enhance [debug.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/debug.ts) with structural contracts, `SignalFsmError`, DevTool tracing, and diagram converters while keeping `@signal-fsm/core` completely zero-overhead when `debug` is not enabled.

#### [MODIFY] [debug.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/debug.ts)
1. **Comprehensive Structural Contracts (`checkContracts(machine)` & `fsmContracts`)**:
   - Returns `{ isFulfilled: boolean; failingContracts: ContractViolation[] }` (matching Kingly's `fsmContractChecker` report format) and integrates with `configureDebug({ validateMachine: true | 'warn' })`:
     - `atLeastOneState`: Machine defines at least one state.
     - `validStateNames`: No empty `""` or reserved pseudo-state collisions.
     - `isInitialStateDeclared`: `machine.initial` exists in `states` and is not a history pseudo-state (`$H` / `$H*`).
     - `allTargetStatesDeclared`: Every `transition.to` and `immediate.to` exists in `states`.
     - `noStationaryImmediate`: Forbids unguarded self-immediate `immediate(sameState)` (Kingly's stationary eventless loop contract).
     - `noImmediateCycles`: Detects static unguarded `immediate` cycles (`A -> B -> A`).
     - `noCompetingWithUnguardedImmediate`: Warns/fails when a state has an unguarded `immediate` alongside unreachable `transitions`, `watchers`, or `invoke` (Kingly's `validEventLessTransitions` contract).
     - `noShadowedTransitions`: Detects guarded transitions placed *after* an unguarded transition for the same event (`transitions[ev]`) or in `immediates`.
     - `noUnreachableStates`: Reports states (other than `initial`) with zero incoming transitions/immediates.
     - `validInvokeContracts`: Checks Promise `invoke` `'error'`/`'done'` handlers and child-machine `invoke` `'done'` reachability (whether child has any `final()` state).
2. **Structured `SignalFsmError` (Inspired by `KinglyError`)**:
   - `export class SignalFsmError extends Error` with `{ code, when, state, event, payload, context, info, probableCause, cause }`.
   - Optional runtime modifier guards in `configureDebug`:
     - `strictGuardReturn?: boolean`: Verifies guard predicates return a strict `boolean` (Kingly's `INVALID_PREDICATE_EXECUTED`), throwing/returning `SignalFsmError` with predicate name and inputs if not.
     - Enriches exceptions thrown inside `guard`, `reduce`, `action`, `output`, `transduce`, or `contextInit` with function name, active state, event name, and `probableCause`.
3. **Structured DevTool Tracer Protocol (`tracer` & `createConsoleTracer`)**:
   - Typed `TraceMessage` union modeled after Kingly's Courtesan/DevTool tracer:
     - `'INIT'` (`INIT_INPUT_MSG`)
     - `'INPUT'` (`INPUT_MSG` — before guard evaluation)
     - `'GUARD'` (predicate name, `passed: boolean`, candidate `to`)
     - `'IMMEDIATE'` (`INTERNAL_INPUT_MSG` — automatic hop)
     - `'ENTER'` (state entry with `prevContext` -> `context`)
     - `'OUTPUTS'` (`OUTPUTS_MSG` — settled `{ current, context }` + emitted `outputs`)
     - `'WARN'` (`WARN_MSG` — unhandled event, or **all guards failed** for a handled event!)
     - `'ERROR'` (`ERROR_MSG` — `SignalFsmError` + machine snapshot)
     - `'CONTRACTS'` (`CONTRACTS_EVAL` — result of `checkContracts`)
   - `createConsoleTracer(logger?)` for formatted hierarchical console output alongside existing `enableLogging()` backward compatibility.
4. **Diagram Exporters (`toPlantUml` & `toMermaid`)**:
   - Convert any `MachineDef` (including composed `compound` regions and `$H` / `$H*` history pseudo-states, guard function names, and action/output names) into PlantUML or Mermaid `stateDiagram-v2` strings.

---

### 5. Entry Points, Exports & Build Configuration

#### [MODIFY] [index.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/src/index.ts)
- Re-export `output`, `transduce`, `NO_OUTPUT` from `./machine.js`.
- Re-export `initialSnapshot`, `transitionStep`, `interpretPure`, `createPureMachine` from `./pure.js`.
- Re-export `SHALLOW`, `DEEP`, `historyState`, `shallowHistory`, `deepHistory`, `compound`, `composeRegions`, `isInRegion`, `getHistorySnapshot` from `./history.js`.
- Re-export new public types from `./types.js`.

#### [NEW] [pure.ts](file:///home/syta/Documents/repos/signalFSM/src/pure.ts) & [history.ts](file:///home/syta/Documents/repos/signalFSM/src/history.ts)
- Thin root umbrella re-exports matching `src/minimal.ts`, `src/adapter.ts`, `src/debug.ts`.

#### [MODIFY] [packages/core/package.json](file:///home/syta/Documents/repos/signalFSM/packages/core/package.json), [package.json](file:///home/syta/Documents/repos/signalFSM/package.json), [packages/core/tsup.config.ts](file:///home/syta/Documents/repos/signalFSM/packages/core/tsup.config.ts), [tsup.config.ts](file:///home/syta/Documents/repos/signalFSM/tsup.config.ts)
- Add `./pure` and `./history` subpath exports so tree-shaking consumers can import `@signal-fsm/core/pure` or `@signal-fsm/core/history` standalone.

#### [MODIFY] [ARCHITECTURE.md](file:///home/syta/Documents/repos/signalFSM/ARCHITECTURE.md) & [PACKAGES.md](file:///home/syta/Documents/repos/signalFSM/PACKAGES.md)
- Document the pure functional kernel, transducer output reconciliation, API-composed shallow/deep history pseudo-states, and enhanced debug/contract/tracer tooling.

---

## Verification Plan

### Automated Tests
1. **New Pure / Stateless Kernel Tests** (`tests/core/pure.test.ts`):
   - `initialSnapshot` & `transitionStep` referential transparency (input snapshots never mutated, deterministic replay).
   - Kingly-style `interpretPure` (`compute(event, payload, state)` and `compute(event, payload, null)` reset).
   - Polymorphic `interpret(machine, { mode: 'pure' | 'minimal' | 'signals', adapter })`.
   - Synchronous multi-hop `immediate` chains and synchronous nested `invokeMachine` completion in pure mode.
2. **New Transducer Output & Command Reconciliation Tests** (`tests/core/transducer.test.ts`):
   - `output(fn)` and `output(value)` interleaved with `reduce()` and `action()`.
   - `transduce((ctx, ev) => ({ context, outputs }))` Kingly-style transitions.
   - Output concatenation across `transition -> immediate -> immediate` macro-steps.
   - `send()` returning `null` on blocked/unhandled events, `NO_OUTPUT` (`[]`, reference-identical) on transitions without outputs, and `[...]` when outputs are emitted.
   - Reactive `service.outputs()` signal updates and declarative `commands` / `onOutput` runner dispatching follow-up `send()` events with `AbortSignal` cleanup.
3. **New Shallow & Deep History Pseudo-State Tests** (`tests/core/history.test.ts`):
   - 2-level and 3-level nested `compound` machines (reusing `MachineDef` instances across multiple regions).
   - Entering `shallowHistory` / `deepHistory` before first visit falls back to compound `initial` state.
   - Shallow history restores direct child compound region at its `initial` substate, whereas Deep history restores the exact nested leaf descendant.
   - Parent transition inheritance, child transition override priority, and child `final()` -> `'done'` composition event propagation.
   - Identical behavior verified across `interpretPure`, `interpret` (signals), `minimal`, and framework adapters.
4. **Enhanced Debug, Contracts, Error & Tracer Tests** (`tests/core/debug.test.ts` & `tests/core/contracts-tracer.test.ts`):
   - All `checkContracts` rules (stationary immediate, immediate cycle, shadowed transitions after unguarded transition, competing transitions on unguarded immediate state, unreachable states, invalid history target, invoke contracts).
   - `SignalFsmError` enrichment on throwing guards/reducers/actions/outputs and `strictGuardReturn` non-boolean guard detection, plus `catchErrors: true` in pure mode.
   - Full `tracer` event sequence (`INIT`, `INPUT`, `GUARD`, `IMMEDIATE`, `ENTER`, `OUTPUTS`, `WARN` on all-guards-failed, `ERROR`, `CONTRACTS`).
   - `toPlantUml` and `toMermaid` output snapshots including compound regions and history pseudo-states.
5. **Type-Level & Full Regression Suite** (`tests/types/types.test-d.ts` + all workspace packages):
   ```bash
   pnpm test
   pnpm typecheck
   pnpm build
   pnpm size:report
   ```
   - Verify all existing tests (`core`, `monomorphic`, `optimizations`, `react`, `solid`, `preact`, `vue`, `wasm`) continue to pass with zero regressions.

### Manual Verification
- Review `pnpm size:report` output to confirm `@signal-fsm/core` and `@signal-fsm/core/minimal` remain compact and tree-shakeable, with contracts/tracer/diagram converters isolated inside `@signal-fsm/core/debug` and history helpers isolated inside `history.ts`.
