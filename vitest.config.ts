import { defineConfig } from 'vitest/config';

const r = (p: string) => new URL(p, import.meta.url).pathname;

export default defineConfig({
  resolve: {
    conditions: ['browser', 'development'],
    alias: {
      '@signalfsm/signals': r('./packages/signals/src/index.ts'),
      '@signalfsm/minimal': r('./packages/minimal/src/index.ts'),
      '@signalfsm/core/compat': r('./packages/core/src/compat.ts'),
      '@signalfsm/core/adapter': r('./packages/core/src/adapter.ts'),
      '@signalfsm/core/debug': r('./packages/core/src/debug.ts'),
      '@signalfsm/core': r('./packages/core/src/index.ts'),
      '@signalfsm/react': r('./packages/react/src/index.ts'),
      '@signalfsm/preact': r('./packages/preact/src/index.ts'),
      '@signalfsm/solid': r('./packages/solid/src/index.ts'),
      '@signalfsm/vue': r('./packages/vue/src/index.ts'),
      '@signalfsm/svelte': r('./packages/svelte/src/index.ts'),
      '@signalfsm/wasm': r('./packages/wasm/src/index.ts'),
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
