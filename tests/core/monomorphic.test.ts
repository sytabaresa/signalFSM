import { describe, expect, it } from 'vitest';
import { action, computed, effect, final, signal } from '../../src/index.js';
import {
  createMachine as createMinimalMachine,
  interpret as interpretMinimal,
  isMachine,
  state as minimalState,
  transition as minimalTransition,
} from '../../src/minimal.js';
import { interpret as interpretSignals } from '../../packages/core/src/interpret.js';
import { watchEvent } from '../../packages/core/src/machine.js';

describe('Monomorphic invariants', () => {
  it('Passes raw payload directly in direct send(type, payload) with zero wrapper allocation', () => {
    const received: unknown[] = [];
    const rawPayload = { id: 99, nested: { ok: true } };

    const machine = createMinimalMachine('idle', {
      idle: minimalState(
        minimalTransition(
          'PING',
          'idle',
          action((_ctx, ev) => received.push(ev)),
        ),
      ),
    });

    const svc = interpretMinimal(machine);
    svc.send('PING');
    svc.send('PING', 42);
    svc.send('PING', rawPayload);

    expect(received[0]).toBeUndefined();
    expect(received[1]).toBe(42);
    // Exact object reference preserved (no { type, ...payload } copy)
    expect(received[2]).toBe(rawPayload);
  });

  it('Shares EMPTY array sentinel across plain states (zero unused array allocations)', () => {
    const s1 = minimalState(minimalTransition('A', 'b'));
    const s2 = minimalState(minimalTransition('B', 'a'));
    const s3 = final();

    expect(s1.immediates).toBe(s2.immediates);
    expect(s1.immediates).toBe(s3.immediates);
    expect(s1.watchers).toBe(s2.watchers);
    expect(s1.watchers).toBe(s3.watchers);
    expect(s1.immediates).toHaveLength(0);
    expect(s1.watchers).toHaveLength(0);
  });

  it('Identifies machines via portable _m tag without Symbol.for', () => {
    const m = createMinimalMachine('a', { a: final() });
    expect(isMachine(m)).toBe(true);
    expect((m as unknown as { _m: number })._m).toBe(1);
    expect(Object.getOwnPropertySymbols(m)).toHaveLength(0);
    expect(isMachine({ states: {} })).toBe(false);
    expect(isMachine(null)).toBe(false);
  });

  it('createMachine (minimal) honors explicit initial state even when not first key', () => {
    const m = createMinimalMachine('second', {
      first: minimalState(minimalTransition('GO', 'second')),
      second: minimalState(minimalTransition('GO', 'third')),
      third: final(),
    });

    const svc = interpretMinimal(m);
    expect(svc.current()).toBe('second');
    svc.send('GO');
    expect(svc.current()).toBe('third');
    expect(svc.isFinal()).toBe(true);
  });

  it('watchEvent triggers directly through state transitions table in interpret', () => {
    const trigger = signal(false);
    const m = createMinimalMachine('waiting', {
      waiting: minimalState(
        watchEvent(() => trigger(), 'GO'),
        minimalTransition('GO', 'done'),
      ),
      done: final(),
    });

    const svc = interpretSignals(m);
    expect(svc.current()).toBe('waiting');
    trigger(true);
    expect(svc.current()).toBe('done');
    svc.dispose();
  });

  it('Preserves raw context containing { event } key via InterpretOptions', () => {
    const m = createMinimalMachine(
      'idle',
      { idle: final() },
      (initial: { event: string }) => ({ event: initial.event }),
    );

    const svc = interpretMinimal(m, {
      initialContext: { event: 'user-payload-not-option' },
    });
    expect(svc.context()).toEqual({ event: 'user-payload-not-option' });
  });
});

describe('Monomorphic source diagnostics', () => {
  it('Core minimal and signal functions contain zero Set, Symbol.for, or AbortController references', () => {
    const sources = [
      interpretMinimal.toString(),
      createMinimalMachine.toString(),
      minimalState.toString(),
      signal.toString(),
      effect.toString(),
      computed.toString(),
    ].join('\n');

    expect(sources).not.toMatch(/\bnew Set\b/);
    expect(sources).not.toContain('Symbol.for');
    expect(sources).not.toContain('AbortController');
  });
});

