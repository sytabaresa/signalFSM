import path from "node:path";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import press from "fumapress/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";

const packagesDir = path.resolve(import.meta.dirname, "../packages");

export default defineConfig({
  plugins: [
    press({
      components: "./src/mdx-components.tsx",
    }),
    fumadocsMdx(),
    tailwindcss(),
  ],
  optimizeDeps: {
    include: ["elkjs/lib/elk.bundled.js", "@xyflow/react", "react-simple-code-editor"],
  },
  resolve: {
    alias: {
      "@signalfsm/core/compat": path.join(packagesDir, "core/src/compat.ts"),
      "@signalfsm/core/debug": path.join(packagesDir, "core/src/debug.ts"),
      "@signalfsm/core/adapter": path.join(packagesDir, "core/src/adapter.ts"),
      "@signalfsm/core": path.join(packagesDir, "core/src/index.ts"),
      "@signalfsm/signals": path.join(packagesDir, "signals/src/index.ts"),
      "@signalfsm/minimal": path.join(packagesDir, "minimal/src/index.ts"),
    },
  },
});
