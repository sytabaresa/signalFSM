import { describe, expect, it } from 'vitest';
import {
  final,
  guard,
  immediate,
  reduce,
  state,
  transition,
} from '@signal-fsm/core';
import { createMachine } from '@signal-fsm/core/compat';
import { effect, interpret } from '@signal-fsm/signals';

describe('Immediate', () => {
  it('Will immediately transition', () => {
    const machine = createMachine({
      one: state(transition('ping', 'two')),
      two: state(immediate('three')),
      three: final(),
    });

    const service = interpret(machine);
    service.send('ping');
    expect(service.current()).toBe('three');
  });

  it('Will not reject state when a guard fails', () => {
    const machine = createMachine({
      one: state(transition('ping', 'two')),
      two: state(immediate('three', guard(() => false)), transition('next', 'three')),
      three: final(),
    });

    const service = interpret(machine);
    service.send('ping');
    expect(service.current()).toBe('two');

    service.send('next');
    expect(service.current()).toBe('three');
  });

  it('Can immediately transition past 2 states at initialization without intermediate glitches', () => {
    const machine = createMachine({
      one: state(immediate('two')),
      two: state(immediate('three')),
      three: final(),
    });

    const service = interpret(machine);
    expect(service.current()).toBe('three');
    expect(service.isFinal()).toBe(true);
  });

  it('Multi-hop immediate chains emit zero intermediate states to reactive effects', () => {
    const machine = createMachine(
      {
        start: state(transition('go', 'hop1')),
        hop1: state(immediate('hop2', reduce((ctx) => ({ trace: [...ctx.trace, 'hop1'] })))),
        hop2: state(immediate('done', reduce((ctx) => ({ trace: [...ctx.trace, 'hop2'] })))),
        done: final(),
      },
      { trace: [] as string[] },
    );

    const service = interpret(machine);
    const statesSeen: string[] = [];
    const stop = effect(() => {
      statesSeen.push(service.current());
    });

    service.send('go');

    expect(service.current()).toBe('done');
    expect(service.context().trace).toEqual(['hop1', 'hop2']);
    expect(statesSeen).toEqual(['start', 'done']);
    stop();
  });

  it('Throws on infinite immediate loops', () => {
    const machine = createMachine({
      a: state(transition('go', 'b')),
      b: state(immediate('c')),
      c: state(immediate('b')),
    });

    const service = interpret(machine);
    expect(() => service.send('go')).toThrow(/Infinite immediate.*loop/);
  });
});

