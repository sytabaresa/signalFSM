import { describe, expect, it } from 'vitest';
import {
  final,
  guard,
  reduce,
  state,
  transition,
  watch,
  type SignalAdapter,
} from '@signal-fsm/core';
import { createInterpreter } from '@signal-fsm/core/adapter';
import { toSvelteStore } from '@signal-fsm/svelte';
import { createMachine, invoke, isSignal } from '@signal-fsm/core/compat';
import {
  batch,
  computed,
  effect,
  interpret,
  signal,
  untrack,
} from '@signal-fsm/signals';

describe('Micro-Signals Engine & Watch Paradigm', () => {
  it('Supports callable s() / s(next) / s.peek() with glitch-free diamond computeds', () => {
    const a = signal(1);
    const b = computed(() => a() * 2);
    const c = computed(() => a() * 3);
    const sum = computed(() => b() + c());

    expect(isSignal(a)).toBe(true);
    expect(isSignal(b)).toBe(true);
    expect(isSignal(42)).toBe(false);

    const observed: number[] = [];
    const stop = effect(() => {
      observed.push(sum());
    });

    expect(observed).toEqual([5]);

    a(2);
    expect(observed).toEqual([5, 10]);

    a(3);
    expect(observed).toEqual([5, 10, 15]);

    // No-op write should not trigger
    a(3);
    expect(observed).toEqual([5, 10, 15]);

    // Batch coalesces multiple writes into a single effect run
    batch(() => {
      a(10);
      a(20);
    });
    expect(observed).toEqual([5, 10, 15, 100]);

    // Untracked read does not subscribe
    let untrackedRuns = 0;
    const stop2 = effect(() => {
      untrack(() => a());
      untrackedRuns++;
    });
    a(a() + 1);
    expect(untrackedRuns).toBe(1);
    expect(a.peek()).toBe(21);

    stop();
    stop2();
  });

  it('watch() automatically transitions when an external signal changes and cleans up on exit', () => {
    const isOnline = signal(true);
    const retryReady = signal(false);

    const connectionMachine = createMachine(
      {
        online: state(
          watch(() => !isOnline(), 'offline'),
        ),
        offline: state(
          watch(() => isOnline() && retryReady(), 'online'),
          transition('FORCE_STOP', 'stopped'),
        ),
        stopped: final(),
      },
      { drops: 0 },
    );

    const service = interpret(connectionMachine);
    expect(service.current()).toBe('online');

    isOnline(false);
    expect(service.current()).toBe('offline');

    isOnline(true);
    expect(service.current()).toBe('offline');

    retryReady(true);
    expect(service.current()).toBe('online');

    isOnline(false);
    expect(service.current()).toBe('offline');
    service.send('FORCE_STOP');
    expect(service.current()).toBe('stopped');

    isOnline(true);
    expect(service.current()).toBe('stopped');
  });

  it('watch() supports direct target + reducer without needing a separate transition', () => {
    const threshold = signal(5);

    const machine = createMachine(
      {
        monitoring: state(
          watch(
            () => (threshold() > 10 ? threshold() : false),
            'alert',
            reduce((ctx, ev: number) => ({ ...ctx, peak: ev })),
          ),
        ),
        alert: final(),
      },
      { peak: 0 },
    );

    const service = interpret(machine);
    expect(service.current()).toBe('monitoring');

    threshold(15);
    expect(service.current()).toBe('alert');
    expect(service.context().peak).toBe(15);
  });

  it('watch() fires immediately if condition is already truthy on state entry', () => {
    const alreadyOffline = signal(true);
    const machine = createMachine({
      online: state(
        watch(() => alreadyOffline(), 'offline'),
      ),
      offline: final(),
    });

    const service = interpret(machine);
    expect(service.current()).toBe('offline');
  });

  it('Actor pattern: parent guards and computeds read child service signals directly', () => {
    const uploaderMachine = createMachine({
      idle: state(transition('START', 'uploading')),
      uploading: state(transition('FINISH', 'completed')),
      completed: final(),
    });

    const childUploader = interpret(uploaderMachine);

    const formMachine = createMachine(
      {
        editing: state(
          transition(
            'PUBLISH',
            'published',
            guard((ctx) => ctx.uploader.current() === 'completed'),
          ),
        ),
        published: final(),
      },
      () => ({ uploader: childUploader }),
    );

    const form = interpret(formMachine);
    const canPublish = computed(
      () => form.current() === 'editing' && childUploader.current() === 'completed',
    );

    expect(canPublish()).toBe(false);
    form.send('PUBLISH');
    expect(form.current()).toBe('editing');

    childUploader.send('START');
    childUploader.send('FINISH');
    expect(canPublish()).toBe(true);

    form.send('PUBLISH');
    expect(form.current()).toBe('published');
    expect(canPublish()).toBe(false);
  });

  it('Implements Svelte store subscribe() contract', () => {
    const machine = createMachine(
      {
        idle: state(transition('INC', 'idle', reduce((ctx) => ({ n: ctx.n + 1 })))),
      },
      { n: 0 },
    );

    const service = interpret(machine);
    const snapshots: Array<{ current: string; n: number }> = [];

    const unsub = toSvelteStore(service).subscribe((snap) => {
      snapshots.push({ current: snap.current, n: snap.context.n });
    });

    expect(snapshots).toEqual([{ current: 'idle', n: 0 }]);

    service.send('INC');
    expect(snapshots).toEqual([
      { current: 'idle', n: 0 },
      { current: 'idle', n: 1 },
    ]);

    unsub();
    service.send('INC');
    expect(snapshots).toHaveLength(2);
  });

  it('Supports custom SignalAdapter via signal-fsm/adapter', () => {
    let customBatches = 0;
    const customAdapter: SignalAdapter = {
      signal<T>(initial: T) {
        let val = initial;
        return {
          get: () => val,
          peek: () => val,
          set: (next: T) => {
            val = next;
          },
        };
      },
      computed<T>(fn: () => T) {
        return {
          get: fn,
          peek: fn,
        };
      },
      effect(fn) {
        const cleanup = fn();
        return typeof cleanup === 'function' ? cleanup : () => {};
      },
      batch<T>(fn: () => T) {
        customBatches++;
        return fn();
      },
      untrack<T>(fn: () => T) {
        return fn();
      },
    };

    const customInterpret = createInterpreter(customAdapter);
    const machine = createMachine({
      a: state(transition('NEXT', 'b')),
      b: invoke(() => Promise.resolve('ok'), transition('done', 'c')),
      c: final(),
    });

    const service = customInterpret(machine);
    expect(service.current()).toBe('a');
    service.send('NEXT');
    expect(service.current()).toBe('b');
    expect(customBatches).toBe(2);
  });

  it('unlinks subscriber at index 0 and avoids duplicate tracking at index 0', () => {
    const count = signal(0);
    let runsA = 0;
    let runsB = 0;

    // Effect A is registered at index 0 and reads `count()` twice per run
    const stopA = effect(() => {
      count();
      count();
      runsA++;
    });
    const stopB = effect(() => {
      count();
      runsB++;
    });

    expect(runsA).toBe(1);
    expect(runsB).toBe(1);

    count(1);
    expect(runsA).toBe(2);
    expect(runsB).toBe(2);

    // Unlink subscriber at index 0 while index 1 remains active
    stopA();
    count(2);
    expect(runsA).toBe(2);
    expect(runsB).toBe(3);

    stopB();
  });
});
