import { HomeLayout } from "fumadocs-ui/layouts/home";
import Link from "fumadocs-core/link";
import { FSMPlayground } from "../components/playground/FSMPlayground";
import { PLAYGROUND_EXAMPLES } from "../components/playground/examples";

export async function getConfig() {
  return {
    render: "static" as const,
    data: {
      title: "signalFSM — Signals-Native Finite State Machines & Statecharts",
      description:
        "A tiny (~2kB), functional, TypeScript-first finite state machine and state transducer library powered by push-pull Signals, spanning UI frameworks to Wasm, C99, and MicroPython.",
    },
  };
}

export default function HomePage() {
  const fetchExample = PLAYGROUND_EXAMPLES[0]!;

  return (
    <HomeLayout
      githubUrl="https://github.com/sytabaresa/signalFSM"
      nav={{
        title: (
          <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-xs font-bold text-white">
              sF
            </span>
            <span>signalFSM</span>
            <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-mono font-medium text-indigo-500 dark:text-indigo-400">
              v0.1.0
            </span>
          </span>
        ),
        url: "/",
      }}
      links={[
        { text: "Docs", url: "/docs" },
        { text: "Tutorials", url: "/docs/tutorials" },
        { text: "API", url: "/docs/api" },
        { text: "Playground", url: "/playground" },
        { text: "Blog", url: "/blog" },
        { text: "Changelog", url: "/changelog" },
      ]}
    >
      <main className="mx-auto max-w-6xl px-6 py-14 space-y-20">
        {/* Hero */}
        <section className="text-center space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-3 py-1 text-xs font-medium text-indigo-600 dark:text-indigo-300">
            <span>v0.1.0</span>
            <span>·</span>
            <span>~2.7 kB minimal · 3.9 kB Wasm · C99 · MicroPython</span>
          </div>

          <h1 className="mx-auto max-w-3xl text-4xl font-bold tracking-tight sm:text-6xl">
            Finite State Machines powered by{" "}
            <span className="bg-gradient-to-r from-indigo-500 to-cyan-400 bg-clip-text text-transparent">
              Push-Pull Signals
            </span>
          </h1>

          <p className="mx-auto max-w-2xl text-base text-fd-muted-foreground sm:text-lg">
            Functional, immutable, TypeScript-first state machines and Mealy transducers.
            Glitch-free <code className="font-mono text-sm">immediate()</code> chains,
            reactive <code className="font-mono text-sm">watch()</code>, and epoch-safe{" "}
            <code className="font-mono text-sm">invoke()</code> cancellation—across React,
            Solid, Preact, Vue, Svelte, WebAssembly, C99, and MicroPython.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              href="/docs/tutorials"
              className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow hover:bg-indigo-500"
            >
              Get Started
            </Link>
            <Link
              href="/playground"
              className="rounded-lg border border-fd-border bg-fd-card px-5 py-2.5 text-sm font-semibold hover:bg-fd-accent"
            >
              Open Playground
            </Link>
            <Link
              href="/docs/api"
              className="rounded-lg border border-fd-border px-5 py-2.5 text-sm font-medium text-fd-muted-foreground hover:text-fd-foreground"
            >
              API Reference
            </Link>
          </div>
        </section>

        {/* Interactive Hero Playground */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold">Try it live in your browser</h2>
              <p className="text-sm text-fd-muted-foreground">
                Click event pills on the diagram or edit the TypeScript code in real time.
              </p>
            </div>
            <Link
              href="/playground"
              className="text-sm font-medium text-indigo-500 hover:underline"
            >
              Full-page Playground →
            </Link>
          </div>
          <FSMPlayground
            code={fetchExample.code}
            codes={fetchExample.codes}
            highlightActiveState={true}
            title="fetch"
            defaultTab="code"
            height={460}
          />
        </section>

        {/* Feature Grid */}
        <section className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {[
            {
              title: "Signals-Native State",
              desc: "service.current(), context(), outputs(), and child() are callable reactive signals with O(1) swap-and-pop subscriptions.",
            },
            {
              title: "Glitch-Free immediate() & watch()",
              desc: "Eventless immediate() chains settle synchronously inside a single batched frame before effects flush.",
            },
            {
              title: "Mealy Transducer Outputs",
              desc: "Model pure UI commands with output() and transduce()—accumulated across send(), immediate(), and child done hops.",
            },
            {
              title: "Epoch-Safe Async Cancellation",
              desc: "Lazy AbortController (meta.signal) and onCleanup backed by an epoch counter that discards stale completions in 2 instructions.",
            },
            {
              title: "Every UI Framework",
              desc: "First-class adapters for React, SolidJS, Preact, Vue 3, Svelte, plus callback-only @signal-fsm/minimal.",
            },
            {
              title: "Wasm, C99 & MicroPython",
              desc: "One shared CSR state-machine model compiled to 3,981 B Wasm, 0-malloc C99 for MCUs, and __slots__ MicroPython.",
            },
          ].map((f) => (
            <div
              key={f.title}
              className="rounded-xl border border-fd-border bg-fd-card p-5 space-y-2"
            >
              <h3 className="font-semibold">{f.title}</h3>
              <p className="text-sm text-fd-muted-foreground leading-relaxed">{f.desc}</p>
            </div>
          ))}
        </section>

        {/* Quick Install */}
        <section className="rounded-xl border border-fd-border bg-fd-card p-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="font-semibold">Install in seconds</h3>
            <p className="text-sm text-fd-muted-foreground">
              Zero runtime dependencies in @signal-fsm/core. Dual ESM + CJS + full TypeScript inference.
            </p>
          </div>
          <pre className="rounded-lg border border-fd-border bg-fd-background px-4 py-2.5 font-mono text-xs">
            pnpm add @signal-fsm/core @signal-fsm/signals
          </pre>
        </section>
      </main>
    </HomeLayout>
  );
}
