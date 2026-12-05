import { bench, describe } from 'vitest';
import {
  createMachine as createSignalMachine,
  guard as signalGuard,
  interpret as interpretSignal,
  reduce as signalReduce,
  state as signalState,
  transition as signalTransition,
} from '../src/index.js';
import {
  createMachine as createRobotMachine,
  guard as robotGuard,
  interpret as interpretRobot,
  reduce as robotReduce,
  state as robotState,
  transition as robotTransition,
// @ts-expect-error JS reference module without declaration file
} from '../robot/packages/core/machine.js';

describe('Ping-pong transition throughput (no reducers)', () => {
  const sigMachine = createSignalMachine({
    ping: signalState(signalTransition('NEXT', 'pong')),
    pong: signalState(signalTransition('NEXT', 'ping')),
  });
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine({
    ping: robotState(robotTransition('NEXT', 'pong')),
    pong: robotState(robotTransition('NEXT', 'ping')),
  });
  const robService = interpretRobot(robMachine, () => {});

  bench('signalFSM: send("NEXT")', () => {
    sigService.send('NEXT');
  });

  bench('robot3: send("NEXT")', () => {
    robService.send('NEXT');
  });
});

describe('Guarded + reduced self-transition throughput', () => {
  const sigMachine = createSignalMachine(
    {
      active: signalState(
        signalTransition(
          'INC',
          'active',
          signalGuard((ctx) => ctx.count >= 0),
          signalReduce((ctx) => ({ count: ctx.count + 1 })),
        ),
      ),
    },
    () => ({ count: 0 }),
  );
  const sigService = interpretSignal(sigMachine);

  const robMachine = createRobotMachine(
    {
      active: robotState(
        robotTransition(
          'INC',
          'active',
          robotGuard((ctx: { count: number }) => ctx.count >= 0),
          robotReduce((ctx: { count: number }) => ({ count: ctx.count + 1 })),
        ),
      ),
    },
    () => ({ count: 0 }),
  );
  const robService = interpretRobot(robMachine, () => {});

  bench('signalFSM: guarded + reduced send("INC")', () => {
    sigService.send('INC');
  });

  bench('robot3: guarded + reduced send("INC")', () => {
    robService.send('INC');
  });
});

describe('Service instantiation + teardown', () => {
  const sigMachine = createSignalMachine(
    {
      idle: signalState(signalTransition('GO', 'done')),
      done: signalState(),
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

  bench('signalFSM: interpret() + send("GO")', () => {
    const s = interpretSignal(sigMachine);
    s.send('GO');
  });

  bench('robot3: interpret() + send("GO")', () => {
    const s = interpretRobot(robMachine, () => {});
    s.send('GO');
  });
});
