# signalFSM (`signal-fsm`)

An ultra-performant, zero-dependency, TypeScript-first Finite State Machine library inspired by `robot3` and built natively on a **push-pull Signals graph**.

- **Zero runtime dependencies** (compact core with built-in micro-signal engine)
- **Signals all the way down**: `service.current()` and `service.context()` are native callable signals (`s()`, `s(next)`, `s.peek()`, and Svelte `{ subscribe }`)
- **Signals inside `guard`, `reduce`, `action`, and `watch`**: Read live signals without leaking subscriptions, mutate external/context signals atomically inside `batch()`, and declare reactive `watch()` auto-transitions
- **Glitch-free synchronous `immediate()` chains** & **lazy `AbortSignal` / `onCleanup` cancellation** for `invoke`
- **Multi-framework adapters**: Raw React 18/19 (`signal-fsm/react`), SolidJS (`signal-fsm/solid`), Svelte stores (`service.subscribe`), Node/Workers/Vanilla JS, or any external reactive runtime via `createInterpreter(adapter)`

---

## Core & Vanilla Usage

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

## Raw React (`signal-fsm/react`)

Uses React 18/19 `useSyncExternalStore` with `<StrictMode>` resilience and zero extra signal plugins:

```tsx
import { useMachine, useSelector } from 'signal-fsm/react';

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

## SolidJS (`signal-fsm/solid`)

Powered directly by `solid-js` primitives (`createSignal`, `createMemo`, `createComputed`, `batch`, `onCleanup`) with automatic owner disposal and optional `solid-js/store` deep reactivity:

```tsx
import { Switch, Match } from 'solid-js';
import { useMachine, useStoreMachine } from 'signal-fsm/solid';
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

## Debug & Validation (`signal-fsm/debug`)

Import `'signal-fsm/debug'` for development-time machine graph validation (unknown target states, invalid initial states, missing `'error'` handlers on Promise `invoke`) and strict unhandled-event checks, or use `configureDebug` / `enableLogging`:

```ts
import 'signal-fsm/debug';
import { enableLogging } from 'signal-fsm/debug';

enableLogging();
```

---

## Minimal Zero-Signal Runtime (`signal-fsm/minimal`)

For embedded JS runtimes, callback-only usage, or when pairing with SolidJS/Preact without bundling the built-in micro-signals engine (`3,077 B` min / `1,488 B` gzip):

```ts
import { createMachine, state, final, transition, interpret } from 'signal-fsm/minimal';

const machine = createMachine({
  idle: state(transition('NEXT', 'done')),
  done: final(),
});

const service = interpret(machine, (svc) => {
  console.log('State:', svc.current());
});

service.send('NEXT');
```

---

## Custom Signal Engines (`createInterpreter`)

Plug in `@preact/signals-core`, `@vue/reactivity`, Angular Signals, or TC39 `signal-polyfill` by implementing `SignalAdapter`:

```ts
import { createInterpreter } from 'signal-fsm/adapter';

const customInterpret = createInterpreter(mySignalAdapter);
```

---

## Development & Verification

```bash
pnpm run typecheck
pnpm test
pnpm run build
pnpm run bench
```

