import { describe, expect, it, vi } from 'vitest';
import {
  NO_OUTPUT,
  action,
  createMachine,
  effect,
  final,
  guard,
  immediate,
  interpret,
  output,
  reduce,
  state,
  transduce,
  transition,
} from '../../src/index.js';
import { interpret as interpretMinimal } from '../../src/minimal.js';
import { interpretPreact } from '../../src/preact.js';
import { loadSignalFsmWasm, interpretWasm } from '../../packages/wasm/src/index.js';

describe('Transducer Output & Command Reconciliation', () => {
  it('Executes reduce, output, transduce, and action in exact declaration order and concatenates immediate outputs', () => {
    const sideEffects: string[] = [];
    const machine = createMachine(
      'idle',
      {
        idle: state(
          transition(
            'CHECKOUT',
            'validating',
            guard((ctx) => ctx.items > 0),
            reduce((ctx) => ({ ...ctx, attempt: ctx.attempt + 1 })),
            output((ctx) => ({ command: 'AUDIT', attempt: ctx.attempt })),
            action((ctx) => sideEffects.push(`act:${ctx.attempt}`)),
          ),
        ),
        validating: state(
          immediate(
            'charging',
            transduce((ctx) => ({
              context: { ...ctx, validated: true },
              outputs: [
                { command: 'LOCK_CART' },
                { command: 'CHARGE', attempt: ctx.attempt },
              ],
            })),
          ),
        ),
        charging: state(transition('DONE', 'complete')),
        complete: final(),
      },
      { items: 2, attempt: 0, validated: false },
    );

    const svc = interpret(machine);
    expect(svc.outputs()).toBe(NO_OUTPUT);

    const emitted = svc.send('CHECKOUT');
    expect(emitted).toEqual([
      { command: 'AUDIT', attempt: 1 },
      { command: 'LOCK_CART' },
      { command: 'CHARGE', attempt: 1 },
    ]);
    expect(svc.outputs()).toEqual(emitted);
    expect(svc.current()).toBe('charging');
    expect(svc.context()).toEqual({ items: 2, attempt: 1, validated: true });
    expect(sideEffects).toEqual(['act:1']);

    // Transition without output modifiers returns shared NO_OUTPUT (zero allocation)
    const doneOut = svc.send('DONE');
    expect(doneOut).toBe(NO_OUTPUT);
    expect(svc.outputs()).toBe(NO_OUTPUT);
  });

  it('Distinguishes null (no transition) from NO_OUTPUT ([]) across signals, minimal, adapter, and wasm', async () => {
    const buildM = () =>
      createMachine(
        'a',
        {
          a: state(
            transition('BLOCKED', 'b', guard(() => false), output('NEVER')),
            transition('SILENT', 'b'),
          ),
          b: state(transition('LOUD', 'c', output({ type: 'BEEP' }))),
          c: final(),
        },
        {},
      );

    const sSig = interpret(buildM());
    expect(sSig.send('BLOCKED')).toBeNull();
    expect(sSig.send('UNKNOWN' as any)).toBeNull();
    expect(sSig.send('SILENT')).toBe(NO_OUTPUT);
    expect(sSig.send('LOUD')).toEqual([{ type: 'BEEP' }]);

    const sMin = interpretMinimal(buildM());
    expect(sMin.send('BLOCKED')).toBeNull();
    expect(sMin.send('SILENT')).toBe(NO_OUTPUT);
    expect(sMin.send('LOUD')).toEqual([{ type: 'BEEP' }]);

    const sPreact = interpretPreact(buildM());
    expect(sPreact.send('BLOCKED')).toBeNull();
    expect(sPreact.send('SILENT')).toBe(NO_OUTPUT);
    expect(sPreact.send('LOUD')).toEqual([{ type: 'BEEP' }]);

    const wasm = await loadSignalFsmWasm();
    const sWasm = interpretWasm(wasm, buildM());
    expect(sWasm.send('BLOCKED')).toBeNull();
    expect(sWasm.send('SILENT')).toBe(NO_OUTPUT);
    expect(sWasm.send('LOUD')).toEqual([{ type: 'BEEP' }]);
    sWasm.dispose();
  });

  it('Drives declarative commands and onOutput handlers with state-scoped AbortSignal cleanup', async () => {
    const observedSignals: AbortSignal[] = [];
    const onOutput = vi.fn();

    const machine = createMachine(
      'idle',
      {
        idle: state(
          transition(
            'FETCH',
            'loading',
            output((_ctx, id: number) => ({ command: 'LOAD_USER', params: { id } })),
          ),
        ),
        loading: state(
          transition(
            'USER_LOADED',
            'ready',
            reduce((_ctx, user: { name: string }) => ({ user: user.name })),
          ),
          transition('CANCEL', 'idle'),
        ),
        ready: final(),
      },
      { user: '' },
    );

    let resolvePending: (() => void) | null = null;

    const svc = interpret(machine, {
      onOutput,
      commands: {
        LOAD_USER: (params: { id: number }, { send, signal }) => {
          observedSignals.push(signal);
          resolvePending = () => {
            if (!signal.aborted) {
              send('USER_LOADED', { name: `User-${params.id}` });
            }
          };
        },
      },
    });

    const reactiveOutputs: unknown[] = [];
    const stop = effect(() => {
      reactiveOutputs.push(svc.outputs());
    });

    // Start first request, then cancel -> signal must abort!
    svc.send('FETCH', 1);
    expect(onOutput).toHaveBeenCalledTimes(1);
    expect(observedSignals[0]!.aborted).toBe(false);

    svc.send('CANCEL');
    expect(observedSignals[0]!.aborted).toBe(true);
    resolvePending!(); // Ignored because aborted
    expect(svc.current()).toBe('idle');

    // Start second request and let it resolve
    svc.send('FETCH', 42);
    expect(observedSignals[1]!.aborted).toBe(false);
    resolvePending!();

    expect(svc.current()).toBe('ready');
    expect(svc.context().user).toBe('User-42');
    expect(reactiveOutputs.length).toBeGreaterThanOrEqual(3);
    stop();
    svc.dispose();
  });
});

