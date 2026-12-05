import {
  computed as pComputed,
  effect as pEffect,
  signal as pSignal,
} from '@preact/signals-core';
import { describe, expect, it } from 'vitest';
import {
  action,
  createMachine,
  final,
  guard,
  invoke,
  reduce,
  state,
  transition,
  watch,
} from '../../src/index.js';
import { interpretPreact, useMachine } from '../../src/preact.js';

describe('signal-fsm/preact', () => {
  it('Drives @preact/signals-core computed and effect reactively', () => {
    const machine = createMachine(
      {
        idle: state(transition('START', 'running')),
        running: state(
          transition(
            'INC',
            'running',
            reduce((ctx) => ({ count: ctx.count + 1 })),
          ),
          transition('STOP', 'done'),
        ),
        done: final(),
      },
      { count: 0 },
    );

    const svc = interpretPreact(machine);
    const label = pComputed(() => `${svc.current()}:${svc.context().count}`);
    const observed: string[] = [];

    const stop = pEffect(() => {
      observed.push(label.value);
    });

    expect(observed).toEqual(['idle:0']);

    svc.send('START');
    expect(observed).toEqual(['idle:0', 'running:0']);

    svc.send('INC');
    expect(observed).toEqual(['idle:0', 'running:0', 'running:1']);

    svc.send('STOP');
    expect(svc.isFinal()).toBe(true);
    expect(observed).toEqual(['idle:0', 'running:0', 'running:1', 'done:1']);

    stop();
    svc.dispose();
  });

  it('Integrates @preact/signals-core signals inside guard, reduce, action, and watch', () => {
    const isOnline = pSignal(true);
    const writes = pSignal(0);

    const syncMachine = createMachine(
      {
        online: state(
          watch(() => !isOnline.value, 'DROPPED'),
          transition(
            'SYNC',
            'online',
            guard(() => isOnline.value),
            action(() => {
              writes.value += 1;
            }),
            reduce((ctx) => ({ ...ctx, synced: ctx.synced + 1 })),
          ),
          transition('DROPPED', 'offline'),
        ),
        offline: state(
          watch(() => isOnline.value, 'RECOVERED'),
          transition('RECOVERED', 'online'),
        ),
      },
      { synced: 0 },
    );

    const svc = useMachine(syncMachine);
    expect(svc.current()).toBe('online');

    svc.send('SYNC');
    expect(svc.context().synced).toBe(1);
    expect(writes.value).toBe(1);

    isOnline.value = false;
    expect(svc.current()).toBe('offline');

    // Guard blocks while offline
    svc.send('SYNC');
    expect(svc.context().synced).toBe(1);

    isOnline.value = true;
    expect(svc.current()).toBe('online');

    svc.dispose();
  });

  it('Handles async Promise invoke cleanly', async () => {
    const machine = createMachine(
      {
        idle: state(transition('LOAD', 'loading')),
        loading: invoke(
          () => Promise.resolve({ name: 'Grace' }),
          transition(
            'done',
            'loaded',
            reduce((ctx, ev: { data: { name: string } }) => ({
              ...ctx,
              user: ev.data,
            })),
          ),
        ),
        loaded: final(),
      },
      { user: null as { name: string } | null },
    );

    const svc = useMachine(machine);
    svc.send('LOAD');
    await Promise.resolve();
    await Promise.resolve();

    expect(svc.current()).toBe('loaded');
    expect(svc.context().user?.name).toBe('Grace');
    svc.dispose();
  });

  it('Delegates unhandled parent events to active child machine via AdapterService', () => {
    const child = createMachine({
      step1: state(transition('NEXT', 'done')),
      done: final(),
    });
    const parent = createMachine({
      idle: state(transition('START', 'running')),
      running: invoke(child, transition('done', 'complete')),
      complete: final(),
    });

    const svc = interpretPreact(parent);
    svc.send('START');
    expect(svc.current()).toBe('running');
    expect(svc.child()?.current()).toBe('step1');

    (svc.send as (ev: string) => void)('NEXT');
    expect(svc.child()).toBeUndefined();
    expect(svc.current()).toBe('complete');
    svc.dispose();
  });
});

