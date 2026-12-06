// %% [markdown]
// # `signalFSM` Interactive Notebook
// Run cells with `// %%` markers in VS Code / IDE Interactive Window.

// %% Imports
import {
  NO_OUTPUT,
  action,
  createMachine,
  final,
  guard,
  immediate,
  invoke,
  output,
  reduce,
  state,
  transduce,
  transition,
  watch,
} from '@signal-fsm/core';
import { effect, interpret, signal } from '@signal-fsm/signals';
import { interpret as interpretMinimal } from '@signal-fsm/minimal';
import {
  SignalFsmError,
  checkContracts,
  configureDebug,
  resetDebug,
} from '@signal-fsm/core/debug';

// %% [markdown]
// ## 1. Basics & Guards
// Counter machine with `guard()`, `reduce()`, and `action()`.

// %% 1. Basics & Guards
const actionLog: number[] = [];
const counterMachine = createMachine(
  {
    active: state(
      transition(
        'INC',
        'active',
        guard<{ count: number }>((ctx) => ctx.count < 5),
        reduce<{ count: number }, number>((ctx, delta = 1) => ({
          count: ctx.count + delta,
        })),
        action((ctx) => actionLog.push(ctx.count)),
      ),
      transition('RESET', 'active', reduce(() => ({ count: 0 }))),
      transition('LOCK', 'locked'),
    ),
    locked: final(),
  },
  () => ({ count: 0 }),
);

const counterService = interpret(counterMachine);
counterService.send('INC', 2);
counterService.send('INC', 2);
console.log('1. Basics:', {
  state: counterService.current(),
  context: counterService.context(),
  actionLog,
});

// %% [markdown]
// ## 2. Transducer Outputs (`output` & `transduce`)
// `output()` and `transduce()` emit declarative commands in declaration order and concatenate across synchronous `immediate()` hops.

// %% 2. Transducer Outputs
const checkoutMachine = createMachine(
  {
    cart: state(
      transition(
        'CHECKOUT',
        'validating',
        transduce<{ items: number }, { coupon?: string }, string>((ctx, ev) => ({
          context: { items: ctx.items },
          outputs: ev?.coupon ? [`APPLY_COUPON:${ev.coupon}`] : 'NO_COUPON',
        })),
      ),
    ),
    validating: state(
      immediate('paid', output((ctx: { items: number }) => `CHARGE:${ctx.items * 10}`)),
    ),
    paid: state(
      transition('RESET', 'cart')
    ),
  },
  () => ({ items: 3 }),
);

const checkoutService = interpret(checkoutMachine);
const emitted = checkoutService.send('CHECKOUT', { coupon: 'SAVE20' });
const afterFinal = checkoutService.send('CHECKOUT');
console.log('2. Transducer:', {
  emitted,
  outputs: checkoutService.outputs(),
  afterFinal,
  noOutputEmpty: NO_OUTPUT,
});

checkoutService.send('RESET')
checkoutService.send('CHECKOUT');
console.log('2. Transducer:', {
  outputs: checkoutService.outputs(),
  afterFinal,
  noOutputEmpty: NO_OUTPUT,
});
// %% [markdown]
// ## 3. Immediate & Watchers
// Synchronous `immediate()` routing combined with reactive `watch()` tracking an external `signal()`.

// %% 3. Immediate & Watchers
const isOnline = signal(false);

const syncMachine = createMachine({
  checking: state(
    immediate('online', guard(() => isOnline())),
    immediate('offline'),
  ),
  offline: state(
    watch(() => isOnline(), 'RECONNECT'),
    transition('RECONNECT', 'online'),
  ),
  online: state(transition('DISCONNECT', 'offline')),
});

const syncService = interpret(syncMachine);
const observedSyncStates: string[] = [];
const stopWatch = effect(() => {
  observedSyncStates.push(syncService.current());
});
isOnline(true);
stopWatch();
console.log('3. Watch & Immediate:', {
  observedSyncStates,
  afterSignal: syncService.current(),
});

// %% [markdown]
// ## 4. Async & Child Machine `invoke()`
// Unhandled events in the parent are forwarded to `service.child()`. When the child reaches `final()`, the parent transitions on `done`.

// %% 4. Async & Child Invoke
const authChild = createMachine({
  prompt: state(transition('SUBMIT', 'verified')),
  verified: final(),
});

const appMachine = createMachine(
  {
    authenticating: invoke(authChild, transition('done', 'ready')),
    ready: invoke(
      async (_ctx, _ev, { signal: abortSignal }) => {
        await Promise.resolve();
        if (abortSignal.aborted) throw new Error('Aborted');
        return { user: 'Ada Lovelace' };
      },
      transition('done', 'loaded', reduce((_ctx, ev: { data: { user: string } }) => ({
        user: ev.data.user,
      }))),
      transition('error', 'failed'),
    ),
    loaded: final(),
    failed: final(),
  },
  () => ({ user: null as string | null }),
);

const appService = interpret(appMachine);
const beforeSubmit = {
  parent: appService.current(),
  child: appService.child()?.current(),
};
appService.send('SUBMIT');
await Promise.resolve();
await Promise.resolve();
console.log('4. Invoke:', {
  beforeSubmit,
  settled: appService.current(),
  context: appService.context(),
});

// %% [markdown]
// ## 5. Debug, Contracts & Tracer (`@signal-fsm/core/debug`)
// Inspect structural graph violations with `checkContracts()`, catch `SignalFsmError`, and record `TraceMessage` events.

// %% 5. Debug, Contracts & Tracer
const traces: unknown[] = [];
configureDebug({
  validateMachine: false,
  throwOnUnhandledEvent: false,
  strictGuardReturn: true,
  wrapErrors: true,
  tracer: (msg) => traces.push(msg),
});

const broken = createMachine('start', {
  start: state(immediate('loopA')),
  loopA: state(immediate('loopB')),
  loopB: state(immediate('loopA')),
  orphan: final(),
});

const contractReport = checkContracts(broken);

const tracedMachine = createMachine(
  {
    idle: state(
      transition('GO', 'done', guard<{ ok: boolean }>((c) => c.ok), output('DISPATCHED')),
    ),
    done: final(),
  },
  () => ({ ok: true }),
);

const tracedService = interpret(tracedMachine);
tracedService.send('GO');
tracedService.send('NOPE' as never);
resetDebug();

console.log('5. Debug & Contracts:', {
  isFulfilled: contractReport.isFulfilled,
  failingCount: contractReport.failingContracts.length,
  traceCount: traces.length,
  SignalFsmErrorName: SignalFsmError.name,
});

// %% [markdown]
// ## 6. `@signal-fsm/minimal`
// Zero-signal callback-only `interpret()` from `@signal-fsm/minimal`.

// %% 6. Minimal
const pingMachine = createMachine('idle', {
  idle: state(transition('PING', 'pong', output('PONG_OUT'))),
  pong: final(),
});

const changes: Array<{ state: string; outputs: readonly unknown[] }> = [];
const minimalService = interpretMinimal(pingMachine, {
  onChange: (s) => changes.push({ state: s.current(), outputs: s.outputs() }),
});

const sent = minimalService.send('PING');
console.log('6. Minimal:', {
  sent,
  isFinal: minimalService.isFinal(),
  changes,
});
