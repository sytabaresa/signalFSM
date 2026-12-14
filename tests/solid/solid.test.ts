import { createEffect, createMemo, createRoot, createSignal, flush } from 'solid-js';
import { describe, expect, it } from 'vitest';
import {
  action,
  final,
  guard,
  reduce,
  state,
  transition,
  watch,
} from '@signalfsm/core';
import { createMachine, invoke } from '@signalfsm/core/compat';
import { interpretSolid, useMachine, useStoreMachine } from '@signalfsm/solid';

describe('signalfsm/solid', () => {
  it('Drives native SolidJS createMemo and createEffect reactively and disposes on root cleanup', () => {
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

    const observed: string[] = [];
    let isDisposedAfterCleanup = false;

    createRoot((dispose) => {
      const svc = useMachine(machine);
      const label = createMemo(() => `${svc.current()}:${svc.context().count}`);

      createEffect<string>(
        () => label(),
        (val) => {
          observed.push(val);
        },
      );
      flush();

      expect(observed).toEqual(['idle:0']);

      svc.send('START');
      expect(observed).toEqual(['idle:0', 'running:0']);

      svc.send('INC');
      expect(observed).toEqual(['idle:0', 'running:0', 'running:1']);

      svc.send('STOP');
      expect(svc.isFinal()).toBe(true);
      expect(observed).toEqual(['idle:0', 'running:0', 'running:1', 'done:1']);

      dispose();
      isDisposedAfterCleanup = svc.isDisposed;
    });

    expect(isDisposedAfterCleanup).toBe(true);
  });

  it('Integrates Solid signals inside guard, reduce, action, and watch', () => {
    let dispose!: () => void;
    const { svc, writes, setIsOnline } = createRoot((d) => {
      dispose = d;
      const [isOnline, setIsOnline] = createSignal(true);
      const [writes, setWrites] = createSignal(0);

      const syncMachine = createMachine(
        {
          online: state(
            watch(() => !isOnline(), 'offline'),
            transition(
              'SYNC',
              'online',
              guard(() => isOnline()),
              action(() => setWrites((n) => n + 1)),
              reduce((ctx) => ({ ...ctx, synced: ctx.synced + 1 })),
            ),
          ),
          offline: state(
            watch(() => isOnline(), 'online'),
          ),
        },
        { synced: 0 },
      );

      const svc = useMachine(syncMachine);
      return { svc, writes, setIsOnline };
    });

    try {
      expect(svc.current()).toBe('online');

      svc.send('SYNC');
      expect(svc.context().synced).toBe(1);
      expect(writes()).toBe(1);

      setIsOnline(false);
      flush();
      expect(svc.current()).toBe('offline');

      // Guard blocks while offline
      svc.send('SYNC');
      expect(svc.context().synced).toBe(1);

      setIsOnline(true);
      flush();
      expect(svc.current()).toBe('online');
    } finally {
      dispose();
    }
  });

  it('useStoreMachine provides fine-grained solid-js/store context', () => {
    createRoot((dispose) => {
      const machine = createMachine(
        {
          idle: state(transition('LOAD', 'loading')),
          loading: invoke(
            () => Promise.resolve({ name: 'Ada' }),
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
        { userId: 1, user: null as { name: string } | null },
      );

      const { current, context, send } = useStoreMachine(machine);
      let userIdEffectRuns = 0;
      let userNameEffectRuns = 0;

      createEffect(
        () => context.userId,
        () => {
          userIdEffectRuns++;
        },
      );

      createEffect(
        () => context.user?.name,
        () => {
          userNameEffectRuns++;
        },
      );

      return new Promise<void>((resolve) => {
        queueMicrotask(async () => {
          expect(userIdEffectRuns).toBe(1);
          expect(userNameEffectRuns).toBe(1);

          send('LOAD');
          await Promise.resolve();
          await Promise.resolve();

          expect(current()).toBe('loaded');
          expect(context.user?.name).toBe('Ada');
          // Fine-grained store update: userId did not change, only user changed!
          expect(userIdEffectRuns).toBe(1);
          expect(userNameEffectRuns).toBe(2);

          dispose();
          resolve();
        });
      });
    });
  });

  it('interpretSolid transitions standalone machines and sees synchronous peek() in invoke child onChange', () => {
    const child = createMachine(
      {
        step1: state(transition('NEXT', 'done', reduce((ctx) => ({ count: ctx.count + 10 })))),
        done: final(),
      },
      { count: 1 },
    );

    const parent = createMachine(
      {
        idle: state(transition('START', 'running')),
        running: invoke(
          child,
          transition(
            'done',
            'completed',
            reduce((_ctx, ev: { data: { count: number } }) => ({ result: ev.data.count })),
          ),
        ),
        completed: final(),
      },
      { result: 0 },
    );

    const seen: string[] = [];
    const svc = interpretSolid(parent, {
      onChange: (changed) => {
        seen.push(`${changed.current.peek()}:${changed.isFinal.peek()}`);
      },
    });

    expect(svc.current()).toBe('idle');
    svc.send('START');
    expect(svc.current()).toBe('running');

    // Child transitions to final(); parent's invoke onChange must observe child isFinal.peek() === true
    svc.send('NEXT');
    expect(svc.current()).toBe('completed');
    expect(svc.isFinal()).toBe(true);
    expect(svc.context().result).toBe(11);
    expect(seen).toContain('done:true');
    expect(seen).toContain('completed:true');

    svc.dispose();
  });
});

