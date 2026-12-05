import { describe, expect, it } from 'vitest';
import {
  batch,
  computed,
  createInterpreter,
  createMachine,
  effect,
  final,
  guard,
  interpret,
  invoke,
  isSignal,
  reduce,
  signal,
  state,
  transition,
  untrack,
  watch,
  type SignalAdapter,
} from '../../src/index.js';

describe('Push-Pull Signals Engine & Watch Paradigm', () => {
  it('Supports callable and .value dual syntax with glitch-free diamond computeds', () => {
    const a = signal(1);
    const b = computed(() => a() * 2);
    const c = computed(() => a.value * 3);
    const sum = computed(() => b() + c.value);

    expect(isSignal(a)).toBe(true);
    expect(isSignal(b)).toBe(true);
    expect(isSignal(42)).toBe(false);

    const observed: number[] = [];
    const stop = effect(() => {
      observed.push(sum());
    });

    expect(observed).toEqual([5]);

    a(2); // callable write
    expect(observed).toEqual([5, 10]);

    a.value = 3; // .value write
    expect(observed).toEqual([5, 10, 15]);

    // No-op write should not trigger
    a.set(3);
    expect(observed).toEqual([5, 10, 15]);

    // Reverting back inside batch should skip effect execution
    batch(() => {
      a.set(99);
      a.set(3);
    });
    expect(observed).toEqual([5, 10, 15]);

    // Untracked read does not subscribe
    let untrackedRuns = 0;
    const stop2 = effect(() => {
      untrack(() => a());
      untrackedRuns++;
    });
    a.update((n) => n + 1);
    expect(untrackedRuns).toBe(1);
    expect(a.peek()).toBe(4);

    stop();
    stop2();
  });

  it('watch() automatically transitions when an external signal changes and cleans up on exit', () => {
    const isOnline = signal(true);
    const retryReady = signal(false);

    const connectionMachine = createMachine(
      {
        online: state(
          watch(() => !isOnline(), 'LOST_CONNECTION'),
          transition('LOST_CONNECTION', 'offline'),
        ),
        offline: state(
          watch(() => isOnline() && retryReady(), 'RESTORED'),
          transition('RESTORED', 'online'),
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

    // Only isOnline = true without retryReady should remain offline
    isOnline(true);
    expect(service.current()).toBe('offline');

    // Once both match, watch triggers RESTORED
    retryReady(true);
    expect(service.current()).toBe('online');

    // Moving to stopped cleans up offline/online watchers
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
            reduce((ctx, ev: { value: number }) => ({ ...ctx, peak: ev.value })),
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
        watch(() => alreadyOffline(), 'LOST'),
        transition('LOST', 'offline'),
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

    const unsub = service.subscribe((snap) => {
      snapshots.push({ current: snap.current, n: snap.context.n });
    });

    // Synchronous initial call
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

  it('Supports custom SignalAdapter via createInterpreter()', () => {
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
        const cleanup = fn(() => {});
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
});

