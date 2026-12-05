import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    react: 'src/react.ts',
    solid: 'src/solid.ts',
    debug: 'src/debug.ts',
  },
  format: ['esm'],
  dts: true,
  clean: true,
  treeshake: true,
  splitting: true,
  minify: false,
  external: ['react', 'solid-js', 'solid-js/store'],
});

