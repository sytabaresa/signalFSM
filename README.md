# signalFSM (`signal-fsm` / `@signal-fsm/core`)

A small (~2kB), functional, and immutable Finite State Machine (FSM) / Statecharts library powered by **push-pull Signals**. Using state machines for your components brings a declarative programming approach to application state—spanning React, Solid, Preact, and Vue in the browser down to C99 microcontrollers, WebAssembly, and MicroPython in the hardware.

> **Looking for package-by-package API docs and framework snippets?** See [PACKAGES.md](./PACKAGES.md).

---

## ✨ Features

- ⚡ **Signals-native state**: `service.current()` and `service.context()` are callable reactive signals (`.peek()` for untracked reads, `.subscribe()` for Svelte/external stores).
- 🔀 **Glitch-free `immediate()` chains**: Eventless transitions settle synchronously inside a single batched frame before effects flush.
- 👀 **Reactive `watch()` transitions**: Trigger machine events automatically when external or context signals change.
- 🛑 **Safe async cancellation**: Lazy `AbortController` (`meta.signal`) and `meta.onCleanup` in JS/Wasm, backed by an `epoch` counter that discards stale completions in 2 instructions across every target (JS, C99, Wasm, MicroPython).
- 🧱 **Monomorphic core + optional ergonomic layer**: Core builders avoid polymorphic `Object.keys()` heuristics and `Symbol.for` / `Set` allocations; `compat` wraps them cleanly when you want `robot3`-style shorthand.
- 🔌 **First-class framework adapters**: `@signal-fsm/react`, `@signal-fsm/solid` (including `solid-js/store` reconciliation), `@signal-fsm/preact`, `@signal-fsm/vue`, or bring your own `SignalAdapter` via `createInterpreter`.
- 📦 **ES2015 ESM + CJS**: Published with dual `.js` / `.cjs` bundles and full `.d.ts` / `.d.cts` type inference.

---

## ⚡ Quick Example (TypeScript)

```ts
import { createMachine, state, final, transition, reduce, interpret, effect } from 'signal-fsm';

const counter = createMachine(
  {
    active: state(
      transition('INC', 'active', reduce((ctx) => ({ count: ctx.count + 1 }))),
      transition('STOP', 'done'),
    ),
    done: final(),
  },
  { count: 0 },
);

const service = interpret(counter);
const stop = effect(() => console.log(service.current(), service.context().count));

service.send('INC');  // logs: active 1
service.send('STOP'); // logs: done 1

stop();
service.dispose();
```

---

## Why Finite State Machines / StateCharts?
It is a robust paradigm for general purpose programming, but also recommended for high availability, performance and modeling sw/hw applications, is in use in so many applications such as software, embedded applications, hardware, electronics and many things that keep us alive. 
From an 8-bit microcontroller to a large application, the use of FSM/StateCharts can be useful to understand, model (and implement) solutions for complex logic and interactions environments. 


Historically StateCharts were associated with a Graphical Modeling, but StateCharts don't limit to modeling and fancy drawings, libraries like this can be used to implement fsm/statechart as it in code! Even you don’t need to draw something when you can start to program a FSM (see examples).

If only the [Apollo 11 assembler programmers](https://github.com/chrislgarry/Apollo-11) (1969) had known this [paradigm](https://www.inf.ed.ac.uk/teaching/courses/seoc/2005_2006/resources/statecharts.pdf) (1984) before designing their electronic and user interface systems :smiling_face_with_tear:	

### Useful resources

- [Welcome to the world of StateCharts](https://statecharts.dev/)
- Highly recommended conference (UI conference, but the explanations can be applied in general): [State of the Art Web User Interfaces with State Machines - David Khourshid](https://www.youtube.com/watch?v=OVS9cKNK00U) and his [slides](https://slides.com/davidkhourshid/statecharts-fsf)
- Another conference from the same author, I like the analogy of Pacman: [David Khourshid - Infinitely Better UIs with Finite Automata](https://www.youtube.com/watch?v=VU1NKX6Qkxc) and his [slides](https://slides.com/davidkhourshid/finite-state-machines)
- Wikipedia article about [StateCharts](https://en.wikipedia.org/wiki/State_diagram) and [FSMs](https://en.wikipedia.org/wiki/Finite-state_machine#Mathematical_model) (Mathematical Model)
- Original paper: [STATECHARTS: A VISUAL FORMALISM FOR COMPLEX SYSTEMS](https://www.inf.ed.ac.uk/teaching/courses/seoc/2005_2006/resources/statecharts.pdf)
- [StateChart Autocoding for Curiosity Rover](https://blog.nomagic.com/statechart-autocoding-curiosity-rover/)
- Spanish conference: [This is how Apollo 11 was programmed in 1969](https://www.youtube.com/watch?v=tP0XQYC4rjI) about curiosities and complexities of Apollo 11 (and its errors), English subtitles with auto CC  
- [Apollo Guidance Computer (AGC)](https://www.ibiblio.org/apollo/#gsc.tab=0) and [github code](https://github.com/chrislgarry/Apollo-11), will be interesting if all AGC can be programmed in StateCharts :stuck_out_tongue:


---

## 🌍 Multi-Language & Multi-Target Support

One shared state-machine model (CSR transition tables, `guard`, `action`/`reduce`, `immediate`, `epoch` cancellation, and bitmask micro-signals) implemented natively for each environment:

| Language / Runtime          | Location                                                       | Memory & Reactivity Model                                                                                               |
| --------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **TypeScript / JavaScript** | [`packages/core`](./packages/core), [`packages/*`](./packages) | ES2015 ESM + CJS, built-in micro-signals or React / Solid / Preact / Vue adapters                                       |
| **C99 (MCUs / Embedded)**   | [`targets/c`](./targets/c)                                     | `0 malloc`, Flash-friendly CSR arrays, in-place `void *ctx`, multi-word bitset signals                                  |
| **WebAssembly + Browser**   | [`packages/wasm`](./packages/wasm)                             | `clang --target=wasm32` (`3,981 B`), growable linear memory + full JS `Promise` / `AbortController` / `watch` expansion |
| **MicroPython / Python 3**  | [`targets/micropython`](./targets/micropython)                 | `__slots__`, zero `set()`, arbitrary-precision `int` bitmask signals, in-place `ctx`                                    |


---

## 📏 Bundle Size

No runtime dependencies in `@signal-fsm/core`. Measured with `esbuild` minification via `pnpm run size:report` ([sizes.json](./sizes.json), peer frameworks externalized):

| Target / Scenario                       |    Minified |        Gzip |  Brotli | Notes                                  |
| --------------------------------------- | ----------: | ----------: | ------: | -------------------------------------- |
| `vanilla-core-callback` (`minimal`)     | **2,689 B** | **1,298 B** | 1,196 B | Zero-signal callback-only core         |
| `signalfsm.wasm` (raw C99 → Wasm)       | **3,981 B** |           — |       — | Clang `wasm32 -Oz -nostdlib` binary    |
| `vue-reactivity` (`@signal-fsm/vue`)    | **3,943 B** | **1,796 B** | 1,664 B | Adapter + minimal DSL                  |
| `preact-signals` (`@signal-fsm/preact`) | **4,200 B** | **1,914 B** | 1,779 B | Adapter + minimal DSL                  |
| `solid` (`@signal-fsm/solid`)           | **4,463 B** | **2,043 B** | 1,907 B | Native `createSignal` / `createMemo`   |
| `vanilla-signals` (`signal-fsm`)        | **5,187 B** | **2,324 B** | 2,149 B | Built-in micro-signals + `compat` DSL  |
| `svelte-store` (`service.subscribe`)    | **5,131 B** | **2,299 B** | 2,120 B | Svelte store contract                  |
| `react-signals` (`@signal-fsm/react`)   | **7,728 B** | **3,158 B** | 2,905 B | `useSyncExternalStore` + `useSelector` |

---

## 🚀 Performance (and Why)

`signalFSM` doesn't rely on microbenchmark tricks — it gets its speed by avoiding work on the hot path:
1. **No `Set` or `[...subs]` spread on signal writes**: `signals.ts` tracks subscribers in flat arrays with O(1) swap-and-pop unlinking and iterates directly during `notify()`.
2. **No per-`send()` closure allocation in core**: `_stepEnter()` / `_stepExit()` manage batching and untracked reads without allocating wrapper closures on every transition.
3. **Flat compiled states**: Transitions are indexed at `createMachine()` time, and plain states share a single `EMPTY` sentinel for unused `immediates` / `watchers`.
4. **No 32/64 subscriber ceiling in C/Wasm/Python**: C99 and Wasm use multi-word `uint32_t` bitsets with `__builtin_ctz`; Python/MicroPython uses arbitrary-precision `int` bitmasks (`mask & -mask`).

Measured in `pnpm run bench` ([bench/transitions.bench.ts](./bench/transitions.bench.ts), compared against `robot3` on Node):
- **Ping-pong (`send('NEXT')`)**: `~2.70M ops/s` (`minimal`, ~6.6× `robot3`) and `~1.94M–3.67M ops/s` (reactive `signal-fsm`, ~5.5× `robot3`)
- **2-hop `immediate()` chain**: `~1.75M ops/s` (~14–15× `robot3`)
- **Service instantiation (`interpret() + send()`)**: `~270k ops/s` (`minimal`) / `~206k ops/s` (`signal-fsm`)

*(Microbenchmarks measure transition dispatch overhead; in UI apps, your framework's DOM/render work will still dominate.)*

---

## 📚 Documentation

- **[PACKAGES.md](./PACKAGES.md)** — Usage guides for React, SolidJS, Preact, Vue, Wasm, `minimal`, `debug`, C99, and MicroPython
- **[ARCHITECTURE.md](./ARCHITECTURE.md)** — Internal reactive graph and interpreter lifecycle
- **[OPTIMIZATION.md](./OPTIMIZATION.md)** — Function-by-function size/speed analysis & C/Wasm/MicroPython design
- **[POLYMORPHISM.md](./POLYMORPHISM.md)** — Monomorphic core vs. `compat` polymorphism boundaries

---

## 🛠️ Verification

```bash
pnpm run typecheck                                                   # TypeScript across all 6 workspace packages + root
pnpm test                                                            # Vitest (core, React, Solid, Preact, Vue, Wasm, types)
pnpm run build                                                       # ESM + CJS + DTS + signalfsm.wasm
make -C targets/c test                                               # C99 (-std=c99 -Wall -Wextra -Werror)
PYTHONPATH=targets/micropython python3 -m unittest targets/micropython/test_signalfsm.py -v  # Python / MicroPython
```
