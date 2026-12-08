import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  action,
  final,
  guard,
  immediate,
  reduce,
  state,
  transition,
  type InvokeMeta,
  type Service,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import { configureDebug, resetDebug } from '@signal-fsm/core/debug';
import { interpret } from '@signal-fsm/signals';

const wait = (ms: number) => () => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('Invoke', () => {
  describe('Promise', () => {
    it('Goes to the "done" event when complete', async () => {
      const machine = createMachine(
        {
          one: state(transition('click', 'two')),
          two: invoke(
            () => Promise.resolve(13),
            transition(
              'done',
              'three',
              reduce((ctx, ev: { data: number }) => ({ ...ctx, age: ev.data })),
            ),
          ),
          three: final(),
        },
        () => ({ age: 0 }),
      );

      const service = interpret(machine);
      service.send('click');
      await Promise.resolve();

      expect(service.context().age).toBe(13);
      expect(service.current()).toBe('three');
    });

    it('Goes to the "error" event when there is an error', async () => {
      const machine = createMachine(
        {
          one: state(transition('click', 'two')),
          two: invoke(
            () => Promise.reject(new Error('oh no')),
            transition(
              'error',
              'three',
              reduce((ctx, ev: { error: Error }) => ({ ...ctx, error: ev.error })),
            ),
          ),
          three: final(),
        },
        () => ({ age: 0, error: null as Error | null }),
      );

      const service = interpret(machine);
      service.send('click');
      await Promise.resolve();
      await Promise.resolve();

      expect(service.context().error?.message).toBe('oh no');
      expect(service.current()).toBe('three');
    });

    it('The initial state can be an invoke', async () => {
      const machine = createMachine(
        {
          one: invoke(
            () => Promise.resolve(2),
            transition(
              'done',
              'two',
              reduce((ctx, ev: { data: number }) => ({ ...ctx, age: ev.data })),
            ),
          ),
          two: final(),
        },
        () => ({ age: 0 }),
      );

      const service = interpret(machine);
      await Promise.resolve();

      expect(service.context().age).toBe(2);
      expect(service.current()).toBe('two');
    });

    it('Should not fire "done" event when state changes', async () => {
      const machine = createMachine({
        one: state(transition('click', 'two')),
        two: invoke(wait(10), transition('done', 'one'), transition('click', 'three')),
        three: state(transition('done', 'error')),
        error: final(),
      });

      const service = interpret(machine);
      service.send('click');
      service.send('click');
      await wait(20)();

      expect(service.current()).toBe('three');
    });

    it('Should fire "done" when context changes via self-transition', async () => {
      const machine = createMachine(
        {
          one: state(transition('click', 'two')),
          two: invoke(
            wait(10),
            transition('done', 'three'),
            transition(
              'click',
              'two',
              reduce((ctx) => ({ value: ctx.value + 1 })),
            ),
          ),
          three: final(),
          error: final(),
        },
        () => ({ value: 0 }),
      );

      const service = interpret(machine);
      service.send('click');
      service.send('click');
      service.send('click');
      await wait(25)();

      expect(service.context().value).toBe(2);
      expect(service.current()).toBe('three');
    });

    it('Aborts lazy AbortSignal and runs onCleanup on state exit and dispose', async () => {
      const signals: AbortSignal[] = [];
      let cleaned = 0;

      const machine = createMachine({
        idle: state(transition('FETCH', 'loading')),
        loading: invoke(
          (_ctx, _ev, meta) => {
            signals.push(meta.signal);
            meta.onCleanup(() => {
              cleaned++;
            });
            return new Promise<void>((resolve) => {
              const id = setTimeout(resolve, 50);
              meta.onCleanup(() => clearTimeout(id));
            });
          },
          transition('done', 'loaded'),
          transition('CANCEL', 'idle'),
        ),
        loaded: final(),
      });

      const service = interpret(machine);
      service.send('FETCH');
      expect(signals).toHaveLength(1);
      expect(signals[0]!.aborted).toBe(false);

      service.send('CANCEL');
      expect(signals[0]!.aborted).toBe(true);
      expect(cleaned).toBe(1);
      expect(service.current()).toBe('idle');

      // Now re-fetch and dispose() the service while in-flight
      service.send('FETCH');
      expect(signals).toHaveLength(2);
      expect(signals[1]!.aborted).toBe(false);

      service.dispose();
      expect(signals[1]!.aborted).toBe(true);
      expect(cleaned).toBe(2);
    });
  });

  describe('Machine', () => {
    it('Can invoke a child machine', () => {
      const child = createMachine({
        nestedOne: state(transition('go', 'nestedTwo')),
        nestedTwo: final(),
      });
      const parent = createMachine({
        one: state(transition('go', 'two')),
        two: invoke(child, transition('done', 'three')),
        three: final(),
      });

      const seen: Array<{ self: boolean; current: string }> = [];
      const service = interpret(parent, {
        onChange: (thisService) => {
          seen.push({
            self: thisService === service,
            current: service.current(),
          });
        },
      });

      service.send('go');
      service.child()?.send('go');

      expect(seen).toHaveLength(3);
      expect(seen[0]).toEqual({ self: true, current: 'two' });
      expect(seen[1]!.self).toBe(false);
      expect(seen[2]).toEqual({ self: true, current: 'three' });
    });

    it('Can invoke a dynamic child machine', () => {
      const dynamicMachines = [
        createMachine({
          nestedOne: state(transition('go', 'nestedTwo')),
          nestedTwo: final(),
        }),
        createMachine({
          nestedThree: state(transition('go', 'nestedFour')),
          nestedFour: final(),
        }),
      ];

      const root = createMachine({
        one: state(transition('go', 'two')),
        two: invoke(() => dynamicMachines[0]!, transition('done', 'three')),
        three: state(transition('go', 'four')),
        four: invoke(() => dynamicMachines[1]!, transition('done', 'five')),
        five: final(),
      });

      let c = 0;
      const service = interpret(root, {
        onChange: (thisService) => {
          switch (c) {
            case 0:
              expect(service.current()).toBe('two');
              break;
            case 1:
              expect(thisService).not.toBe(service);
              expect(thisService.current()).toBe('nestedTwo');
              break;
            case 2:
              expect(thisService).toBe(service);
              expect(service.current()).toBe('three');
              break;
            case 3:
              expect(service.current()).toBe('four');
              break;
            case 4:
              expect(thisService).not.toBe(service);
              expect(thisService.current()).toBe('nestedFour');
              break;
            case 5:
              expect(service.current()).toBe('five');
              break;
          }
          c++;
        },
      });

      service.send('go');
      service.child()?.send('go');
      service.send('go');
      service.child()?.send('go');
      expect(c).toBe(6);
    });

    it('Child machines receive context from their parents', async () => {
      const child = createMachine(
        {
          init: state(
            immediate(
              'waiting',
              action((ctx: { stuff: number[] }) => {
                ctx.stuff.push(1);
              }),
            ),
          ),
          waiting: invoke(
            wait(15),
            transition(
              'done',
              'fin',
              action((ctx: { stuff: number[] }) => {
                ctx.stuff.push(2);
              }),
            ),
          ),
          fin: final(),
        },
        (ctx: { stuff: number[] }) => ctx,
      );

      const machine = createMachine(
        {
          idle: state(transition('next', 'child')),
          child: invoke(child, transition('done', 'end')),
          end: final(),
        },
        () => ({ stuff: [] as number[] }),
      );

      const service = interpret(machine);
      service.send('next');

      await wait(30)();
      expect(service.context().stuff).toEqual([1, 2]);
      expect(service.current()).toBe('end');
    });

    it('Service does not have a child when not in an invoked state', () => {
      const child = createMachine({
        nestedOne: state(transition('next', 'nestedTwo')),
        nestedTwo: final(),
      });
      const parent = createMachine({
        one: invoke(child, transition('done', 'two')),
        two: final(),
      });

      const service = interpret(parent);
      expect(service.child()).toBeDefined();

      service.child()?.send('next');
      expect(service.child()).toBeUndefined();
      expect(service.current()).toBe('two');
    });

    it('Multi-level nested machines resolve in correct order', () => {
      const four = createMachine({
        init: state(transition('START', 'start')),
        start: state(transition('DONE', 'done')),
        done: final(),
      });
      const three = createMachine({
        init: state(transition('START', 'start')),
        start: invoke(four, transition('done', 'done')),
        done: final(),
      });
      const two = createMachine({
        init: state(transition('START', 'start')),
        start: invoke(three, transition('done', 'done')),
        done: final(),
      });
      const one = createMachine({
        init: state(transition('START', 'start')),
        start: invoke(two, transition('done', 'done')),
        done: final(),
      });

      let c = 0;
      const service = interpret(one, {
        onChange: (thisService: Service<any>) => {
          switch (c) {
            case 0:
              expect(service.current()).toBe('start');
              break;
            case 1:
              expect(thisService.machine.states).not.toBe(service.machine.states);
              expect(service.child()).toBeDefined();
              expect(service.child()?.current()).toBe('start');
              break;
            case 2:
              expect(service.child()?.child()).toBeDefined();
              expect(service.child()?.current()).toBe('start');
              expect(service.child()?.child()?.current()).toBe('start');
              break;
            case 3:
              expect(service.child()?.child()?.child()).toBeDefined();
              expect(service.child()?.child()?.current()).toBe('start');
              expect(service.child()?.child()?.child()?.current()).toBe('start');
              break;
            case 4:
              expect(service.child()?.child()?.child()?.current()).toBe('done');
              break;
            case 5:
              expect(service.child()?.child()?.current()).toBe('done');
              expect(service.child()?.child()?.child()).toBeUndefined();
              break;
            case 6:
              expect(service.child()?.current()).toBe('done');
              expect(service.child()?.child()).toBeUndefined();
              break;
            case 7:
              expect(service.current()).toBe('done');
              expect(service.child()).toBeUndefined();
              break;
          }
          c++;
        },
      });

      service.send('START');
      service.child()?.send('START');
      service.child()?.child()?.send('START');
      service.child()?.child()?.child()?.send('START');
      service.child()?.child()?.child()?.send('DONE');
      expect(c).toBe(8);
    });

    it('Invoking a machine that immediately finishes resolves synchronously without exposing intermediate state', () => {
      const child = createMachine({
        nestedOne: state(immediate('nestedTwo')),
        nestedTwo: final(),
      });

      const parent = createMachine({
        one: state(transition('next', 'two')),
        two: invoke(child, transition('done', 'three')),
        three: final(),
      });

      const onChangeStates: string[] = [];
      const service = interpret(parent, {
        onChange: (s) => {
          onChangeStates.push(s.current());
        },
      });

      service.send('next');
      expect(service.current()).toBe('three');
      expect(service.child()).toBeUndefined();
      expect(onChangeStates).toEqual(['three']);
    });
  });

  describe('Parent-to-child fallback delegation', () => {
    afterEach(() => {
      resetDebug();
    });

    it('Acts on parent when parent handles the event, and delegates to child when parent does not', () => {
      const child = createMachine({
        cOne: state(transition('CHILD_ONLY', 'cTwo'), transition('SHARED', 'cTwo')),
        cTwo: final(),
      });

      const parent = createMachine({
        pIdle: state(transition('START', 'pRunning')),
        pRunning: invoke(
          child,
          transition('SHARED', 'pAborted'),
          transition('done', 'pDone'),
        ),
        pAborted: final(),
        pDone: final(),
      });

      // 1. Parent handles SHARED directly without delegating to child
      const s1 = interpret(parent);
      s1.send('START');
      expect(s1.current()).toBe('pRunning');
      expect(s1.child()?.current()).toBe('cOne');
      s1.send('SHARED');
      expect(s1.current()).toBe('pAborted');
      expect(s1.child()).toBeUndefined();

      // 2. Parent delegates CHILD_ONLY to child, which finishes and triggers parent 'done'
      const s2 = interpret(parent);
      s2.send('START');
      (s2.send as (ev: string) => void)('CHILD_ONLY');
      expect(s2.current()).toBe('pDone');
      expect(s2.child()).toBeUndefined();
    });

    it('Delegates through multiple nested levels and falls back when parent guard fails', () => {
      const grandchild = createMachine({
        gcOne: state(transition('PING', 'gcDone')),
        gcDone: final(),
      });
      const child = createMachine({
        cActive: invoke(grandchild, transition('done', 'cDone')),
        cDone: final(),
      });
      const parent = createMachine(
        {
          pActive: invoke(
            child,
            transition(
              'PING',
              'pHandled',
              guard((ctx: { intercept: boolean }) => ctx.intercept),
            ),
            transition('done', 'pDone'),
          ),
          pHandled: final(),
          pDone: final(),
        },
        { intercept: false },
      );

      const svc = interpret(parent);
      // Parent's PING guard is false -> delegates to child -> delegates to grandchild
      svc.send('PING');
      expect(svc.current()).toBe('pDone');
      expect(svc.child()).toBeUndefined();
    });

    it('Only throws unhandled error when neither parent nor child handles the event', () => {
      configureDebug({ throwOnUnhandledEvent: true });

      const child = createMachine({
        cOne: state(transition('CHILD_EV', 'cTwo')),
        cTwo: final(),
      });
      const parent = createMachine({
        pActive: invoke(child, transition('done', 'pDone')),
        pDone: final(),
      });

      const svc = interpret(parent);
      expect(() => (svc.send as (ev: string) => void)('UNKNOWN_EV')).toThrow(
        /No transitions for event UNKNOWN_EV from the current state \[cOne\]/,
      );

      (svc.send as (ev: string) => void)('CHILD_EV');
      expect(svc.current()).toBe('pDone');
    });
  });
});
