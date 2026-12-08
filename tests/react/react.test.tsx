// @vitest-environment jsdom
import React, { StrictMode, act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  final,
  reduce,
  state,
  transition,
  type Service,
} from '@signal-fsm/core';
import { createMachine, invoke } from '@signal-fsm/core/compat';
import { interpret } from '@signal-fsm/signals';
import { useMachine, useSelector } from '@signal-fsm/react';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

describe('signal-fsm/react', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('Basics: renders initial state and transitions on click', () => {
    const machine = createMachine({
      one: state(transition('next', 'two')),
      two: final(),
    });

    function App() {
      const { current, send, matches } = useMachine(machine);
      return (
        <button type="button" onClick={() => send('next')}>
          State: {current} ({matches('two') ? 'done' : 'pending'})
        </button>
      );
    }

    act(() => {
      root.render(<App />);
    });

    const btn = container.querySelector('button')!;
    expect(btn.textContent).toBe('State: one (pending)');

    act(() => {
      btn.click();
    });

    expect(btn.textContent).toBe('State: two (done)');
  });

  it('Passes along initial context', () => {
    const machine = createMachine(
      {
        solid: state(),
      },
      (initial: { test: number }) => ({ ...initial }),
    );

    function App() {
      const { context } = useMachine(machine, { initialContext: { test: 42 } });
      return <span>Context: {JSON.stringify(context)}</span>;
    }

    act(() => {
      root.render(<App />);
    });

    expect(container.querySelector('span')!.textContent).toBe('Context: {"test":42}');
  });

  it('Can swap machines dynamically when machine prop changes', () => {
    const basicMachine = (name: string) =>
      createMachine(
        {
          [name]: state(),
        },
        () => ({ name }),
      );

    const one = basicMachine('one');
    const two = basicMachine('two');
    let setIsOne!: React.Dispatch<React.SetStateAction<boolean>>;

    function App() {
      const [isOne, setter] = useState(true);
      setIsOne = setter;
      const { context } = useMachine(isOne ? one : two);
      return <div>Machine {context.name}</div>;
    }

    act(() => {
      root.render(<App />);
    });
    expect(container.textContent).toBe('Machine one');

    act(() => {
      setIsOne(false);
    });
    expect(container.textContent).toBe('Machine two');
  });

  it('Tracks nested invoked child machines via activeState', () => {
    const deep = createMachine({
      deepOne: state(transition('next', 'deepTwo')),
      deepTwo: final(),
    });
    const nested = createMachine({
      nestedOne: state(transition('next', 'nestedTwo')),
      nestedTwo: invoke(deep, transition('done', 'nestedThree')),
      nestedThree: final(),
    });
    const machine = createMachine({
      one: state(transition('next', 'two')),
      two: invoke(nested, transition('done', 'three')),
      three: final(),
    });

    let capturedService!: Service<typeof machine>;
    function App() {
      const { activeState, service } = useMachine(machine);
      capturedService = service;
      return <div>State: {activeState.current}</div>;
    }

    act(() => {
      root.render(<App />);
    });
    expect(container.textContent).toBe('State: one');

    act(() => {
      capturedService.send('next');
    });
    expect(container.textContent).toBe('State: nestedOne');

    act(() => {
      capturedService.child()?.send('next');
    });
    expect(container.textContent).toBe('State: deepOne');

    act(() => {
      capturedService.child()?.child()?.send('next');
    });
    expect(container.textContent).toBe('State: three');
  });

  it('Does not update and disposes cleanly when unmounted', () => {
    const machine = createMachine({
      one: state(transition('toggle', 'two')),
      two: state(transition('toggle', 'one')),
    });

    let capturedService!: Service<typeof machine>;
    function App() {
      const { current, service } = useMachine(machine);
      capturedService = service;
      return <span>{current}</span>;
    }

    act(() => {
      root.render(<App />);
    });
    expect(container.textContent).toBe('one');
    expect(capturedService.isDisposed).toBe(false);

    act(() => {
      root.unmount();
    });
    expect(capturedService.isDisposed).toBe(true);

    capturedService.send('toggle');
    expect(capturedService.current()).toBe('one');
  });

  it('Works seamlessly inside React StrictMode double-mount', async () => {
    let fetchCount = 0;
    const machine = createMachine(
      {
        loading: invoke(
          () => {
            fetchCount++;
            return Promise.resolve('ok');
          },
          transition(
            'done',
            'ready',
            reduce((ctx, ev: { data: string }) => ({ result: ev.data })),
          ),
        ),
        ready: final(),
      },
      { result: '' },
    );

    function StrictChild() {
      const { current, context } = useMachine(machine);
      return (
        <div>
          {current}:{context.result}
        </div>
      );
    }

    act(() => {
      root.render(
        <StrictMode>
          <StrictChild />
        </StrictMode>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchCount).toBeGreaterThanOrEqual(1);
    expect(container.textContent).toBe('ready:ok');
  });

  it('useSelector only re-renders when the selected slice changes', () => {
    const machine = createMachine(
      {
        active: state(
          transition(
            'INC_A',
            'active',
            reduce((ctx) => ({ ...ctx, a: ctx.a + 1 })),
          ),
          transition(
            'INC_B',
            'active',
            reduce((ctx) => ({ ...ctx, b: ctx.b + 1 })),
          ),
        ),
      },
      { a: 0, b: 0 },
    );

    const service = interpret(machine);
    let aRenders = 0;
    let bRenders = 0;

    function ViewA() {
      aRenders++;
      const a = useSelector(service, (s) => s.context().a);
      return <span data-testid="a">{a}</span>;
    }

    function ViewB() {
      bRenders++;
      const b = useSelector(service, (s) => s.context().b);
      return <span data-testid="b">{b}</span>;
    }

    act(() => {
      root.render(
        <>
          <ViewA />
          <ViewB />
        </>,
      );
    });

    expect(aRenders).toBe(1);
    expect(bRenders).toBe(1);

    act(() => {
      service.send('INC_A');
    });
    expect(aRenders).toBe(2);
    expect(bRenders).toBe(1);
    expect(container.querySelector('[data-testid="a"]')!.textContent).toBe('1');
    expect(container.querySelector('[data-testid="b"]')!.textContent).toBe('0');

    act(() => {
      service.send('INC_B');
    });
    expect(aRenders).toBe(2);
    expect(bRenders).toBe(2);
    expect(container.querySelector('[data-testid="b"]')!.textContent).toBe('1');

    service.dispose();
  });
});

