# Packages, Adapters & Language Targets

Detailed usage examples for every package in the `signalFSM` workspace and every native language target.

- **Core & Umbrella**: [`@signal-fsm/core`](./packages/core) / [`signal-fsm`](./package.json)
- **Framework Packages**: [`@signal-fsm/react`](./packages/react), [`@signal-fsm/solid`](./packages/solid), [`@signal-fsm/preact`](./packages/preact), [`@signal-fsm/vue`](./packages/vue)
- **WebAssembly**: [`@signal-fsm/wasm`](./packages/wasm)
- **Native Targets**: [C99 (`targets/c`)](./targets/c), [MicroPython / Python (`targets/micropython`)](./targets/micropython)

---

## Package Matrix

| Package                | Purpose                                                             | Peer / Runtime Dependencies   |
| ---------------------- | ------------------------------------------------------------------- | ----------------------------- |
| `@signal-fsm/core`     | Core FSM DSL, `withHistory`, `compat`, `adapter`, `debug`           | None                          |
| `@signal-fsm/signals`  | Built-in micro-signals (`signal`, `computed`, `effect`) & `interpret` | `@signal-fsm/core`            |
| `@signal-fsm/minimal`  | Zero-signal callback-only `interpret()` + minimal DSL               | `@signal-fsm/core`            |
| `@signal-fsm/react`    | `useMachine`, `useSelector` via `useSyncExternalStore`              | `react >= 18`                 |
| `@signal-fsm/solid`    | `solidAdapter`, `interpretSolid`, `useMachine`, `useStoreMachine`   | `solid-js >= 1.7`             |
| `@signal-fsm/preact`   | `preactAdapter`, `interpretPreact`, `useMachine`                    | `@preact/signals-core >= 1.5` |
| `@signal-fsm/vue`      | `vueAdapter`, `interpretVue`, `useMachine`                          | `@vue/reactivity >= 3.4`      |
| `@signal-fsm/svelte`   | `toSvelteStore(service)` Svelte store contract wrapper              | `@signal-fsm/core`            |
| `@signal-fsm/wasm`     | Clang-compiled C99 `.wasm` core + browser expansion                 | `@signal-fsm/core`            |

---

## Core & Vanilla JS (`@signal-fsm/core` + `@signal-fsm/signals`)

```ts
import {
  createMachine,
  state,
  final,
  transition,
  guard,
  reduce,
  action,
  invoke,
  watch,
} from '@signal-fsm/core';
import { interpret, signal, effect } from '@signal-fsm/signals';

const isOnline = signal(true);

const machine = createMachine(
  {
    idle: state(
      watch(() => !isOnline(), 'offline'),
      transition(
        'FETCH',
        'loading',
        guard(() => isOnline()),
      ),
    ),
    loading: invoke(
      async (ctx, _ev, meta) => {
        const res = await fetch(`/api/users/${ctx.userId}`, { signal: meta.signal });
        if (!res.ok) throw new Error('Network error');
        return res.json();
      },
      transition(
        'done',
        'loaded',
        reduce((ctx, ev: { data: { name: string } }) => ({ ...ctx, user: ev.data })),
      ),
      transition(
        'error',
        'failed',
        reduce((ctx, ev: { error: Error }) => ({ ...ctx, error: ev.error.message })),
      ),
      transition('CANCEL', 'idle'), // Automatically aborts meta.signal
    ),
    loaded: state(
      transition(
        'NEXT',
        'loading',
        action((ctx) => ctx.clicks(ctx.clicks() + 1)),
        reduce((ctx) => ({ ...ctx, userId: ctx.userId + 1 })),
      ),
    ),
    failed: state(transition('RETRY', 'loading')),
    offline: final(),
  },
  () => ({
    userId: 1,
    user: null as { name: string } | null,
    error: null as string | null,
    clicks: signal(0),
  }),
);

const service = interpret(machine);

const stop = effect(() => {
  console.log(service.current(), service.context().userId, service.context().clicks());
});

service.send('FETCH');
service.dispose();
stop();
```

---

## React (`@signal-fsm/react` / `signal-fsm/react`)

Uses React 18/19 `useSyncExternalStore` with `<StrictMode>` resilience and zero extra signal Babel/compiler plugins:

```tsx
import { useMachine, useSelector } from '@signal-fsm/react';
import { machine } from './machine';

export function UserProfile() {
  const { current, context, matches, send, service } = useMachine(machine);
  const clicks = useSelector(service, (s) => s.context().clicks());

  return (
    <div>
      <h3>User #{context.userId} ({current}) — clicks: {clicks}</h3>
      {matches('idle') && <button onClick={() => send('FETCH')}>Load</button>}
      {matches('loading') && <button onClick={() => send('CANCEL')}>Cancel</button>}
      {matches('loaded') && <button onClick={() => send('NEXT')}>Next</button>}
    </div>
  );
}
```

---

## SolidJS (`@signal-fsm/solid` / `signal-fsm/solid`)

Powered by `solid-js` primitives (`createSignal`, `createMemo`, `createComputed`, `batch`, `onCleanup`) with automatic owner disposal and optional `solid-js/store` deep reactivity:

```tsx
import { Switch, Match } from 'solid-js';
import { useMachine, useStoreMachine } from '@signal-fsm/solid';
import { machine } from './machine';

export function UserProfile() {
  // Signal context: current() and context()
  const { current, context, send } = useMachine(machine);

  // Or deep-reactive solid-js/store context via reconcile():
  // const { current, context, send } = useStoreMachine(machine);

  return (
    <Switch>
      <Match when={current() === 'idle'}>
        <button onClick={() => send('FETCH')}>Load #{context().userId}</button>
      </Match>
      <Match when={current() === 'loading'}>
        <button onClick={() => send('CANCEL')}>Cancel</button>
      </Match>
    </Switch>
  );
}
```

---

## Preact Signals (`@signal-fsm/preact` / `signal-fsm/preact`)

```ts
import { createMachine, state, final, transition } from '@signal-fsm/core/minimal';
import { useMachine } from '@signal-fsm/preact';

const machine = createMachine('idle', {
  idle: state(transition('GO', 'done')),
  done: final(),
});

const service = useMachine(machine);
service.send('GO');
```

---

## Vue 3 Reactivity (`@signal-fsm/vue` / `signal-fsm/vue`)

Backed by `@vue/reactivity` (`shallowRef`, `computed`, `effect`, `stop`) with automatic `onScopeDispose` cleanup:

```ts
import { effect } from '@vue/reactivity';
import { createMachine, state, final, transition } from '@signal-fsm/core/minimal';
import { useMachine } from '@signal-fsm/vue';

const machine = createMachine('idle', {
  idle: state(transition('GO', 'done')),
  done: final(),
});

const service = useMachine(machine);
effect(() => console.log(service.current(), service.isFinal()));
service.send('GO');
```

---

## WebAssembly + Browser (`@signal-fsm/wasm`)

Compiles `targets/c/signalfsm.c` + `wasm_bridge.c` via `clang --target=wasm32 -Oz -nostdlib` + `wasm-ld` (`3,981 B` `.wasm`) and bridges it to browser APIs:
- `loadSignalFsmWasm()` — instantiates the `.wasm` module (zero-config embedded bytes or streaming `Response`).
- `createSignalRuntime(minSubscribers)` — multi-word bitset signal engine in growable Wasm linear memory (no 32/64 subscriber limit).
- `interpretWasm(wasm, machine)` — compiles string-based `MachineDef`s to Wasm CSR tables while supporting unlimited JS subscribers, `watch()`, `Promise` + `AbortController` `invoke`, and nested child machines.

```ts
import { createMachine, state, final, transition } from '@signal-fsm/core';
import { loadSignalFsmWasm, interpretWasm } from '@signal-fsm/wasm';

const wasm = await loadSignalFsmWasm();
const machine = createMachine({
  idle: state(transition('GO', 'done')),
  done: final(),
});

const service = interpretWasm(wasm, machine);
service.send('GO');
```

---

## Minimal Zero-Signal Runtime (`@signal-fsm/core/minimal` / `signal-fsm/minimal`)

For embedded JS runtimes, callback-only usage, or pairing with external adapters without bundling the built-in micro-signals engine (`2,689 B` min / `1,298 B` gzip):

```ts
import { createMachine, state, final, transition, interpret } from '@signal-fsm/core/minimal';

const machine = createMachine('idle', {
  idle: state(transition('NEXT', 'done')),
  done: final(),
});

const service = interpret(machine, {
  onChange: (svc) => console.log('State:', svc.current()),
});

service.send('NEXT');
```

---

## Custom Signal Engines (`createInterpreter`)

Plug in any reactive library by implementing `SignalAdapter`:

```ts
import { createInterpreter } from '@signal-fsm/core/adapter';

const customInterpret = createInterpreter(mySignalAdapter);
```

---

## Debug & Validation (`@signal-fsm/core/debug` / `signal-fsm/debug`)

Import `'@signal-fsm/core/debug'` (or `'signal-fsm/debug'`) for development-time machine graph validation (unknown target states, invalid initial states, missing `'error'` handlers on Promise `invoke`) and unhandled-event checks, or use `configureDebug` / `enableLogging`:

```ts
import 'signal-fsm/debug';
import { enableLogging } from 'signal-fsm/debug';

enableLogging();
```

---

## C99 Target (`targets/c`)

Standalone C99 (`signalfsm.h`, `signalfsm.c`) with zero `malloc`, Flash-friendly CSR tables (`SfsmState`, `SfsmTransition`), `uint16_t epoch` async guards (`sfsm_resolve`), pre-allocated child slots, and multi-word bitset signals (`SfsmRuntime`, `SfsmSignal`, `__builtin_ctz`).

```bash
pnpm run test:c
# or directly:
make -C tests/c test
```

---

## MicroPython / Python Target (`targets/micropython`)

Single-file `signalfsm.py` compatible with both MicroPython and CPython 3.8+, using `__slots__`, zero `set()` allocations, arbitrary-precision `int` bitmask signals (`mask & -mask`), CSR `MachineDef`, and in-place `ctx` mutation.

```bash
pnpm run test:py
# or directly:
python3 -m unittest discover -s tests/micropython -p "test_*.py" -v
```

