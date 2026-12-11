# signalFSM Documentation

Documentation site for **signalFSM**, built with [Fumapress](https://fumapress.dev), [Fumadocs](https://fumadocs.dev), Tailwind CSS, and Vite.

## Getting Started

Install dependencies from the `docs/` directory:

```sh
pnpm install
```

Start the local development server:

```sh
pnpm dev
```

## Scripts

| Command            | Description                                    |
| ------------------ | ---------------------------------------------- |
| `pnpm dev`         | Start the Fumapress development server         |
| `pnpm build`       | Build the static/production documentation site |
| `pnpm start`       | Preview the built documentation site           |
| `pnpm types:check` | Run TypeScript typechecking (`tsc --noEmit`)   |

## Structure

- `content/docs/` — MDX documentation pages and `meta.json` navigation configs:
  - `tutorials/` — Step-by-step getting-started tutorials
  - `guides/` — Practical guides (testing, debugging, migration, WASM/C99/MicroPython)
  - `concepts/` — Core concepts (machines, states, transitions, guards, reducers, watchers, invoke, transducers)
  - `integrations/` — Framework adapters (`@signalfsm/react`, `@signalfsm/solid`, `@signalfsm/preact`, `@signalfsm/vue`, `@signalfsm/svelte`, `@signalfsm/signals`)
  - `cookbook/` — Common real-world patterns and recipes
  - `api/` — API reference for core, adapters, and debug utilities
  - `best-practices/` & `comparisons/` — Design patterns and library comparisons
- `src/` — Application entry, pages, Tailwind styles (`app.css`), MDX component mappings (`mdx-components.tsx`), and interactive diagram/playground components (`components/`).
