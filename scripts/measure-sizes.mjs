import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const require = createRequire(import.meta.url);
const tsupEntry = require.resolve('tsup', { paths: [rootDir] });
const esbuild = require(createRequire(tsupEntry).resolve('esbuild'));

const alias = {
  '@signal-fsm/core': path.join(rootDir, 'packages/core/src/index.ts'),
  '@signal-fsm/core/adapter': path.join(rootDir, 'packages/core/src/adapter.ts'),
  '@signal-fsm/core/compat': path.join(rootDir, 'packages/core/src/compat.ts'),
  '@signal-fsm/core/debug': path.join(rootDir, 'packages/core/src/debug.ts'),
  '@signal-fsm/signals': path.join(rootDir, 'packages/signals/src/index.ts'),
  '@signal-fsm/minimal': path.join(rootDir, 'packages/minimal/src/index.ts'),
  '@signal-fsm/react': path.join(rootDir, 'packages/react/src/index.ts'),
  '@signal-fsm/solid': path.join(rootDir, 'packages/solid/src/index.ts'),
  '@signal-fsm/preact': path.join(rootDir, 'packages/preact/src/index.ts'),
  '@signal-fsm/vue': path.join(rootDir, 'packages/vue/src/index.ts'),
  '@signal-fsm/svelte': path.join(rootDir, 'packages/svelte/src/index.ts'),
};

const scenarios = [
  {
    name: 'vanilla-core-callback',
    description: 'Zero-signal embedded/callback-only FSM (@signal-fsm/minimal)',
    external: [],
    code: `
      import { createMachine, state, final, transition, reduce, interpret } from '@signal-fsm/minimal';
      const m = createMachine('idle', {
        idle: state(transition('GO', 'done', reduce((c) => ({ n: c.n + 1 })))),
        done: final(),
      }, () => ({ n: 0 }));
      const s = interpret(m, { onChange: (svc) => console.log(svc.current()) });
      s.send('GO');
    `,
  },
  {
    name: 'vanilla-signals',
    description: 'Full reactive FSM with built-in micro-signals (@signal-fsm/core + @signal-fsm/signals)',
    external: [],
    code: `
      import { createMachine, state, final, transition, reduce } from '@signal-fsm/core';
      import { interpret, effect } from '@signal-fsm/signals';
      const m = createMachine('idle', {
        idle: state(transition('GO', 'done', reduce((c) => ({ n: c.n + 1 })))),
        done: final(),
      }, () => ({ n: 0 }));
      const s = interpret(m);
      effect(() => console.log(s.current(), s.context().n));
      s.send('GO');
    `,
  },
  {
    name: 'svelte-store',
    description: 'Svelte store contract via @signal-fsm/svelte (@signal-fsm/core + @signal-fsm/signals)',
    external: [],
    code: `
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { interpret } from '@signal-fsm/signals';
      import { toSvelteStore } from '@signal-fsm/svelte';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      const s = interpret(m);
      const unsub = toSvelteStore(s).subscribe((snap) => console.log(snap.current));
      s.send('GO');
      unsub();
    `,
  },
  {
    name: 'react-raw',
    description: 'Raw React useState/useEffect over zero-signal core (react external)',
    external: ['react'],
    code: `
      import { useState, useEffect } from 'react';
      import { createMachine, state, final, transition, interpret } from '@signal-fsm/minimal';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export function useRawMachine() {
        const [svc] = useState(() => interpret(m, { onChange: () => setTick((t) => t + 1) }));
        const [, setTick] = useState(0);
        useEffect(() => () => svc.dispose(), [svc]);
        return [svc.current(), svc.send];
      }
    `,
  },
  {
    name: 'react-signals',
    description: 'React useMachine + useSelector via @signal-fsm/react (react external)',
    external: ['react'],
    code: `
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { useMachine, useSelector } from '@signal-fsm/react';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export function App() {
        const { current, send, service } = useMachine(m);
        const isDone = useSelector(service, (s) => s.isFinal());
        return [current, isDone, send];
      }
    `,
  },
  {
    name: 'react-preact-signals',
    description: 'React + @preact/signals-react over @signal-fsm/preact (react, @preact/signals-core, @preact/signals-react/runtime external)',
    external: ['react', '@preact/signals-core', '@preact/signals-react/runtime'],
    code: `
      import { useRef, useEffect } from 'react';
      import { useSignals } from '@preact/signals-react/runtime';
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { interpretPreact } from '@signal-fsm/preact';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export function App() {
        useSignals();
        const ref = useRef(null);
        if (!ref.current) ref.current = interpretPreact(m);
        useEffect(() => () => ref.current.dispose(), []);
        return [ref.current.current(), ref.current.send];
      }
    `,
  },
  {
    name: 'solid',
    description: 'SolidJS native signals via solidAdapter (solid-js external)',
    external: ['solid-js', 'solid-js/store'],
    code: `
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { useMachine } from '@signal-fsm/solid';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export function App() {
        const { current, context, send } = useMachine(m);
        return [current(), context(), send];
      }
    `,
  },
  {
    name: 'solid-store',
    description: 'SolidJS fine-grained store context (solid-js, solid-js/store external)',
    external: ['solid-js', 'solid-js/store'],
    code: `
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { useStoreMachine } from '@signal-fsm/solid';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() }, () => ({ n: 0 }));
      export function App() {
        const { current, context, send } = useStoreMachine(m);
        return [current(), context.n, send];
      }
    `,
  },
  {
    name: 'preact-signals',
    description: 'Preact Signals via preactAdapter (@preact/signals-core external)',
    external: ['@preact/signals-core'],
    code: `
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { useMachine } from '@signal-fsm/preact';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export const s = useMachine(m);
    `,
  },
  {
    name: 'preact-raw',
    description: 'Raw Preact hooks over zero-signal core (preact/hooks external)',
    external: ['preact/hooks'],
    code: `
      import { useState, useEffect } from 'preact/hooks';
      import { createMachine, state, final, transition, interpret } from '@signal-fsm/minimal';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export function useCoreMachine() {
        const [svc] = useState(() => interpret(m, { onChange: () => setTick((t) => t + 1) }));
        const [, setTick] = useState(0);
        useEffect(() => () => svc.dispose(), [svc]);
        return [svc.current(), svc.send];
      }
    `,
  },
  {
    name: 'vue-reactivity',
    description: 'Vue 3 reactivity adapter via @signal-fsm/vue (@vue/reactivity external)',
    external: ['@vue/reactivity'],
    code: `
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { useMachine } from '@signal-fsm/vue';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export const s = useMachine(m);
    `,
  },
  {
    name: 'with-debug',
    description: 'Full reactive FSM + graph validation & tracing (@signal-fsm/core/debug + @signal-fsm/signals)',
    external: [],
    code: `
      import '@signal-fsm/core/debug';
      import { createMachine, state, final, transition } from '@signal-fsm/core';
      import { interpret } from '@signal-fsm/signals';
      const m = createMachine('idle', { idle: state(transition('GO', 'done')), done: final() });
      export const s = interpret(m);
    `,
  },
];

const results = [];

for (const scenario of scenarios) {
  const res = esbuild.buildSync({
    stdin: {
      contents: scenario.code,
      resolveDir: rootDir,
      loader: 'ts',
    },
    bundle: true,
    minify: true,
    treeShaking: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    alias,
    external: scenario.external,
  });

  const buf = res.outputFiles[0].contents;
  const minBytes = buf.length;
  const gzipBytes = zlib.gzipSync(buf).length;
  const brotliBytes = zlib.brotliCompressSync(buf).length;

  results.push({
    name: scenario.name,
    description: scenario.description,
    external: scenario.external,
    minifiedBytes: minBytes,
    gzipBytes,
    brotliBytes,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  package: 'signal-fsm',
  scenarios: results,
};

const outPath = path.join(rootDir, 'sizes.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');

console.table(
  results.map((r) => ({
    Scenario: r.name,
    'Minified (B)': r.minifiedBytes,
    'Gzip (B)': r.gzipBytes,
    'Brotli (B)': r.brotliBytes,
    External: r.external.join(', ') || 'none',
  })),
);
console.log(`Wrote ${outPath}`);
