import { createComputed, createEffect, createMemo, createRoot, createSignal } from 'solid-js';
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
import { useMachine, useStoreMachine } from '../../src/solid.js';

describe('signal-fsm/solid', () => {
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

      createComputed(() => {
        observed.push(label());
      });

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
    createRoot((dispose) => {
      const [isOnline, setIsOnline] = createSignal(true);
      const [writes, setWrites] = createSignal(0);

      const syncMachine = createMachine(
        {
          online: state(
            watch(() => !isOnline(), 'DROPPED'),
            transition(
              'SYNC',
              'online',
              guard(() => isOnline()),
              action(() => setWrites((n) => n + 1)),
              reduce((ctx) => ({ ...ctx, synced: ctx.synced + 1 })),
            ),
            transition('DROPPED', 'offline'),
          ),
          offline: state(
            watch(() => isOnline(), 'RECOVERED'),
            transition('RECOVERED', 'online'),
          ),
        },
        { synced: 0 },
      );

      const svc = useMachine(syncMachine);
      expect(svc.current()).toBe('online');

      svc.send('SYNC');
      expect(svc.context().synced).toBe(1);
      expect(writes()).toBe(1);

      setIsOnline(false);
      expect(svc.current()).toBe('offline');

      // Guard blocks while offline
      svc.send('SYNC');
      expect(svc.context().synced).toBe(1);

      setIsOnline(true);
      expect(svc.current()).toBe('online');

      dispose();
    });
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

      createEffect(() => {
        void context.userId;
        userIdEffectRuns++;
      });

      createEffect(() => {
        void context.user?.name;
        userNameEffectRuns++;
      });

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
});

