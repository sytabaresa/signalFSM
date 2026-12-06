# Synthetic Event & Item-Expansion Pattern

This document records the **synthetic event + compile-time expansion** pattern (previously used by `watch()` in `compat.ts` and still used when compiling watchers into flat CSR edge tables in `@signal-fsm/wasm`) for future reference when designing DSL extensions.

---

## 1. The Pattern

When a DSL feature needs to trigger a transition (with `guard`, `reduce`, `action`, `output`, or `transduce`) on a runtime that only dispatches named events through `stateDef.transitions[event]`, you can desugar it at machine-definition time into two standard items:

1. A **trigger descriptor** carrying a unique synthetic event name (e.g. `__w1`, `__t2`).
2. A standard **`transition(syntheticEvent, target, ...modifiers)`** placed in `stateDef.transitions`.

```ts
let nextId = 0;

interface SyntheticItem<C = object, Target extends string = string, E = object> {
  readonly k: 5;
  readonly selector: (ctx: C) => unknown;
  readonly event: string;
  readonly _t?: TransitionDef<string, Target, C, E>;
}

function expandItems(items: ReadonlyArray<StateItem>): StateItem[] {
  let out: StateItem[] | null = null;
  for (let i = 0; i < items.length; i++) {
    const item = items[i] as SyntheticItem;
    if (item.k === 5 && item._t) {
      // Lazily allocate only if an inline item is present
      out ??= items.slice(0, i) as StateItem[];
      out.push({ k: 5, selector: item.selector, event: item.event }, item._t);
    } else if (out) {
      out.push(item as StateItem);
    }
  }
  return out ?? (items as StateItem[]);
}
```

### Usage in a DSL Helper
```ts
function onCondition<C, Target extends string>(
  selector: (ctx: C) => unknown,
  target: Target,
  ...m: TransitionModifier<C, unknown>[]
) {
  const ev = `__cond${++nextId}`;
  return {
    k: 5,
    selector,
    event: ev,
    _t: transition(ev, target, ...m),
  };
}
```

At runtime, the trigger simply calls `send(ev, payload)`, and the interpreter's normal `send()` pipeline handles guards, reducers, actions, outputs, `immediate` chains, and tracer events with zero special-casing.

---

## 2. When to Use Synthetic Events vs. First-Class `StateItem`s

| Approach | Use When | Trade-offs |
| :--- | :--- | :--- |
| **Synthetic Event (`__wN` + `expandItems`)** | Targeting an engine that only understands `(state, eventId) -> target` edges (such as `@signal-fsm/wasm` CSR tables), or adding user-land DSL sugar (timers, shortcuts, intervals) without modifying `@signal-fsm/core`. | Adds synthetic `__*` keys to `stateDef.transitions`, allocates a new array in `expandItems` when present, and adds a small amount of wrapper code. |
| **First-Class `StateItem` (`{ k: 5, from: null, to, m, selector }`)** | The interpreter already manages a dedicated array (e.g., `def.watchers`, `def.immediates`). | Keeps `stateDef.transitions` clean, avoids `expandItems()` and global `nextId` counters, and allows `matchTransitions` / `runModifiers` / `checkContracts` to work uniformly. |

---

## 3. Wasm CSR Example

In [packages/wasm/src/index.ts](file:///home/syta/Documents/repos/signalFSM/packages/wasm/src/index.ts), `def.watchers` are first-class in JS (`{ k: 5, from: null, to, m, selector }`), and the Wasm compiler maps each watcher to a synthetic edge ID `__w${stateIdx}_${watcherIdx}` during `compileMachineToWasm()` so the C/Wasm CSR transition table executes watcher guards and actions without any Wasm-side watcher logic.

