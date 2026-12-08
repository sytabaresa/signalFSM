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
  splitting: true,
  minify: true,
  external: [
    'react',
    'solid-js',
    'solid-js/store',
    '@preact/signals-core',
    '@vue/reactivity',
    '@signalfsm/core',
    '@signalfsm/core/minimal',
    '@signalfsm/core/compat',
    '@signalfsm/core/adapter',
    '@signalfsm/core/debug',
  ],
});
