# `signalFSM` Feature Guide

A practical reference for every feature across `@signal-fsm/*` packages.

---

## Packages Overview

| Package | Purpose |
| :--- | :--- |
| `@signal-fsm/core` | Signal-agnostic DSL (`createMachine`, `state`, `final`, `transition`, `immediate`, `guard`, `reduce`, `action`, `output`, `transduce`, `watch`, `invoke`, `withHistory`) and types. |
| `@signal-fsm/signals` | Built-in micro-signals (`signal`, `computed`, `effect`, `batch`, `untrack`) and `interpret(machine, options?)`. |
| `@signal-fsm/minimal` | Zero-signal callback-only `interpret(machine, options?)` and DSL re-exports. |
| `@signal-fsm/core/adapter` | `createInterpreter(SignalAdapter)` for custom reactive engines. |
| `@signal-fsm/core/debug` | Opt-in structural contracts (`checkContracts`), `SignalFsmError`, and `TraceMessage` `tracer`. |
| `@signal-fsm/react` | `useMachine`, `useSelector` for React 18/19. |
| `@signal-fsm/solid` | `interpretSolid`, `useMachine`, `useStoreMachine` for SolidJS. |
| `@signal-fsm/preact` | `interpretPreact`, `useMachine` for Preact Signals. |
| `@signal-fsm/vue` | `interpretVue`, `useMachine` for Vue 3 Reactivity. |
| `@signal-fsm/wasm` | Wasm-compiled CSR state engine (`compileWasmMachine`, `interpretWasm`). |

---

## 1. Machines, States & Context

Use `createMachine`, `state`, and `final` from `@signal-fsm/core`, and `interpret` from `@signal-fsm/signals`:

```ts
import { createMachine, final, state, transition } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const toggleMachine = createMachine(
  {
    off: state(transition('TOGGLE', 'on')),
    on: state(transition('TOGGLE', 'off')),
  },
  // Optional context factory or static template object
  (initial?: { count?: number }) => ({ count: initial?.count ?? 0 }),
);

const service = interpret(toggleMachine, {
  initialContext: { count: 1 },
});

service.current(); // 'off'
service.context(); // { count: 1 }
service.send('TOGGLE');
service.current(); // 'on'
```

Use `createMachine('initialName', states, contextInit)` when the initial state is not the first key in `states`, and `final()` for terminal states (`service.isFinal()` becomes `true`).

---

## 2. Transitions, Guards, Reducers & Actions

Modifiers run in exact declaration order:
- `guard(fn)`: blocks the transition unless `fn(context, event)` returns truthy.
- `reduce(fn)`: pure function returning the next `context`.
- `action(fn)`: side-effect callback whose return value is discarded.

```ts
import { action, createMachine, final, guard, reduce, state, transition } from '@signal-fsm/core';

const counterMachine = createMachine(
  {
    active: state(
      transition(
        'INC',
        'active',
        guard<{ count: number }>((ctx) => ctx.count < 10),
        reduce<{ count: number }, number>((ctx, delta = 1) => ({
          count: ctx.count + delta,
        })),
        action((ctx) => console.log('New count:', ctx.count)),
      ),
      transition('FINISH', 'done'),
    ),
    done: final(),
  },
  () => ({ count: 0 }),
);
```

---

## 3. Transducer Outputs (`output`, `transduce`, `NO_OUTPUT`)

Emit declarative outputs/commands without mutating context or mixing side effects into the machine:
- `output(fnOrValue)`: emits a single output value (static or computed from `(ctx, ev)`).
- `transduce(fn)`: Kingly-style modifier returning `{ context, outputs? }`.
- `service.send(event, payload)` returns:
  - `null` if no transition fired (unhandled event or all guards failed).
  - `NO_OUTPUT` (`[]`, shared zero-allocation sentinel) if a transition fired with no outputs.
  - `[...]` array of emitted outputs (concatenated across synchronous `immediate` and child `done` hops).
- `service.outputs()` reactively exposes the latest settled outputs.

```ts
import { NO_OUTPUT, createMachine, final, output, state, transduce, transition } from '@signal-fsm/core';
import { effect, interpret } from '@signal-fsm/signals';

const machine = createMachine(
  {
    idle: state(
      transition(
        'SUBMIT',
        'submitted',
        transduce<{ total: number }, { amount: number }, string>((ctx, ev) => ({
          context: { total: ctx.total + ev.amount },
          outputs: [`CHARGED:${ev.amount}`],
        })),
        output('NOTIFY_USER'),
      ),
    ),
    submitted: final(),
  },
  () => ({ total: 0 }),
);

const service = interpret(machine);
const stop = effect(() => {
  console.log('Latest outputs:', service.outputs());
});

const cmds = service.send('SUBMIT', { amount: 50 });
// cmds === ['CHARGED:50', 'NOTIFY_USER']
// cmds === NO_OUTPUT when a transition emits nothing
// cmds === null when blocked by a guard or unhandled
stop();
```

---

## 4. Immediate (Eventless) Transitions

`immediate(target, ...modifiers)` is evaluated synchronously upon entering a state before reactive subscribers flush:

```ts
import { createMachine, final, guard, immediate, state } from '@signal-fsm/core';

const router = createMachine(
  {
    checking: state(
      immediate('dashboard', guard<{ loggedIn: boolean }>((ctx) => ctx.loggedIn)),
      immediate('login'),
    ),
    dashboard: final(),
    login: final(),
  },
  () => ({ loggedIn: true }),
);
```

---

## 5. Reactive Watchers (`watch`)

`watch(selector, target, ...modifiers)` tracks reactive signals inside `selector(context)` and automatically transitions to `target` when the selected value becomes truthy:

```ts
import { createMachine, final, state, watch } from '@signal-fsm/core';
import { interpret, signal } from '@signal-fsm/signals';

const online = signal(false);

const syncMachine = createMachine({
  offline: state(
    watch(() => online(), 'synced'),
  ),
  synced: final(),
});

const service = interpret(syncMachine);
online(true); // Automatically transitions to 'synced'
```

---

## 6. Async & Child Machine Invocations (`invoke`)

`invoke` runs an async function (with lazy `AbortSignal` and `onCleanup`) or supervises a child `MachineDef` on state entry:

```ts
import { createMachine, final, invoke, reduce, state, transition } from '@signal-fsm/core';

const fetchMachine = createMachine(
  {
    loading: invoke(
      async (_ctx, _ev, { signal, onCleanup }) => {
        onCleanup(() => console.log('Cleaned up'));
        const res = await fetch('/api/data', { signal });
        return res.json();
      },
      transition('done', 'ready', reduce((_ctx, ev: { data: unknown }) => ({ data: ev.data }))),
      transition('error', 'failed', reduce((_ctx, ev: { error: unknown }) => ({ error: ev.error }))),
    ),
    ready: final(),
    failed: final(),
  },
  () => ({ data: null as unknown, error: null as unknown }),
);
```

When invoking a child `MachineDef` (`invoke(childMachine, transition('done', 'next'))`), unhandled events in the parent are automatically forwarded to `service.child()`, and when the child reaches a `final()` state, the parent receives `'done'` with `{ type: 'done', data: childContext }`.

### History Memory (`withHistory`)

Wrap any `MachineDef` with `withHistory(machine)` to remember its last active non-final state across parent exits/disposals and resume from that state on re-entry (automatically resetting to `machine.initial` once the child reaches a `final()` state):

```ts
import { createMachine, final, invokeMachine, state, transition, withHistory } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const wizard = withHistory(
  createMachine('step1', {
    step1: state(transition('NEXT', 'step2')),
    step2: state(transition('FINISH', 'done')),
    done: final(),
  }),
);

const app = createMachine('idle', {
  idle: state(transition('RESUME', 'working')),
  working: invokeMachine(wizard, transition('PAUSE', 'idle'), transition('done', 'completed')),
  completed: final(),
});

const svc = interpret(app);
svc.send('RESUME'); // child -> 'step1'
svc.send('NEXT');   // child -> 'step2'
svc.send('PAUSE');  // parent -> 'idle' ('step2' saved)
svc.send('RESUME'); // child resumes at 'step2'
```

---

## 7. Minimal & Custom Adapter Interpreters

- **Zero-Signal Minimal (`@signal-fsm/minimal`)**:

```ts
import { createMachine, final, interpret, state, transition } from '@signal-fsm/minimal';

const m = createMachine('a', {
  a: state(transition('NEXT', 'b')),
  b: final(),
});

const svc = interpret(m, {
  onChange: (s) => console.log(s.current()),
});
svc.send('NEXT');
```

- **Custom Signal Adapter (`@signal-fsm/core/adapter`)**:

```ts
import { createInterpreter } from '@signal-fsm/core/adapter';
import type { SignalAdapter } from '@signal-fsm/core';

const interpretCustom = createInterpreter(mySignalAdapter satisfies SignalAdapter);
```

---

## 8. Framework & Wasm Bindings

- **React (`@signal-fsm/react`)**: `const [snap, send, service] = useMachine(machine, options)` and `useSelector(service, selector)`.
- **SolidJS (`@signal-fsm/solid`)**: `const service = useMachine(machine, options)` (or `useStoreMachine` for fine-grained store updates).
- **Preact (`@signal-fsm/preact`)**: `const service = useMachine(machine, options)`.
- **Vue (`@signal-fsm/vue`)**: `const service = useMachine(machine, options)`.
- **Wasm (`@signal-fsm/wasm`)**: `const service = await loadWasm().then((w) => interpretWasm(w, machine, options))`.

---

## 9. Debugging, Contracts, Error Enrichment & Tracer (`@signal-fsm/core/debug`)

All debugging tools are isolated in `@signal-fsm/core/debug` with zero overhead when not imported:

```ts
import { createMachine, final, guard, state, transition } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';
import {
  SignalFsmError,
  checkContracts,
  configureDebug,
  createConsoleTracer,
  resetDebug,
} from '@signal-fsm/core/debug';

// Configure validation, strict guard checks, error wrapping, and structured tracing
configureDebug({
  validateMachine: true,       // true (throw) | 'warn' | false
  throwOnUnhandledEvent: true, // throws when no transition exists for an event
  strictGuardReturn: true,     // throws SignalFsmError if a guard returns non-boolean
  wrapErrors: true,            // wraps thrown guard/modifier errors in SignalFsmError
  tracer: createConsoleTracer(), // or custom (msg: TraceMessage) => void
});

const machine = createMachine({
  idle: state(transition('GO', 'done', guard(() => true))),
  done: final(),
});

// Run static structural contract checks on demand
const report = checkContracts(machine);
// report.isFulfilled === true

const service = interpret(machine);
try {
  service.send('GO');
} catch (err) {
  if (err instanceof SignalFsmError) {
    console.error(err.code, err.state, err.event, err.probableCause);
  }
}

// Clear all debug hooks (e.g. in test afterEach)
resetDebug();
```

