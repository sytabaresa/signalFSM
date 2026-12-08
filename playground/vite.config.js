import path from "node:path";
import { config, observable } from "@observablehq/notebook-kit/vite";

const rootDir = path.resolve(import.meta.dirname, "..");
const r = (rel) => path.resolve(rootDir, rel);

export default {
  ...config(),
  plugins: [observable()],
  resolve: {
    alias: {
      "@signalfsm/core/adapter": r("packages/core/src/adapter.ts"),
      "@signalfsm/core/compat": r("packages/core/src/compat.ts"),
      "@signalfsm/core/debug": r("packages/core/src/debug.ts"),
      "@signalfsm/core": r("packages/core/src/index.ts"),
      "@signalfsm/signals": r("packages/signals/src/index.ts"),
      "@signalfsm/minimal": r("packages/minimal/src/index.ts"),
    },
  },
};
