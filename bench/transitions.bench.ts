import { bench, describe } from 'vitest';
import {
  action as signalAction,
  final as signalFinal,
  guard as signalGuard,
  immediate as signalImmediate,
  reduce as signalReduce,
  state as signalState,
  transition as signalTransition,
} from '@signalfsm/core';
import { createMachine as createSignalMachine, invoke as signalInvoke } from '@signalfsm/core/compat';
import { effect as signalEffect, interpret as interpretSignal } from '@signalfsm/signals';
import {
  createMachine as createCoreMachine,
  final as coreFinal,
  interpret as interpretCore,
  state as coreState,
  transition as coreTransition,
} from '@signalfsm/minimal';
import {
  action as robotAction,
  createMachine as createRobotMachine,
  guard as robotGuard,
  immediate as robotImmediate,
  interpret as interpretRobot,
  invoke as robotInvoke,
  reduce as robotReduce,
  state as robotState,
  transition as robotTransition,
  // @ts-expect-error JS reference module without declaration file
} from '../robot/packages/core/machine.js';

describe('1. Ping-pong transition throughput (no modifiers)', () => {
  const sigMachine = createSignalMachine({
    ping: signalState(signalTransition('NEXT', 'pong')),
    pong: signalState(signalTransition('NEXT', 'ping')),
  });
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine({
    ping: robotState(robotTransition('NEXT', 'pong')),
    pong: robotState(robotTransition('NEXT', 'ping')),
  });
  const robService = interpretRobot(robMachine, () => { });

  const coreMachine = createCoreMachine('ping', {
    ping: coreState(coreTransition('NEXT', 'pong')),
    pong: coreState(coreTransition('NEXT', 'ping')),
  });
  const coreService = interpretCore(coreMachine);

  bench('signalFSM: send("NEXT")', () => {
    sigService.send('NEXT');
  });

  bench('signalFSM/core: send("NEXT")', () => {
    coreService.send('NEXT');
  });

  bench('robot3: send("NEXT")', () => {
    robService.send('NEXT');
  });
});

describe('2. Multi-guard + multi-reducer pipeline', () => {
  const sigMachine = createSignalMachine(
    {
      active: signalState(
        signalTransition(
          'INC',
          'active',
          signalGuard((ctx) => ctx.count >= 0),
          signalGuard((ctx) => ctx.enabled),
          signalReduce((ctx) => ({ ...ctx, count: ctx.count + 1 })),
          signalReduce((ctx) => ({ ...ctx, lastUpdated: ctx.count })),
        ),
      ),
    },
    () => ({ count: 0, lastUpdated: 0, enabled: true }),
  );
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine(
    {
      active: robotState(
        robotTransition(
          'INC',
          'active',
          robotGuard((ctx: { count: number }) => ctx.count >= 0),
          robotGuard((ctx: { enabled: boolean }) => ctx.enabled),
          robotReduce((ctx: { count: number; lastUpdated: number; enabled: boolean }) => ({
            ...ctx,
            count: ctx.count + 1,
          })),
          robotReduce((ctx: { count: number; lastUpdated: number; enabled: boolean }) => ({
            ...ctx,
            lastUpdated: ctx.count,
          })),
        ),
      ),
    },
    () => ({ count: 0, lastUpdated: 0, enabled: true }),
  );
  const robService = interpretRobot(robMachine, () => { });

  bench('signalFSM: 2 guards + 2 reducers', () => {
    sigService.send('INC');
  });

  bench('robot3: 2 guards + 2 reducers', () => {
    robService.send('INC');
  });
});

describe('3. Object event payload dispatch', () => {
  const sigMachine = createSignalMachine(
    {
      idle: signalState(
        signalTransition(
          'ADD',
          'idle',
          signalReduce((ctx, ev: { amount: number }) => ({ total: ctx.total + ev.amount })),
        ),
      ),
    },
    () => ({ total: 0 }),
  );
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine(
    {
      idle: robotState(
        robotTransition(
          'ADD',
          'idle',
          robotReduce((ctx: { total: number }, ev: { amount: number }) => ({
            total: ctx.total + ev.amount,
          })),
        ),
      ),
    },
    () => ({ total: 0 }),
  );
  const robService = interpretRobot(robMachine, () => { });

  bench('signalFSM: send("ADD", { amount: 5 })', () => {
    sigService.send('ADD', { amount: 5 });
  });

  bench('robot3: send({ type: "ADD", amount: 5 })', () => {
    robService.send({ type: 'ADD', amount: 5 });
  });
});

describe('4. Action side-effect transitions', () => {
  let sigHits = 0;
  let robHits = 0;

  const sigMachine = createSignalMachine({
    a: signalState(signalTransition('GO', 'b', signalAction(() => sigHits++))),
    b: signalState(signalTransition('GO', 'a', signalAction(() => sigHits++))),
  });
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine({
    a: robotState(robotTransition('GO', 'b', robotAction(() => robHits++))),
    b: robotState(robotTransition('GO', 'a', robotAction(() => robHits++))),
  });
  const robService = interpretRobot(robMachine, () => { });

  bench('signalFSM: transition with action()', () => {
    sigService.send('GO');
  });

  bench('robot3: transition with action()', () => {
    robService.send('GO');
  });
});

describe('5. Multi-hop immediate transition chain (start -> hop1 -> hop2 -> start)', () => {
  const sigMachine = createSignalMachine({
    start: signalState(signalTransition('RUN', 'hop1')),
    hop1: signalState(signalImmediate('hop2')),
    hop2: signalState(signalImmediate('start')),
  });
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine({
    start: robotState(robotTransition('RUN', 'hop1')),
    hop1: robotState(robotImmediate('hop2')),
    hop2: robotState(robotImmediate('start')),
  });
  const robService = interpretRobot(robMachine, () => { });

  bench('signalFSM: 2-hop immediate chain', () => {
    sigService.send('RUN');
  });

  bench('robot3: 2-hop immediate chain', () => {
    robService.send('RUN');
  });
});

describe('6. Reactive subscriber notification (effect vs onChange)', () => {
  let sigObserved = '';
  const sigMachine = createSignalMachine({
    on: signalState(signalTransition('TOGGLE', 'off')),
    off: signalState(signalTransition('TOGGLE', 'on')),
  });
  const sigService = interpretSignal(sigMachine);
  signalEffect(() => {
    sigObserved = sigService.current();
  });

  let robObserved = '';
  const robMachine = createRobotMachine({
    on: robotState(robotTransition('TOGGLE', 'off')),
    off: robotState(robotTransition('TOGGLE', 'on')),
  });
  const robService = interpretRobot(robMachine, (s: { machine: { current: string } }) => {
    robObserved = s.machine.current;
  });

  bench('signalFSM: send() + effect()', () => {
    sigService.send('TOGGLE');
    void sigObserved;
  });

  bench('robot3: send() + onChange()', () => {
    robService.send('TOGGLE');
    void robObserved;
  });
});

describe('7. Nested child machine invoke cycle', () => {
  const sigChild = createSignalMachine({
    step1: signalState(signalTransition('FINISH', 'done')),
    done: signalFinal(),
  });
  const sigParent = createSignalMachine({
    idle: signalState(signalTransition('START', 'running')),
    running: signalInvoke(sigChild, signalTransition('done', 'idle')),
  });
  const sigService = interpretSignal(sigParent);

  const robChild = createRobotMachine({
    step1: robotState(robotTransition('FINISH', 'done')),
    done: robotState(),
  });
  const robParent = createRobotMachine({
    idle: robotState(robotTransition('START', 'running')),
    running: robotInvoke(robChild, robotTransition('done', 'idle')),
  });
  const robService = interpretRobot(robParent, () => { });

  bench('signalFSM: enter child + finish child -> parent', () => {
    sigService.send('START');
    sigService.child()?.send('FINISH');
  });

  bench('robot3: enter child + finish child -> parent', () => {
    robService.send('START');
    robService.child.send('FINISH');
  });
});

describe('8. Async Promise invoke cycle', () => {
  const resolved = Promise.resolve(42);

  const sigMachine = createSignalMachine(
    {
      idle: signalState(signalTransition('FETCH', 'loading')),
      loading: signalInvoke(
        () => resolved,
        signalTransition(
          'done',
          'idle',
          signalReduce((ctx, ev: { data: number }) => ({ value: ctx.value + ev.data })),
        ),
      ),
    },
    () => ({ value: 0 }),
  );
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine(
    {
      idle: robotState(robotTransition('FETCH', 'loading')),
      loading: robotInvoke(
        () => resolved,
        robotTransition(
          'done',
          'idle',
          robotReduce((ctx: { value: number }, ev: { data: number }) => ({
            value: ctx.value + ev.data,
          })),
        ),
      ),
    },
    () => ({ value: 0 }),
  );
  const robService = interpretRobot(robMachine, () => { });

  bench('signalFSM: invoke Promise -> done', async () => {
    sigService.send('FETCH');
    await resolved;
  });

  bench('robot3: invoke Promise -> done', async () => {
    robService.send('FETCH');
    await resolved;
  });
});

describe('9. Service instantiation + initial transition', () => {
  const sigMachine = createSignalMachine(
    {
      idle: signalState(signalTransition('GO', 'done')),
      done: signalFinal(),
    },
    () => ({ value: 1 }),
  );

  const robMachine = createRobotMachine(
    {
      idle: robotState(robotTransition('GO', 'done')),
      done: robotState(),
    },
    () => ({ value: 1 }),
  );

  const coreMachine = createCoreMachine(
    'idle',
    {
      idle: coreState(coreTransition('GO', 'done')),
      done: coreFinal(),
    },
    () => ({ value: 1 }),
  );

  bench('signalFSM: interpret() + send("GO")', () => {
    const s = interpretSignal(sigMachine);
    s.send('GO');
  });

  bench('signalFSM/core: interpret() + send("GO")', () => {
    const s = interpretCore(coreMachine);
    s.send('GO');
  });

  bench('robot3: interpret() + send("GO")', () => {
    const s = interpretRobot(robMachine, () => { });
    s.send('GO');
  });
});
