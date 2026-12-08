import type { DiagramDirection } from "./graph-layout";

export interface PlaygroundExample {
  id: string;
  title: string;
  category: "Concepts" | "Tutorials" | "Cookbook";
  description: string;
  direction?: DiagramDirection;
  code: string;
  codes?: Partial<Record<string, string>>;
}

export const PLAYGROUND_EXAMPLES: PlaygroundExample[] = [
  {
    id: "fetch",
    title: "Fetch with Retries",
    category: "Tutorials",
    description: "Classic fetch machine with retry counter, guards, and final success state.",
    code: `import { createMachine, state, final, transition, reduce, guard } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

interface Context {
  retries: number;
}

const fetchMachine = createMachine<Context>(
  {
    idle: state(
      transition('FETCH', 'loading'),
    ),
    loading: state(
      transition('RESOLVE', 'success'),
      transition('REJECT', 'failure'),
    ),
    success: final(),
    failure: state(
      transition(
        'RETRY',
        'loading',
        guard((ctx) => ctx.retries < 3),
        reduce((ctx) => ({ retries: ctx.retries + 1 })),
      ),
    ),
  },
  { retries: 0 },
);

const service = interpret(fetchMachine);`,
    codes: {
      js: `import { createMachine, state, final, transition, reduce, guard } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const fetchMachine = createMachine(
  {
    idle: state(
      transition('FETCH', 'loading'),
    ),
    loading: state(
      transition('RESOLVE', 'success'),
      transition('REJECT', 'failure'),
    ),
    success: final(),
    failure: state(
      transition(
        'RETRY',
        'loading',
        guard((ctx) => ctx.retries < 3),
        reduce((ctx) => ({ retries: ctx.retries + 1 })),
      ),
    ),
  },
  { retries: 0 },
);

const service = interpret(fetchMachine);`,
      c: `#include "signalfsm.h"

typedef enum { STATE_IDLE, STATE_LOADING, STATE_SUCCESS, STATE_FAILURE } FetchState;
typedef enum { EV_FETCH, EV_RESOLVE, EV_REJECT, EV_RETRY } FetchEvent;

static bool can_retry(void *ctx, int arg) {
  return ((int *)ctx)[0] < 3;
}

static void inc_retry(void *ctx, int arg) {
  ((int *)ctx)[0] += 1;
}

/* Flash-friendly CSR transition table (0 malloc) */
static const sfsm_edge_t FETCH_EDGES[] = {
  { EV_FETCH,   STATE_LOADING, NULL,      NULL },
  { EV_RESOLVE, STATE_SUCCESS, NULL,      NULL },
  { EV_REJECT,  STATE_FAILURE, NULL,      NULL },
  { EV_RETRY,   STATE_LOADING, can_retry, inc_retry },
};`,
      python: `from signalfsm import Machine, state, final, transition, guard, reduce

fetch_machine = Machine(
    initial="idle",
    states={
        "idle": state(
            transition("FETCH", "loading"),
        ),
        "loading": state(
            transition("RESOLVE", "success"),
            transition("REJECT", "failure"),
        ),
        "success": final(),
        "failure": state(
            transition(
                "RETRY",
                "loading",
                guard(lambda ctx, _ev: ctx["retries"] < 3),
                reduce(lambda ctx, _ev: {"retries": ctx["retries"] + 1}),
            ),
        ),
    },
    context={"retries": 0},
)`,
    },
  },
  {
    id: "counter",
    title: "Guarded Counter",
    category: "Tutorials",
    description: "Counter machine with guard(), reduce(), action(), and final() lock state.",
    code: `import { createMachine, state, final, transition, guard, reduce, action } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const counterMachine = createMachine(
  {
    active: state(
      transition(
        'INC',
        'active',
        guard((ctx) => ctx.count < 5),
        reduce((ctx, payload) => ({ count: ctx.count + Number(payload ?? 1) })),
        action((ctx) => console.log('Count updated:', ctx.count)),
      ),
      transition('RESET', 'active', reduce(() => ({ count: 0 }))),
      transition('LOCK', 'locked'),
    ),
    locked: final(),
  },
  () => ({ count: 0 }),
);

const service = interpret(counterMachine);`,
  },
  {
    id: "transducer",
    title: "Checkout Transducer",
    category: "Concepts",
    description: "Declarative Mealy outputs using output() and transduce() across immediate() hops.",
    code: `import { createMachine, state, final, transition, immediate, output, transduce } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const checkoutMachine = createMachine(
  {
    cart: state(
      transition(
        'CHECKOUT',
        'validating',
        transduce((ctx, ev) => ({
          context: { items: ctx.items },
          outputs: ev?.coupon ? [\`APPLY_COUPON:\${ev.coupon}\`] : 'NO_COUPON',
        })),
      ),
    ),
    validating: state(
      immediate('paid', output((ctx) => \`CHARGE:\${ctx.items * 10}\`)),
    ),
    paid: final(),
  },
  () => ({ items: 3 }),
);

const service = interpret(checkoutMachine);`,
  },
  {
    id: "immediate-watch",
    title: "Immediate & Watchers",
    category: "Concepts",
    description: "Eventless immediate() routing combined with reactive watch() tracking a signal.",
    code: `import { createMachine, state, transition, immediate, watch, guard } from '@signal-fsm/core';
import { interpret, signal } from '@signal-fsm/signals';

const isOnline = signal(false);

const syncMachine = createMachine({
  checking: state(
    immediate('online', guard(() => isOnline())),
    immediate('offline'),
  ),
  offline: state(
    watch(() => isOnline(), 'online'),
    transition('GO_ONLINE', 'online'),
  ),
  online: state(
    transition('DISCONNECT', 'offline'),
  ),
});

const service = interpret(syncMachine);`,
  },
  {
    id: "password-meter",
    title: "Password Strength Meter",
    category: "Tutorials",
    description: "Kingly-inspired password validation FSM emitting UI command outputs.",
    code: `import { createMachine, state, transition, guard, reduce, output } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const passwordMachine = createMachine(
  {
    empty: state(
      transition(
        'INPUT',
        'weak',
        guard((_ctx, pw) => String(pw ?? '').length > 0 && String(pw ?? '').length < 8),
        reduce((_ctx, pw) => ({ password: String(pw ?? ''), strength: 'weak' })),
        output(() => ({ type: 'SET_BADGE', color: 'red', label: 'Too short' })),
      ),
      transition(
        'INPUT',
        'strong',
        guard((_ctx, pw) => String(pw ?? '').length >= 8),
        reduce((_ctx, pw) => ({ password: String(pw ?? ''), strength: 'strong' })),
        output(() => ({ type: 'SET_BADGE', color: 'green', label: 'Strong' })),
      ),
    ),
    weak: state(
      transition(
        'INPUT',
        'strong',
        guard((_ctx, pw) => String(pw ?? '').length >= 8),
        reduce((_ctx, pw) => ({ password: String(pw ?? ''), strength: 'strong' })),
        output(() => ({ type: 'SET_BADGE', color: 'green', label: 'Strong' })),
      ),
      transition('CLEAR', 'empty', reduce(() => ({ password: '', strength: 'none' }))),
    ),
    strong: state(
      transition('SUBMIT', 'submitted', output((ctx) => ({ type: 'SUBMIT_PASSWORD', length: ctx.password.length }))),
      transition('CLEAR', 'empty', reduce(() => ({ password: '', strength: 'none' }))),
    ),
    submitted: state(
      transition('RESET', 'empty', reduce(() => ({ password: '', strength: 'none' }))),
    ),
  },
  { password: '', strength: 'none' },
);

const service = interpret(passwordMachine);`,
  },
  {
    id: "child-machine",
    title: "Child Machine & History",
    category: "Concepts",
    description: "Composing an independent child machine with invokeMachine and withHistory().",
    direction: "TB",
    code: `import { createMachine, state, final, transition, invokeMachine, withHistory, reduce } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const paymentSteps = withHistory(
  createMachine({
    address: state(transition('NEXT', 'card')),
    card: state(transition('NEXT', 'confirm'), transition('BACK', 'address')),
    confirm: state(transition('PAY', 'paid'), transition('BACK', 'card')),
    paid: final(),
  }),
);

const orderMachine = createMachine(
  {
    browsing: state(transition('CHECKOUT', 'paying')),
    paying: invokeMachine(
      paymentSteps,
      transition('CANCEL', 'browsing'),
      transition('done', 'complete', reduce((ctx) => ({ ...ctx, completed: ctx.completed + 1 }))),
    ),
    complete: final(),
  },
  { completed: 0 },
);

const service = interpret(orderMachine);`,
  },
  {
    id: "pacman-ghost",
    title: "Pacman Ghost AI",
    category: "Cookbook",
    direction: "TB",
    description: "Classic Pacman ghost statechart: scatter, chase, frightened, and eaten.",
    code: `import { createMachine, state, transition, guard, reduce, output } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const ghostMachine = createMachine(
  {
    scatter: state(
      transition('MODE_TIMER', 'chase', output(() => 'TARGET_PACMAN')),
      transition('POWER_PELLET', 'frightened', reduce((ctx) => ({ ...ctx, vulnerable: true })), output(() => 'TURN_BLUE')),
    ),
    chase: state(
      transition('MODE_TIMER', 'scatter', output(() => 'RETURN_CORNER')),
      transition('POWER_PELLET', 'frightened', reduce((ctx) => ({ ...ctx, vulnerable: true })), output(() => 'TURN_BLUE')),
    ),
    frightened: state(
      transition('EATEN', 'eaten', reduce((ctx) => ({ ...ctx, vulnerable: false, score: ctx.score + 200 })), output(() => 'SHOW_EYES')),
      transition('CALM_DOWN', 'chase', reduce((ctx) => ({ ...ctx, vulnerable: false })), output(() => 'RESTORE_COLOR')),
    ),
    eaten: state(
      transition('REACH_HOME', 'scatter', guard((ctx) => !ctx.vulnerable), output(() => 'RESPAWN')),
    ),
  },
  { vulnerable: false, score: 0 },
);

const service = interpret(ghostMachine);`,
  },
  {
    id: "traffic-light",
    title: "Traffic Semaphore",
    category: "Cookbook",
    description: "Cyclic state transitions with automatic setTimeout TIMER and pedestrian crossing.",
    code: `import { createMachine, state, transition, reduce, output } from '@signal-fsm/core';
import { interpret, effect } from '@signal-fsm/signals';

const trafficMachine = createMachine(
  {
    green: state(
      transition('TIMER', 'yellow', output(() => 'PREPARE_STOP')),
      transition('PEDESTRIAN', 'yellow', reduce((ctx) => ({ ...ctx, waiting: true }))),
    ),
    yellow: state(
      transition('TIMER', 'red', output(() => 'STOP_CARS')),
    ),
    red: state(
      transition('TIMER', 'green', reduce(() => ({ waiting: false })), output(() => 'GO_CARS')),
    ),
  },
  { waiting: false },
);

const service = interpret(trafficMachine);

// Automatically dispatch TIMER on each state entry (cleans up on transition or dispose)
effect(() => {
  const current = service.current();
  const delay = current === 'yellow' ? 3000 : 6000;
  const timer = setTimeout(() => service.send('TIMER'), delay);
  return () => clearTimeout(timer);
});`,
  },
  {
    id: "auth-flow",
    title: "Authentication Flow",
    category: "Cookbook",
    description: "Login, MFA challenge, authenticated session, and logout transitions.",
    code: `import { createMachine, state, transition, guard, reduce, output } from '@signal-fsm/core';
import { interpret } from '@signal-fsm/signals';

const authMachine = createMachine(
  {
    loggedOut: state(
      transition(
        'LOGIN',
        'mfaRequired',
        guard((_ctx, ev) => Boolean(ev?.mfa)),
        reduce((_ctx, ev) => ({ user: ev?.user ?? 'guest', token: null })),
      ),
      transition(
        'LOGIN',
        'authenticated',
        reduce((_ctx, ev) => ({ user: ev?.user ?? 'alice', token: 'jwt_123' })),
        output(() => 'REDIRECT:/dashboard'),
      ),
    ),
    mfaRequired: state(
      transition('VERIFY', 'authenticated', reduce((ctx) => ({ ...ctx, token: 'jwt_mfa_456' }))),
      transition('CANCEL', 'loggedOut'),
    ),
    authenticated: state(
      transition('LOGOUT', 'loggedOut', reduce(() => ({ user: null, token: null })), output(() => 'CLEAR_SESSION')),
    ),
  },
  { user: null, token: null },
);

const service = interpret(authMachine);`,
  },
];

