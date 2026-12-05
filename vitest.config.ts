import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    conditions: ['browser', 'development'],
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
          name: 'dom',
          include: ['tests/react/**/*.test.tsx', 'tests/solid/**/*.test.ts'],
          environment: 'jsdom',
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
