import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  target: 'es2015',
  format: ['esm', 'cjs'],
  dts: true,
  clean: false,
  treeshake: true,
  splitting: false,
  minify: true,
  external: ['@signal-fsm/core', '@signal-fsm/signals'],
});

