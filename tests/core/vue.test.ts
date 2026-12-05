import { describe, expect, it } from 'vitest';
import { effect, effectScope } from '@vue/reactivity';
import { createMachine, final, reduce, state, transition } from '../../packages/core/src/minimal.js';
import { interpretVue, useMachine } from '../../packages/vue/src/index.js';

describe('@signal-fsm/vue adapter', () => {
  it('Tracks current(), context(), and isFinal() reactively via @vue/reactivity effect', () => {
    const machine = createMachine(
      'idle',
      {
        idle: state(transition('INC', 'idle', reduce((c: { count: number }) => ({ count: c.count + 1 }))), transition('DONE', 'finished')),
        finished: final(),
      },
      () => ({ count: 0 }),
    );

    const svc = interpretVue(machine);
    const seen: Array<[string, number, boolean]> = [];

    const runner = effect(() => {
      seen.push([svc.current(), svc.context().count, svc.isFinal()]);
    });

    expect(seen).toEqual([['idle', 0, false]]);
    svc.send('INC');
    expect(seen).toEqual([
      ['idle', 0, false],
      ['idle', 1, false],
    ]);
    svc.send('DONE');
    expect(seen).toEqual([
      ['idle', 0, false],
      ['idle', 1, false],
      ['finished', 1, true],
    ]);

    runner.effect.stop();
    svc.dispose();
  });

  it('Automatically disposes service when Vue effectScope stops', () => {
    const machine = createMachine('a', {
      a: state(transition('GO', 'b')),
      b: final(),
    });

    let svc!: ReturnType<typeof useMachine<typeof machine>>;
    const scope = effectScope();
    scope.run(() => {
      svc = useMachine(machine);
    });

    expect(svc.isDisposed).toBe(false);
    svc.send('GO');
    expect(svc.current()).toBe('b');

    scope.stop();
    expect(svc.isDisposed).toBe(true);
  });
});

