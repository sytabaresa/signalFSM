import { defineConfig } from 'vitest/config';

const r = (p: string) => new URL(p, import.meta.url).pathname;

export default defineConfig({
  resolve: {
    conditions: ['browser', 'development'],
    alias: {
      '@signal-fsm/core/minimal': r('./packages/core/src/minimal.ts'),
      '@signal-fsm/core/pure': r('./packages/core/src/pure.ts'),
      '@signal-fsm/core/history': r('./packages/core/src/history.ts'),
      '@signal-fsm/core/compat': r('./packages/core/src/compat.ts'),
      '@signal-fsm/core/adapter': r('./packages/core/src/adapter.ts'),
      '@signal-fsm/core/debug': r('./packages/core/src/debug.ts'),
      '@signal-fsm/core': r('./packages/core/src/index.ts'),
      '@signal-fsm/react': r('./packages/react/src/index.ts'),
      '@signal-fsm/preact': r('./packages/preact/src/index.ts'),
      '@signal-fsm/solid': r('./packages/solid/src/index.ts'),
      '@signal-fsm/vue': r('./packages/vue/src/index.ts'),
      '@signal-fsm/wasm': r('./packages/wasm/src/index.ts'),
    },
  },
  test: {
    exclude: ['**/node_modules/**', '**/dist/**', 'robot/**'],
    server: {
      deps: {
        inline: [/solid-js/],
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'core',
          include: ['tests/core/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'preact',
          include: ['tests/preact/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'react',
          include: ['tests/react/**/*.test.tsx'],
          environment: 'jsdom',
        },
      },
      {
        extends: true,
        test: {
          name: 'solid',
          include: ['tests/solid/**/*.test.ts'],
          environment: 'jsdom',
        },
      },
      {
        extends: true,
        test: {
          name: 'vue',
          include: ['tests/vue/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'wasm',
          include: ['tests/wasm/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          name: 'types',
          include: [],
          typecheck: {
            enabled: true,
            include: ['tests/types/**/*.test-d.ts'],
            tsconfig: './tsconfig.json',
          },
        },
      },
    ],
  },
});
