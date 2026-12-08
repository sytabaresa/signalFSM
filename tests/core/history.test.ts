import { describe, expect, it } from 'vitest';
import {
  createMachine,
  final,
  invokeMachine,
  state,
  transition,
  withHistory,
} from '@signal-fsm/core';
import { checkContracts } from '@signal-fsm/core/debug';
import { interpret as interpretMinimal } from '@signal-fsm/minimal';
import { interpret as interpretSignals } from '@signal-fsm/signals';
import { interpretWasm, loadSignalFsmWasm } from '@signal-fsm/wasm';

describe('withHistory() MachineDef wrapper', () => {
  const buildMachines = () => {
    const child = withHistory(
      createMachine('step1', {
        step1: state(transition('NEXT', 'step2')),
        step2: state(transition('NEXT', 'step3')),
        step3: state(transition('FINISH', 'done')),
        done: final(),
      }),
    );

    const parent = createMachine('idle', {
      idle: state(transition('RESUME', 'working')),
      working: invokeMachine(
        child,
        transition('PAUSE', 'idle'),
        transition('done', 'completed'),
      ),
      completed: final(),
    });

    return { child, parent };
  };

  it('Saves and restores the last child state across parent exit and re-entry (signals)', () => {
    const { parent } = buildMachines();
    const svc = interpretSignals(parent);

    expect(svc.current()).toBe('idle');

    // First entry starts child at its initial state ('step1')
    svc.send('RESUME');
    expect(svc.current()).toBe('working');
    expect(svc.child()?.current()).toBe('step1');

    // Advance child to 'step2', then pause parent
    svc.send('NEXT');
    expect(svc.child()?.current()).toBe('step2');
    svc.send('PAUSE');
    expect(svc.current()).toBe('idle');
    expect(svc.child()).toBeUndefined();

    // Re-enter working -> resumes child at 'step2'
    svc.send('RESUME');
    expect(svc.current()).toBe('working');
    expect(svc.child()?.current()).toBe('step2');

    // Advance child to 'step3', pause, and resume -> resumes at 'step3'
    svc.send('NEXT');
    expect(svc.child()?.current()).toBe('step3');
    svc.send('PAUSE');
    svc.send('RESUME');
    expect(svc.child()?.current()).toBe('step3');

    // Complete child -> parent transitions to 'completed'
    svc.send('FINISH');
    expect(svc.current()).toBe('completed');
    expect(svc.isFinal()).toBe(true);
    expect(svc.child()).toBeUndefined();
    svc.dispose();
  });

  it('Clears saved child history after child reaches final() and resets on next entry', () => {
    const child = withHistory(
      createMachine('step1', {
        step1: state(transition('NEXT', 'step2')),
        step2: state(transition('FINISH', 'done')),
        done: final(),
      }),
    );

    const parent = createMachine('idle', {
      idle: state(transition('RESUME', 'working')),
      working: invokeMachine(
        child,
        transition('PAUSE', 'idle'),
        transition('done', 'idle'),
      ),
    });

    const svc = interpretSignals(parent);
    svc.send('RESUME');
    svc.send('NEXT');
    expect(svc.child()?.current()).toBe('step2');

    // Finish child -> parent transitions via 'done' back to 'idle'
    svc.send('FINISH');
    expect(svc.current()).toBe('idle');

    // Re-entering 'working' starts fresh from 'step1'
    svc.send('RESUME');
    expect(svc.child()?.current()).toBe('step1');
    svc.dispose();
  });

  it('Works identically in @signal-fsm/minimal, standalone re-interpret, and passes checkContracts', () => {
    const { child, parent } = buildMachines();
    expect(checkContracts(child).isFulfilled).toBe(true);
    expect(checkContracts(parent).isFulfilled).toBe(true);

    const svc = interpretMinimal(parent);
    svc.send('RESUME');
    expect(svc.child()?.current()).toBe('step1');
    svc.send('NEXT');
    svc.send('PAUSE');
    expect(svc.current()).toBe('idle');

    svc.send('RESUME');
    expect(svc.child()?.current()).toBe('step2');
    svc.dispose();

    // Standalone re-interpret also resumes at 'step2'
    const standalone = interpretMinimal(child);
    expect(standalone.current()).toBe('step2');
    standalone.dispose();
  });

  it('Works in @signal-fsm/wasm across parent exit and re-entry', async () => {
    const { parent } = buildMachines();
    const wasm = await loadSignalFsmWasm();
    const svc = interpretWasm(wasm, parent);

    svc.send('RESUME');
    expect(svc.child()?.current()).toBe('step1');
    svc.send('NEXT');
    expect(svc.child()?.current()).toBe('step2');

    svc.send('PAUSE');
    expect(svc.current()).toBe('idle');

    svc.send('RESUME');
    expect(svc.child()?.current()).toBe('step2');

    svc.send('NEXT');
    svc.send('FINISH');
    expect(svc.current()).toBe('completed');
    expect(svc.isFinal()).toBe(true);
    svc.dispose();
  });
});

