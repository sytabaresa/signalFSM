import { describe, expect, it } from 'vitest';
import {
  final,
  guard,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine } from '@signal-fsm/core/compat';
import { computed, effect, interpret, signal } from '@signal-fsm/signals';

describe('Guards', () => {
  it('Can prevent changing states', () => {
    let canProceed = false;
    const machine = createMachine({
      one: state(transition('ping', 'two', guard(() => canProceed))),
      two: final(),
    });

    const service = interpret(machine);
    service.send('ping');
    expect(service.current()).toBe('one');

    canProceed = true;
    service.send('ping');
    expect(service.current()).toBe('two');
  });

  it('If there are multiple guards, any returning false prevents a transition', () => {
    const machine = createMachine({
      one: state(
        transition(
          'ping',
          'two',
          guard(() => false),
          guard(() => true),
        ),
      ),
      two: final(),
    });

    const service = interpret(machine);
    service.send('ping');
    expect(service.current()).toBe('one');
  });

  it('Guards are passed the event', () => {
    const machine = createMachine({
      one: state(
        transition(
          'ping',
          'two',
          guard((_ctx, ev?: { canProceed?: boolean }) => Boolean(ev?.canProceed)),
        ),
      ),
      two: final(),
    });

    const service = interpret(machine);
    service.send('ping');
    expect(service.current()).toBe('one');

    service.send('ping', { canProceed: true });
    expect(service.current()).toBe('two');
  });

  it('Guards can read live signals and computeds without leaking tracking into outer effects', () => {
    const isOnline = signal(false);
    const hasToken = signal(true);
    const canSync = computed(() => isOnline() && hasToken());

    const machine = createMachine({
      idle: state(transition('SYNC', 'syncing', guard(() => canSync()))),
      syncing: final(),
    });

    const service = interpret(machine);

    // Triggering send() inside an unrelated signal effect must NOT subscribe
    // that outer effect to `isOnline` or `canSync`
    const trigger = signal(0);
    let effectRuns = 0;
    const stop = effect(() => {
      trigger();
      service.send('SYNC');
      effectRuns++;
    });

    expect(effectRuns).toBe(1);
    expect(service.current()).toBe('idle');

    isOnline(true);
    // Outer effect should NOT re-run when `isOnline` changes because guard ran in untrack()
    expect(effectRuns).toBe(1);

    // Now calling send('SYNC') sees live `canSync() === true`
    service.send('SYNC');
    expect(service.current()).toBe('syncing');
    stop();
  });
});

