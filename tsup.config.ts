import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/index.ts',
    minimal: 'src/minimal.ts',
    compat: 'src/compat.ts',
    adapter: 'src/adapter.ts',
    react: 'src/react.ts',
    solid: 'src/solid.ts',
    preact: 'src/preact.ts',
    vue: 'src/vue.ts',
    debug: 'src/debug.ts',
  },
  target: 'es2015',
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  treeshake: true,
  splitting: false,
  minify: true,
  external: [
    'react',
    'solid-js',
    'solid-js/store',
    '@preact/signals-core',
    '@vue/reactivity',
    '@signal-fsm/core',
    '@signal-fsm/core/minimal',
    '@signal-fsm/core/compat',
    '@signal-fsm/core/adapter',
    '@signal-fsm/core/debug',
  ],
});
