import { describe, expect, it, vi } from 'vitest';
import {
  createMachine,
  final,
  interpret,
  invoke,
  reduce,
  signal,
  state,
  transition,
  watch,
} from '../../src/index.js';

describe('Polymorphic compat layer', () => {
  it('createMachine supports implicit initial state + static object template cloned per service', () => {
    const machine = createMachine(
      {
        idle: state(
          transition(
            'INC',
            'idle',
            reduce((ctx: { count: number; label: string }) => ({ ...ctx, count: ctx.count + 1 })),
          ),
        ),
        done: final(),
      },
      { count: 0, label: 'default' },
    );

    const svc1 = interpret(machine);
    const svc2 = interpret(machine, { initialContext: { count: 10 } });

    svc1.send('INC');
    expect(svc1.current()).toBe('idle');
    expect(svc1.context()).toEqual({ count: 1, label: 'default' });
    expect(svc2.context()).toEqual({ count: 10, label: 'default' });
  });

  it('send supports string event, string + payload object, and { type, ... } object', () => {
    const events: unknown[] = [];
    const machine = createMachine(
      {
        a: state(
          transition(
            'GO',
            'a',
            reduce((ctx: { last: unknown }, ev) => {
              events.push(ev);
              return { last: ev };
            }),
          ),
        ),
      },
      { last: null },
    );

    const svc = interpret(machine);
    svc.send('GO');
    svc.send('GO', { amount: 5 });
    svc.send({ type: 'GO', amount: 9, extra: true });

    expect(events[0]).toBe('GO');
    expect(events[1]).toEqual({ type: 'GO', amount: 5 });
    expect(events[2]).toEqual({ type: 'GO', amount: 9, extra: true });
  });

  it('interpret supports positional (onChange, initialContext, event) and passes wrapped compat service', () => {
    const seen: Array<{ state: string; name: string }> = [];
    const machine = createMachine(
      'start',
      {
        start: state(transition('NEXT', 'end')),
        end: final(),
      },
      (init: { name?: string }, ev?: { tag?: string }) => ({
        name: `${init?.name ?? 'anon'}:${ev?.tag ?? 'none'}`,
      }),
    );

    const onChange = vi.fn((svc) => {
      seen.push({ state: svc.current(), name: svc.context().name });
      expect(svc).toBe(service);
    });

    const service = interpret(machine, onChange, { name: 'ada' }, { tag: 'v1' });
    service.send('NEXT');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([{ state: 'end', name: 'ada:v1' }]);
  });

  it('watch supports event-name, inline target + modifiers, and transition(...) forms', () => {
    const s1 = signal(false);
    const s2 = signal(false);
    const s3 = signal(false);

    const m1 = createMachine({
      wait: state(watch(() => s1(), 'PING'), transition('PING', 'done')),
      done: final(),
    });
    const m2 = createMachine(
      {
        wait: state(
          watch(
            () => s2(),
            'done',
            reduce((c: { hit: boolean }) => ({ ...c, hit: true })),
          ),
        ),
        done: final(),
      },
      { hit: false },
    );
    const m3 = createMachine({
      wait: state(watch(() => s3(), transition('', 'done'))),
      done: final(),
    });

    const svc1 = interpret(m1);
    const svc2 = interpret(m2);
    const svc3 = interpret(m3);

    s1(true);
    s2(true);
    s3(true);

    expect(svc1.current()).toBe('done');
    expect(svc2.current()).toBe('done');
    expect(svc2.context().hit).toBe(true);
    expect(svc3.current()).toBe('done');
  });

  it('invoke polymorphically accepts both a child MachineDef and an async function', async () => {
    const child = createMachine({
      step: state(transition('FINISH', 'done')),
      done: final(),
    });

    const parent = createMachine(
      {
        childStep: invoke(child, transition('done', 'asyncStep')),
        asyncStep: invoke(
          async () => 'ok',
          transition(
            'done',
            'complete',
            reduce((_ctx, ev: { data: string }) => ({ result: ev.data })),
          ),
        ),
        complete: final(),
      },
      { result: '' },
    );

    const svc = interpret(parent);
    expect(svc.current()).toBe('childStep');
    svc.child()?.send('FINISH');
    expect(svc.current()).toBe('asyncStep');

    await new Promise((r) => setTimeout(r, 10));
    expect(svc.current()).toBe('complete');
    expect(svc.context().result).toBe('ok');
  });
});

