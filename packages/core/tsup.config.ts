import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    minimal: 'src/minimal.ts',
    pure: 'src/pure.ts',
    history: 'src/history.ts',
    compat: 'src/compat.ts',
    adapter: 'src/adapter.ts',
    debug: 'src/debug.ts',
  },
  target: 'es2015',
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  treeshake: true,
  splitting: false,
  minify: true,
});

