# signalFSM (`signal-fsm` / `@signal-fsm/core`)

An ultra-performant, zero-dependency, TypeScript-first Finite State Machine library inspired by `robot3` and built natively on a **push-pull Signals graph**.

- **Zero runtime dependencies** & **ES2015 ESM + CJS** builds (`Set`, `Symbol.for`, and `AbortController` excluded from core)
- **Signals all the way down**: `service.current()` and `service.context()` are native callable signals (`s()`, `s(next)`, `s.peek()`, and Svelte `{ subscribe }`)
- **Signals inside `guard`, `reduce`, `action`, and `watch`**: Read live signals without leaking subscriptions, mutate external/context signals atomically inside `batch()`, and declare reactive `watch()` auto-transitions
- **Glitch-free synchronous `immediate()` chains** & **lazy `AbortSignal` / `onCleanup` cancellation** for `invoke`
- **Modular packages + umbrella `signal-fsm`**:
  - Core: `@signal-fsm/core` (or `signal-fsm` — with `./minimal`, `./compat`, `./adapter`, `./debug`)
  - React 18/19: `@signal-fsm/react` (`signal-fsm/react`)
  - SolidJS: `@signal-fsm/solid` (`signal-fsm/solid`)
  - Preact Signals: `@signal-fsm/preact` (`signal-fsm/preact`)
  - Vue 3 Reactivity: `@signal-fsm/vue` (`signal-fsm/vue`)
  - Custom runtimes: `createInterpreter(adapter)` via `@signal-fsm/core/adapter` (`signal-fsm/adapter`)

---

## Packages

| Package              | Umbrella Subpath    | Purpose                                                           |
| -------------------- | ------------------- | ----------------------------------------------------------------- |
| `@signal-fsm/core`   | `signal-fsm`        | Core FSM, micro-signals, `compat`, `minimal`, `adapter`, `debug`  |
| `@signal-fsm/react`  | `signal-fsm/react`  | `useMachine`, `useSelector` via `useSyncExternalStore`            |
| `@signal-fsm/solid`  | `signal-fsm/solid`  | `solidAdapter`, `interpretSolid`, `useMachine`, `useStoreMachine` |
| `@signal-fsm/preact` | `signal-fsm/preact` | `preactAdapter`, `interpretPreact`, `useMachine`                  |
| `@signal-fsm/vue`    | `signal-fsm/vue`    | `vueAdapter`, `interpretVue`, `useMachine` (`@vue/reactivity`)    |

---

## Core & Vanilla Usage (`signal-fsm` / `@signal-fsm/core`)

| Package              | Umbrella Subpath    | Purpose                                                           |
| -------------------- | ------------------- | ----------------------------------------------------------------- |
| `@signal-fsm/core`   | `signal-fsm`        | Core FSM, micro-signals, `compat`, `minimal`, `adapter`, `debug`  |
| `@signal-fsm/react`  | `signal-fsm/react`  | `useMachine`, `useSelector` via `useSyncExternalStore`            |
| `@signal-fsm/solid`  | `signal-fsm/solid`  | `solidAdapter`, `interpretSolid`, `useMachine`, `useStoreMachine` |
| `@signal-fsm/preact` | `signal-fsm/preact` | `preactAdapter`, `interpretPreact`, `useMachine`                  |
| `@signal-fsm/vue`    | `signal-fsm/vue`    | `vueAdapter`, `interpretVue`, `useMachine` (`@vue/reactivity`)    |

---

## Core & Vanilla Usage (`signal-fsm` / `@signal-fsm/core`)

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
  interpret,
  signal,
  effect,
} from 'signal-fsm';

const isOnline = signal(true);

const userMachine = createMachine(
  {
    idle: state(
      watch(() => !isOnline(), 'OFFLINE'),
      transition(
        'FETCH',
        'loading',
        guard(() => isOnline()),
      ),
      transition('OFFLINE', 'offline'),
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

const service = interpret(userMachine);

const stop = effect(() => {
  console.log(service.current(), service.context().userId, service.context().clicks());
});

service.send('FETCH');
// Clean up active invocations, child machines, and watchers:
service.dispose();
stop();
```

---

## React (`@signal-fsm/react` / `signal-fsm/react`)

Uses React 18/19 `useSyncExternalStore` with `<StrictMode>` resilience and zero extra signal plugins:

```tsx
import { useMachine, useSelector } from '@signal-fsm/react';

export function UserProfile() {
  const { current, context, matches, send, service } = useMachine(userMachine);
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

Powered directly by `solid-js` primitives (`createSignal`, `createMemo`, `createComputed`, `batch`, `onCleanup`) with automatic owner disposal and optional `solid-js/store` deep reactivity:

```tsx
import { Switch, Match } from 'solid-js';
import { useMachine, useStoreMachine } from '@signal-fsm/solid';
import { userMachine } from './userMachine';

export function UserProfile() {
  // Signal context: current() and context()
  const { current, context, send } = useMachine(userMachine);

  // Or deep-reactive solid-js/store context via reconcile():
  // const { current, context, send } = useStoreMachine(userMachine);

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

## Debug & Validation (`@signal-fsm/core/debug` / `signal-fsm/debug`)

Import `'@signal-fsm/core/debug'` (or `'signal-fsm/debug'`) for development-time machine graph validation (unknown target states, invalid initial states, missing `'error'` handlers on Promise `invoke`) and unhandled-event checks, or use `configureDebug` / `enableLogging`:

```ts
import 'signal-fsm/debug';
import { enableLogging } from 'signal-fsm/debug';

enableLogging();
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

## Bundle Sizes (`pnpm run size:report`)

Measured with `esbuild` minification (see [sizes.json](./sizes.json)):

| Scenario                            | Minified |    Gzip |  Brotli | External                     |
| ----------------------------------- | -------: | ------: | ------: | ---------------------------- |
| `vanilla-core-callback` (`minimal`) |  2,689 B | 1,298 B | 1,196 B | none                         |
| `vanilla-signals` (`signal-fsm`)    |  5,187 B | 2,324 B | 2,149 B | none                         |
| `svelte-store`                      |  5,131 B | 2,299 B | 2,120 B | none                         |
| `vue-reactivity`                    |  3,943 B | 1,796 B | 1,664 B | `@vue/reactivity`            |
| `preact-signals`                    |  4,200 B | 1,914 B | 1,779 B | `@preact/signals-core`       |
| `solid`                             |  4,463 B | 2,043 B | 1,907 B | `solid-js`, `solid-js/store` |
| `react-signals`                     |  7,728 B | 3,158 B | 2,905 B | `react`                      |

---

## Development & Verification

```bash
pnpm run typecheck
pnpm test
pnpm run build
pnpm run bench
pnpm run size:report
```
