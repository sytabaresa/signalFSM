import path from "node:path";
import { config, observable } from "@observablehq/notebook-kit/vite";

const rootDir = path.resolve(import.meta.dirname, "..");
const r = (rel) => path.resolve(rootDir, rel);

export default {
  ...config(),
  plugins: [observable()],
  resolve: {
    alias: {
      "@signal-fsm/core/adapter": r("packages/core/src/adapter.ts"),
      "@signal-fsm/core/compat": r("packages/core/src/compat.ts"),
      "@signal-fsm/core/debug": r("packages/core/src/debug.ts"),
      "@signal-fsm/core": r("packages/core/src/index.ts"),
      "@signal-fsm/signals": r("packages/signals/src/index.ts"),
      "@signal-fsm/minimal": r("packages/minimal/src/index.ts"),
    },
  },
};
