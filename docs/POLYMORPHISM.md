# Polymorphism & Dynamic Dispatch Audit (`signalFSM`)

This document catalogs all remaining polymorphic / dynamic runtime checks (`typeof`, `Object.keys`, `in`, argument overloading) in `signalFSM`, their exact costs, and their strict monomorphic alternatives for future bundle-size, throughput, or C/Wasm/MicroPython porting analysis.

*(Note: `resolveInterpretOptions` was already removed in favor of strict `InterpretOptions` on `useMachine` / `useStoreMachine`.)*

---

## 1. Hot-Path Polymorphism (Executed Per Transition / Signal Operation)

### 1.1 `send(raw, payload?)` Event Normalization
- **Locations**:
  - [src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L226-L231)
  - [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L215-L220)
  - [src/adapter.ts](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L267-L273)
- **Current Dynamic Logic**:
  Supports 3 call signatures (`send('EV')`, `send('EV', payload)`, `send({ type: 'EV', ... })`) via `typeof raw === 'string'` and `payload !== undefined`, allocating `{ type: raw, ...payload }` on 2-arg calls.
- **Cost**:
  - Two runtime branches + type-check on every `send()` call.
  - Heap allocation of `{ type: raw, ...payload }` when using the 2-arg shorthand.
  - Non-portable to C/Wasm without tagged unions.
- **Monomorphic Alternative**:
  - **Option A (Object-only)**: `send({ type: 'EV', ... })` (`raw.type` directly; eliminates both `typeof` and object spread allocation).
  - **Option B (Two-argument fixed)**: `send(eventName, payload?)` where guards/reducers/actions receive `(ctx, payload, eventName)` (0 wrapper object allocations, maps 1:1 to C `fsm_send(m, ev_id, arg)`).
- **Trade-off**: Option A breaks `robot3`'s `send('EV')` string shorthand; Option B breaks `robot3`'s `send({ type: 'EV' })` object event convention.

### 1.2 `signal(v)` Read/Write Overloading
- **Location**: [src/signals.ts](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L70-L87)
- **Current Dynamic Logic**:
  Uses rest args `(...a: [T] | [])` and `if (a.length)` to overload `s()` (read) and `s(next)` (write) on a single function.
- **Cost**:
  - Rest-parameter array allocation or argument-count check on every signal read/write.
  - Callable closures with attached `.peek` cannot be represented as plain structs in C/Wasm.
- **Monomorphic Alternative**:
  - Separate `[read, write]` tuple (`createSignal(v)` Solid-style) or `{ get(), set(v), peek() }` object.
- **Trade-off**: Calling `service.current()` and `mySig(next)` is very concise in JS/TS; `[read, write]` adds tuple destructuring boilerplate.

### 1.3 `isSignal(v)` Duck-Typing
- **Location**: [src/signals.ts](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L207-L209)
- **Current Dynamic Logic**:
  `typeof v === 'function' && 'peek' in v`.
- **Cost**: Minimal (~15 B), only called by user code if needed.
- **Monomorphic Alternative**: Omit from core or use a numeric tag if signals become structs.

---

## 2. Cold-Path Polymorphism (Machine Definition & Service Init)

### 2.1 `createMachine(initialOrStates, statesOrContext?, maybeContext?)`
- **Location**: [src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L195-L227)
- **Current Dynamic Logic**:
  Checks `typeof initialOrStates === 'string'` to shift all 3 parameters, and otherwise calls `Object.keys(states)[0]` to infer the initial state.
- **Cost**: ~40 B gzip + `Object.keys(states)` array allocation at machine creation time.
- **Monomorphic Alternative**:
  - Single signature `createMachine({ initial, states, context })` or `createMachine(states, contextInit?)` (always first key or explicit `initial`).
- **Trade-off**: Slightly breaks `robot3` 2-arg/3-arg overload parity.

### 2.2 `initContext(machine, initData, ev)`
- **Location**: [src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L60-L74)
- **Current Dynamic Logic**:
  Checks `typeof init === 'function'` (factory `(initData, ev) => ctx`) vs `typeof init === 'object'` (`Object.assign({}, init, initData)`).
- **Cost**: ~45 B gzip + shallow-clone branching on every `interpret()` call.
- **Monomorphic Alternative**:
  - Require a factory function `() => ({ ... })` only (matching `robot3`), or require a plain template object only.
- **Trade-off**: Dropping plain-object support forces users to write `() => ({ count: 0 })` instead of `{ count: 0 }`; dropping factory support prevents dynamic `initialData`/`event`-derived context.

### 2.3 `interpret(machine, optsOrCb?, maybeInit?, maybeEv?)`
- **Locations**:
  - [src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L23-L40)
  - [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L69-L85)
  - [src/adapter.ts](file:///home/syta/Documents/repos/signalFSM/src/adapter.ts#L39-L57)
- **Current Dynamic Logic**:
  Checks `typeof optsOrCb === 'function'` to support both `interpret(m, onChange, initCtx, ev)` (`robot3` style) and `interpret(m, { onChange, initialContext, event })`.
- **Cost**: ~35 B gzip per interpreter + 4-arg shifting.
- **Monomorphic Alternative**:
  - Strict 2-arg signature `interpret(machine, options?)` everywhere (matching `useMachine(machine, options?)`).
- **Trade-off**: Breaks direct 1:1 `robot3` `interpret(m, onChange, initCtx)` call-site compatibility.

### 2.4 `watch(selector, eventOrTarget, ...m)`
- **Location**: [src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L102-L120)
- **Current Dynamic Logic**:
  Checks `typeof eventOrTarget === 'object'` vs `m.length > 0` vs plain event string (`'EVENT'`), causing dual dispatch branches inside `interpret.ts` and `adapter.ts`.
- **Cost**: ~120 B gzip across `machine.ts` + `interpret.ts` + `adapter.ts`; inline transitions inside `watch()` are invisible in `stateDef.transitions`.
- **Monomorphic Alternative**:
  - Event-only `watch(selector, 'EVENT')` — always dispatches `'EVENT'` through `stateDef.transitions['EVENT']`.
- **Trade-off**: Requires declaring a matching `transition('EVENT', 'target', ...)` on the state instead of inline `watch(sel, 'target', reduce(...))`.

### 2.5 `invoke(source, ...items)` & Runtime `isMachine(res)`
- **Locations**:
  - [src/machine.ts](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L28-L35) & [L168-L185](file:///home/syta/Documents/repos/signalFSM/src/machine.ts#L168-L185)
  - [src/interpret.ts](file:///home/syta/Documents/repos/signalFSM/src/interpret.ts#L140-L175)
  - [src/minimal.ts](file:///home/syta/Documents/repos/signalFSM/src/minimal.ts#L148-L176)
- **Current Dynamic Logic**:
  `invoke` accepts either a static `MachineDef` (`_m === 1`) or a function returning `Promise | MachineDef`, checking `isMachine(res)` at runtime after calling `invokeSource`.
- **Cost**: Dynamic machine factory support requires `isMachine(res)` check on every `invoke` entry and complicates TypeScript conditional return types.
- **Monomorphic Alternative**:
  - Split `invoke(promiseFn, ...)` and `invokeMachine(machineOrFactory, ...)` (or static-only child machines).
- **Trade-off**: Adds an extra DSL export name; loses unified `robot3` `invoke()` polymorphism.

---

## 3. Effect & Adapter Polymorphism

### 3.1 `effect(fn)` Cleanup Registration
- **Locations**:
  - [src/signals.ts](file:///home/syta/Documents/repos/signalFSM/src/signals.ts#L140-L170)
  - [src/solid.ts](file:///home/syta/Documents/repos/signalFSM/src/solid.ts#L43-L52)
  - [src/preact.ts](file:///home/syta/Documents/repos/signalFSM/src/preact.ts#L36-L51)
- **Current Dynamic Logic**:
  Supports both `onCleanup(cb)` parameter and `typeof ret === 'function'` return value.
- **Cost**: ~70 B gzip across `signals.ts` and adapters; allocates `cleanups[]` array inside `preactAdapter.effect` on every run.
- **Monomorphic Alternative**:
  - Return-only cleanup `effect(() => () => teardown())` (zero `onCleanup` callback, zero `local[]` array).
- **Trade-off**: Users cannot register multiple independent cleanups via `onCleanup()` inside one `effect`.

### 3.2 `useStoreMachine` Shallow-Clone Guard
- **Location**: [src/solid.ts](file:///home/syta/Documents/repos/signalFSM/src/solid.ts#L111-L116)
- **Current Dynamic Logic**:
  `initialCtx !== null && typeof initialCtx === 'object' && !Array.isArray(initialCtx)`.
- **Cost**: Negligible (~15 B), runs once per `useStoreMachine` mount; required because `solid-js/store` expects an object/array root.

---

## 4. Priority Matrix for Future Simplification

| Priority | Target | Benefit if Simplified | Cost / Breaking Impact |
| :--- | :--- | :--- | :--- |
| **1 (Highest)** | Event-only `watch(sel, 'EVENT')` | `-120 B` gzip, simpler `enter()`, 100% inspectable graph | Drops inline `watch(sel, 'target', ...)` shorthand |
| **2** | Strict `interpret(m, options?)` | `-35 B` gzip/engine, aligns `interpret` with `useMachine` | Drops 4-arg `robot3` `interpret(m, cb, ctx, ev)` |
| **3** | Return-only `effect(() => cleanup)` | `-70 B` gzip, `0` cleanup array allocs in Preact/core | Drops `onCleanup` arg in `effect()` |
| **4** | Monomorphic `send(type, payload?)` | Eliminates `typeof` + `{ type, ... }` alloc on hot path | Breaking change for `send({ type })` callers |
| **5** | Factory-only `contextInit` + `createMachine(states, fn?)` | `-85 B` gzip, removes `Object.assign` + `Object.keys` | Drops `{ count: 0 }` object literal & `(initial, states)` overload |

