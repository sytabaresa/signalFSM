import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  target: 'es2015',
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  treeshake: true,
  splitting: false,
  minify: true,
  external: ['solid-js', 'solid-js/store', '@signal-fsm/core'],
});

