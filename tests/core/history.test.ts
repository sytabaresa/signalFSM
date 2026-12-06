import { describe, expect, it } from 'vitest';
import {
  DEEP,
  SHALLOW,
  compound,
  composeRegions,
  createMachine,
  deepHistory,
  final,
  getHistorySnapshot,
  historyState,
  interpret,
  interpretPure,
  isInRegion,
  output,
  reduce,
  shallowHistory,
  state,
  transition,
} from '../../src/index.js';
import { interpret as interpretMinimal } from '../../src/minimal.js';

describe('Shallow & Deep History Pseudo-States (API Composition)', () => {
  const buildThreeLevelApp = () => {
    const formatMachine = createMachine('normal', {
      normal: state(transition('BOLD', 'bold')),
      bold: state(
        transition('ITALIC', 'italic'),
        transition('SAVE_FMT', 'fmtSaved'),
      ),
      italic: state(transition('NORMAL', 'normal')),
      fmtSaved: final(),
    });

    const editorMachine = createMachine(
      'viewing',
      composeRegions({
        viewing: state(transition('EDIT', 'editing')),
        editing: compound(
          formatMachine,
          transition('EXIT_EDIT', 'viewing'),
          transition('done', 'editorDone', output('EDITOR_SAVED')),
        ),
        editorDone: final(),
      }),
    );

    const appMachine = createMachine(
      'dashboard',
      composeRegions({
        dashboard: state(
          transition('OPEN', 'workspace'),
          transition('RESUME_SHALLOW', historyState(SHALLOW, 'workspace')),
          transition('RESUME_DEEP', historyState(DEEP, 'workspace')),
        ),
        workspace: compound(
          editorMachine,
          transition(
            'MINIMIZE',
            'dashboard',
            reduce((ctx: { pauses: number }) => ({ pauses: ctx.pauses + 1 })),
            output('MINIMIZED'),
          ),
          transition('done', 'completed', output('APP_COMPLETED')),
        ),
        completed: final(),
      }),
      { pauses: 0 },
    );

    return appMachine;
  };

  it('Falls back to initial compound state when entering shallow or deep history before first visit', () => {
    const app = buildThreeLevelApp();

    const sShallow = interpret(app);
    sShallow.send('RESUME_SHALLOW');
    expect(sShallow.current()).toBe('workspace.viewing');
    expect(isInRegion(sShallow.current(), 'workspace')).toBe(true);

    const sDeep = interpret(app);
    sDeep.send('RESUME_DEEP');
    expect(sDeep.current()).toBe('workspace.viewing');
  });

  it('Distinguishes Shallow History (direct child resets sub-region) vs Deep History (exact leaf) and preserves context across fresh-object reducers', () => {
    const app = buildThreeLevelApp();
    const svc = interpret(app);

    svc.send('OPEN');
    expect(svc.current()).toBe('workspace.viewing');

    svc.send('EDIT');
    expect(svc.current()).toBe('workspace.editing.normal');

    svc.send('BOLD');
    expect(svc.current()).toBe('workspace.editing.bold');

    // MINIMIZE uses `reduce((ctx) => ({ pauses: ctx.pauses + 1 }))` WITHOUT `...ctx`!
    // History instrumentation must still preserve `{ shallow, deep }`!
    expect(svc.send('MINIMIZE')).toEqual(['MINIMIZED']);
    expect(svc.current()).toBe('dashboard');
    expect(svc.context().pauses).toBe(1);

    const hs = getHistorySnapshot(svc.context());
    expect(hs.shallow['workspace']).toBe('workspace.editing');
    expect(hs.deep['workspace']).toBe('workspace.editing.bold');
    expect(hs.deep['workspace.editing']).toBe('workspace.editing.bold');

    // 1. RESUME_SHALLOW -> restores 'workspace.editing', which enters its initial 'normal'!
    svc.send('RESUME_SHALLOW');
    expect(svc.current()).toBe('workspace.editing.normal');

    // Advance to 'italic' and minimize again
    svc.send('BOLD');
    svc.send('ITALIC');
    expect(svc.current()).toBe('workspace.editing.italic');
    svc.send('MINIMIZE');
    expect(svc.current()).toBe('dashboard');
    expect(svc.context().pauses).toBe(2);

    // 2. RESUME_DEEP -> restores exact leaf 'workspace.editing.italic' in one atomic step!
    svc.send('RESUME_DEEP');
    expect(svc.current()).toBe('workspace.editing.italic');

    // Normal OPEN always enters 'workspace.viewing' regardless of prior history
    svc.send('MINIMIZE');
    svc.send('OPEN');
    expect(svc.current()).toBe('workspace.viewing');
  });

  it('Propagates composition "done" events across nested compound final() states and works identically in pure & minimal modes', () => {
    const app = buildThreeLevelApp();

    // Pure stateless mode
    const pure = interpretPure(app);
    let snap = pure.initial().state;
    snap = pure.step(snap, 'OPEN').state;
    snap = pure.step(snap, 'EDIT').state;
    snap = pure.step(snap, 'BOLD').state;
    snap = pure.step(snap, 'MINIMIZE').state;
    expect(snap.current).toBe('dashboard');

    snap = pure.step(snap, 'RESUME_DEEP').state;
    expect(snap.current).toBe('workspace.editing.bold');

    // SAVE_FMT -> fmtSaved (final) -> editing 'done' -> editorDone (final) -> workspace 'done' -> completed (final)!
    const finishRes = pure.step(snap, 'SAVE_FMT');
    expect(finishRes.state.current).toBe('completed');
    expect(finishRes.state.isFinal).toBe(true);
    expect(finishRes.outputs).toEqual(['EDITOR_SAVED', 'APP_COMPLETED']);

    // Minimal zero-signal mode
    const minSvc = interpretMinimal(app);
    minSvc.send('OPEN');
    minSvc.send('EDIT');
    minSvc.send('BOLD');
    expect(minSvc.send('SAVE_FMT')).toEqual(['EDITOR_SAVED', 'APP_COMPLETED']);
    expect(minSvc.current()).toBe('completed');
    expect(minSvc.isFinal()).toBe(true);
  });

  it('Isolates history across multiple compound instances of the same reusable MachineDef', () => {
    const wizard = createMachine('step1', {
      step1: state(transition('NEXT', 'step2')),
      step2: state(transition('NEXT', 'step3')),
      step3: state(transition('RESET', 'step1')),
    });

    const dual = createMachine(
      'hub',
      composeRegions({
        hub: state(
          transition('LEFT', 'left'),
          transition('RIGHT', 'right'),
          transition('LEFT_H', shallowHistory('left')),
          transition('RIGHT_H', deepHistory('right')),
        ),
        left: compound(wizard, transition('BACK', 'hub')),
        right: compound(wizard, transition('BACK', 'hub')),
      }),
    );

    const svc = interpret(dual);
    svc.send('LEFT');
    svc.send('NEXT'); // left.step2
    svc.send('BACK');

    svc.send('RIGHT');
    svc.send('NEXT');
    svc.send('NEXT'); // right.step3
    svc.send('BACK');

    svc.send('LEFT_H');
    expect(svc.current()).toBe('left.step2');
    svc.send('BACK');

    svc.send('RIGHT_H');
    expect(svc.current()).toBe('right.step3');
  });

  it('Supports flat unprefixed state names ({ prefix: false }) like Kingly', () => {
    const sub = createMachine('s1', {
      s1: state(transition('STEP', 's2')),
      s2: state(),
    });

    const flat = createMachine(
      'idle',
      composeRegions(
        {
          idle: state(
            transition('ENTER', 'group'),
            transition('HIST', historyState(SHALLOW, 'group')),
          ),
          group: compound(sub, transition('LEAVE', 'idle')),
        },
        { prefix: false },
      ),
    );

    const svc = interpret(flat);
    svc.send('ENTER');
    expect(svc.current()).toBe('s1');
    svc.send('STEP');
    expect(svc.current()).toBe('s2');
    svc.send('LEAVE');
    expect(svc.current()).toBe('idle');
    svc.send('HIST');
    expect(svc.current()).toBe('s2');
  });
});

