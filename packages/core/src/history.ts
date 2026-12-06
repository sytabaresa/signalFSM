import { invoke, state, watch } from './compat.js';
import {
  final,
  guard,
  immediate,
  isMachine,
  reduce,
  transition,
} from './machine.js';
import type {
  CompiledTransition,
  MachineDef,
  StateDef,
  StateItem,
  StatesMap,
  TransitionModifier,
} from './types.js';

/** Shallow history type constant (matches Kingly's `SHALLOW`). */
export const SHALLOW = 'shallow' as const;

/** Deep history type constant (matches Kingly's `DEEP`). */
export const DEEP = 'deep' as const;

/** Default context property key storing immutable `{ shallow, deep }` history maps. */
export const HISTORY_KEY = '__history' as const;

/** Supported UML/Kingly history pseudo-state kinds. */
export type HistoryType = typeof SHALLOW | typeof DEEP;

/** Immutable snapshot of recorded shallow and deep history targets by region path. */
export interface HistorySnapshot {
  readonly shallow: Record<string, string>;
  readonly deep: Record<string, string>;
}

/** Options accepted by {@link composeRegions}. */
export interface ComposeRegionsOptions {
  /** Prefix child state names with their parent region name (`true` by default, e.g. `'work.step1'`). */
  prefix?: boolean;
  /** Hierarchy delimiter used for state names and history pseudo-states (`'.'` by default). */
  delimiter?: string;
  /** Context key used to store immutable history maps (`'__history'` by default). */
  historyKey?: string;
}

/** Inline nested region map `{ initial, states }` accepted by {@link compound}. */
export interface InlineRegionConfig<S extends RegionInputMap = RegionInputMap> {
  readonly initial?: keyof S & string;
  readonly states: S;
}

/** Descriptor representing a compound state region before compilation by {@link composeRegions}. */
export interface CompoundRegionDef<
  Source extends MachineDef<any, any, any> | InlineRegionConfig<any> =
    | MachineDef<any, any, any>
    | InlineRegionConfig<any>,
  Items extends ReadonlyArray<StateItem<any, any, any, any, any>> = StateItem<
    any,
    any,
    any,
    any,
    any
  >[],
> {
  readonly _compound: 1;
  readonly regionName?: string;
  readonly source: Source;
  readonly items: Items;
}

/** Map of standard `StateDef` states and `CompoundRegionDef` compound regions passed to {@link composeRegions}. */
export type RegionInputMap = Record<
  string,
  StateDef<any, any, any> | CompoundRegionDef<any, any>
>;

interface RawAstTree {
  readonly initial: string;
  readonly entries: Record<string, RawAstEntry>;
}

type RawAstEntry =
  | { readonly kind: 'leaf'; readonly def: StateDef<any, any, any> }
  | {
      readonly kind: 'compound';
      readonly explicitRegion?: string;
      readonly tree: RawAstTree;
      readonly parentItems: ReadonlyArray<StateItem<any, any, any, any, any>>;
    };

/** Lazily allocated WeakMap preserving unflattened region ASTs without top-level side effects. */
let COMPOSED_AST: WeakMap<StatesMap, RawAstTree> | undefined;

function isCompoundDef(v: unknown): v is CompoundRegionDef<any, any> {
  return typeof v === 'object' && v !== null && (v as { _compound?: number })._compound === 1;
}

function isHistoryReducer(fn: unknown): boolean {
  return typeof fn === 'function' && (fn as { _hr?: number })._hr === 1;
}

function isHistoryPreserver(fn: unknown): boolean {
  return typeof fn === 'function' && (fn as { _hp?: number })._hp === 1;
}

/**
 * Return the shallow history pseudo-state target name for `region` (e.g. `'workspace.$H'`).
 * @param region - Compound region name or dot-separated region path.
 * @param delimiter - Optional delimiter (defaults to `'.'`).
 */
export function shallowHistory<R extends string>(
  region: R,
  delimiter = '.',
): `${R}.$H` {
  return `${region}${delimiter}$H` as `${R}.$H`;
}

/**
 * Return the deep history pseudo-state target name for `region` (e.g. `'workspace.$H*'`).
 * @param region - Compound region name or dot-separated region path.
 * @param delimiter - Optional delimiter (defaults to `'.'`).
 */
export function deepHistory<R extends string>(
  region: R,
  delimiter = '.',
): `${R}.$H*` {
  return `${region}${delimiter}$H*` as `${R}.$H*`;
}

/**
 * Construct a shallow or deep history pseudo-state target name (Kingly-compatible `historyState(type, region)`).
 * @param type - `'shallow'` (`SHALLOW`) or `'deep'` (`DEEP`).
 * @param region - Compound region name or path.
 * @param delimiter - Optional delimiter (defaults to `'.'`).
 */
export function historyState<R extends string>(
  type: typeof SHALLOW,
  region: R,
  delimiter?: string,
): `${R}.$H`;
export function historyState<R extends string>(
  type: typeof DEEP,
  region: R,
  delimiter?: string,
): `${R}.$H*`;
export function historyState<R extends string>(
  type: HistoryType,
  region: R,
  delimiter = '.',
): `${R}.$H` | `${R}.$H*` {
  return type === DEEP ? deepHistory(region, delimiter) : shallowHistory(region, delimiter);
}

/**
 * Check whether `currentState` lies inside `region` (matching `'region'` or `'region.*'`).
 * @param currentState - Active state string from `service.current()` or `snapshot.current`.
 * @param region - Compound region name or path.
 * @param delimiter - Hierarchy delimiter (defaults to `'.'`).
 */
export function isInRegion(
  currentState: string,
  region: string,
  delimiter = '.',
): boolean {
  return currentState === region || currentState.startsWith(`${region}${delimiter}`);
}

/**
 * Read the immutable `{ shallow, deep }` history snapshot recorded in `context`.
 * @param context - Machine context object.
 * @param historyKey - Optional custom history key (defaults to `'__history'`).
 */
export function getHistorySnapshot(
  context: unknown,
  historyKey: string = HISTORY_KEY,
): HistorySnapshot {
  if (context !== null && typeof context === 'object') {
    const raw = (context as Record<string, unknown>)[historyKey] as
      | Partial<HistorySnapshot>
      | undefined;
    if (raw && typeof raw === 'object') {
      return {
        shallow: raw.shallow ? { ...raw.shallow } : {},
        deep: raw.deep ? { ...raw.deep } : {},
      };
    }
  }
  return { shallow: {}, deep: {} };
}

/**
 * Declare a compound region from a child {@link MachineDef} or inline `{ initial, states }` config,
 * along with parent-level transitions (including `'done'` completion events and inherited events).
 */
export function compound<
  Source extends MachineDef<any, any, any> | InlineRegionConfig<any>,
  const Items extends ReadonlyArray<StateItem<any, any, any, any, any>> = [],
>(source: Source, ...items: Items): CompoundRegionDef<Source, Items>;
/**
 * Declare a compound region with an explicit region name.
 */
export function compound<
  Source extends MachineDef<any, any, any> | InlineRegionConfig<any>,
  const Items extends ReadonlyArray<StateItem<any, any, any, any, any>> = [],
>(
  regionName: string,
  source: Source,
  ...items: Items
): CompoundRegionDef<Source, Items>;
export function compound(
  nameOrSource: string | MachineDef<any, any, any> | InlineRegionConfig<any>,
  ...rest: any[]
): CompoundRegionDef<any, any> {
  if (typeof nameOrSource === 'string') {
    return {
      _compound: 1,
      regionName: nameOrSource,
      source: rest[0],
      items: rest.slice(1),
    };
  }
  return {
    _compound: 1,
    source: nameOrSource,
    items: rest,
  };
}

function toRawAstTree(
  source: MachineDef<any, any, any> | InlineRegionConfig<any>,
): RawAstTree {
  if (isMachine(source)) {
    const existing = COMPOSED_AST?.get(source.states);
    if (existing) {
      return {
        initial: source.initial,
        entries: existing.entries,
      };
    }
    const entries: Record<string, RawAstEntry> = Object.create(null);
    for (const key of Object.keys(source.states)) {
      entries[key] = { kind: 'leaf', def: source.states[key]! };
    }
    return {
      initial: source.initial,
      entries,
    };
  }

  const keys = Object.keys(source.states);
  const initial = source.initial ?? keys[0] ?? '';
  const entries: Record<string, RawAstEntry> = Object.create(null);
  for (const key of keys) {
    const val = source.states[key]!;
    if (isCompoundDef(val)) {
      entries[key] = {
        kind: 'compound',
        explicitRegion: val.regionName,
        tree: toRawAstTree(val.source),
        parentItems: val.items,
      };
    } else {
      entries[key] = { kind: 'leaf', def: val };
    }
  }
  return { initial, entries };
}

interface AncestorRecord {
  readonly region: string;
  readonly shallowTarget: string;
}

interface ScopeNode {
  readonly parent: ScopeNode | null;
  /** Maps local names (`'step1'`, `'sub'`, `'sub.$H'`, `'sub.$H*'`) to compiled global state names. */
  readonly localMap: Record<string, string>;
}

function resolveScopedTarget(rawTarget: string, scope: ScopeNode, delimiter: string): string {
  // Check exact match in current scope upward
  let cur: ScopeNode | null = scope;
  while (cur !== null) {
    if (rawTarget in cur.localMap) {
      return cur.localMap[rawTarget]!;
    }
    cur = cur.parent;
  }

  // Handle relative paths like `sub.$H`, `sub.$H*`, or `sub.leaf` within a nested scope
  const sepIdx = rawTarget.indexOf(delimiter);
  if (sepIdx > 0) {
    const head = rawTarget.slice(0, sepIdx);
    const tail = rawTarget.slice(sepIdx + delimiter.length);
    let walk: ScopeNode | null = scope;
    while (walk !== null) {
      if (head in walk.localMap) {
        return `${walk.localMap[head]!}${delimiter}${tail}`;
      }
      walk = walk.parent;
    }
  }

  return rawTarget;
}

/**
 * Wrap modifiers so user `reduce` / `transduce` functions that return a fresh object without `...ctx`
 * still preserve `ctx[historyKey]`, and append the ancestor history update `reduce`.
 */
function instrumentModifiersWithHistory(
  mods: TransitionModifier[],
  ancestors: readonly AncestorRecord[],
  exitedStateName: string,
  historyKey: string,
): TransitionModifier[] {
  const cleaned: TransitionModifier[] = [];

  for (let i = 0; i < mods.length; i++) {
    const mod = mods[i]!;
    if ((mod.k === 1 && isHistoryReducer(mod.f)) || isHistoryPreserver(mod.f)) {
      continue;
    }
    if (mod.k === 1) {
      const origReduce = mod.f;
      const wrappedReduce = (ctx: any, ev: any) => {
        const prevHist =
          ctx !== null && typeof ctx === 'object' ? ctx[historyKey] : undefined;
        const next = origReduce(ctx, ev);
        if (
          prevHist !== undefined &&
          next !== null &&
          typeof next === 'object' &&
          !(historyKey in next)
        ) {
          return Object.assign({}, next, { [historyKey]: prevHist });
        }
        return next;
      };
      (wrappedReduce as unknown as { _hp: number })._hp = 1;
      cleaned.push(reduce(wrappedReduce));
    } else if (mod.k === 7) {
      const origTransduce = mod.f;
      const wrappedTransduce = (ctx: any, ev: any) => {
        const prevHist =
          ctx !== null && typeof ctx === 'object' ? ctx[historyKey] : undefined;
        const res = origTransduce(ctx, ev);
        if (
          prevHist !== undefined &&
          res &&
          res.context !== null &&
          typeof res.context === 'object' &&
          !(historyKey in res.context)
        ) {
          return {
            context: Object.assign({}, res.context, { [historyKey]: prevHist }),
            outputs: res.outputs,
          };
        }
        return res;
      };
      (wrappedTransduce as unknown as { _hp: number })._hp = 1;
      cleaned.push({ k: 7, f: wrappedTransduce });
    } else {
      cleaned.push(mod);
    }
  }

  if (ancestors.length > 0) {
    const recordFn = (ctx: any) => {
      const base = ctx !== null && typeof ctx === 'object' ? ctx : {};
      const prev = base[historyKey] as HistorySnapshot | undefined;
      const nextShallow: Record<string, string> = prev?.shallow ? { ...prev.shallow } : {};
      const nextDeep: Record<string, string> = prev?.deep ? { ...prev.deep } : {};
      for (let i = 0; i < ancestors.length; i++) {
        const a = ancestors[i]!;
        nextShallow[a.region] = a.shallowTarget;
        nextDeep[a.region] = exitedStateName;
      }
      return Object.assign({}, base, {
        [historyKey]: {
          shallow: nextShallow,
          deep: nextDeep,
        },
      });
    };
    (recordFn as unknown as { _hr: number })._hr = 1;
    cleaned.push(reduce(recordFn));
  }

  return cleaned;
}

/**
 * Compile a map of standard states and {@link compound} regions (with `SHALLOW` and `DEEP` history
 * pseudo-states) into a standard `StatesMap` using **only `signalFSM`'s public DSL API**
 * (`state`, `final`, `invoke`, `transition`, `immediate`, `guard`, `reduce`, `watch`).
 *
 * Works identically across `interpret` (signals), `interpretPure` / `transitionStep` (stateless),
 * `minimal`, framework adapters (`react`, `solid`, `preact`, `vue`), and `@signal-fsm/wasm`.
 *
 * @param regionsConfig - Map of top-level states and `compound(...)` regions.
 * @param options - Optional `{ prefix, delimiter, historyKey }` settings.
 * @returns A compiled `StatesMap` ready to pass to `createMachine`.
 */
export function composeRegions<const R extends RegionInputMap>(
  regionsConfig: R,
  options?: ComposeRegionsOptions,
): StatesMap {
  const usePrefix = options?.prefix ?? true;
  const delimiter = options?.delimiter ?? '.';
  const historyKey = options?.historyKey ?? HISTORY_KEY;

  const rootTree = toRawAstTree({ states: regionsConfig });
  const outStates: StatesMap = {};

  interface PendingLeaf {
    readonly globalName: string;
    readonly def: StateDef<any, any, any>;
    readonly scope: ScopeNode;
    readonly ancestors: readonly AncestorRecord[];
    readonly inheritedTransitions: Array<{
      readonly item: CompiledTransition;
      readonly declScope: ScopeNode;
    }>;
    readonly inheritedDone: Array<{
      readonly item: CompiledTransition;
      readonly declScope: ScopeNode;
    }>;
    readonly inheritedWatchers: Array<{
      readonly selector: (ctx: any) => unknown;
      readonly event: string;
    }>;
  }

  interface PendingCompound {
    readonly regionId: string;
    readonly entryStateName: string;
    readonly initialChildGlobalName: string;
    readonly directChildGlobalNames: string[];
    readonly leafDescendantGlobalNames: string[];
  }

  const pendingLeaves: PendingLeaf[] = [];
  const pendingCompounds: PendingCompound[] = [];

  function registerTree(
    tree: RawAstTree,
    parentPrefix: string,
    parentScope: ScopeNode | null,
    ancestors: readonly AncestorRecord[],
    inheritedTransitions: PendingLeaf['inheritedTransitions'],
    inheritedDone: PendingLeaf['inheritedDone'],
    inheritedWatchers: PendingLeaf['inheritedWatchers'],
  ): {
    scope: ScopeNode;
    directChildren: string[];
    leafDescendants: string[];
    initialGlobalName: string;
  } {
    const localMap: Record<string, string> = Object.create(null);
    const keys = Object.keys(tree.entries);

    for (let i = 0; i < keys.length; i++) {
      const localKey = keys[i]!;
      const entry = tree.entries[localKey]!;
      const globalKey =
        usePrefix && parentPrefix ? `${parentPrefix}${delimiter}${localKey}` : localKey;
      localMap[localKey] = globalKey;

      if (entry.kind === 'compound') {
        const regId =
          usePrefix && parentPrefix
            ? `${parentPrefix}${delimiter}${entry.explicitRegion ?? localKey}`
            : (entry.explicitRegion ?? localKey);
        localMap[shallowHistory(localKey, delimiter)] = shallowHistory(regId, delimiter);
        localMap[deepHistory(localKey, delimiter)] = deepHistory(regId, delimiter);
        if (entry.explicitRegion && entry.explicitRegion !== localKey) {
          localMap[shallowHistory(entry.explicitRegion, delimiter)] = shallowHistory(
            regId,
            delimiter,
          );
          localMap[deepHistory(entry.explicitRegion, delimiter)] = deepHistory(
            regId,
            delimiter,
          );
        }
      }
    }

    const scope: ScopeNode = { parent: parentScope, localMap };
    const directChildren: string[] = [];
    const leafDescendants: string[] = [];

    for (let i = 0; i < keys.length; i++) {
      const localKey = keys[i]!;
      const entry = tree.entries[localKey]!;
      const globalKey = localMap[localKey]!;
      directChildren.push(globalKey);

      if (entry.kind === 'leaf') {
        leafDescendants.push(globalKey);
        pendingLeaves.push({
          globalName: globalKey,
          def: entry.def,
          scope,
          ancestors,
          inheritedTransitions,
          inheritedDone,
          inheritedWatchers,
        });
      } else {
        const regionId =
          usePrefix && parentPrefix
            ? `${parentPrefix}${delimiter}${entry.explicitRegion ?? localKey}`
            : (entry.explicitRegion ?? localKey);

        // Partition compound parent items using `state(...)` public API expansion
        const tempHolder = state(...entry.parentItems);
        const ownDone: PendingLeaf['inheritedDone'] = [];
        const ownTrans: PendingLeaf['inheritedTransitions'] = [];
        const ownWatch: PendingLeaf['inheritedWatchers'] = [];

        for (const evName of Object.keys(tempHolder.transitions)) {
          const list = tempHolder.transitions[evName]!;
          for (let j = 0; j < list.length; j++) {
            if (evName === 'done') {
              ownDone.push({ item: list[j]!, declScope: scope });
            } else {
              ownTrans.push({ item: list[j]!, declScope: scope });
            }
          }
        }
        for (let j = 0; j < tempHolder.watchers.length; j++) {
          const w = tempHolder.watchers[j]!;
          ownWatch.push({ selector: w.selector, event: w.event });
        }

        // Next-level ancestors: each child `C` of `regionId` sets `shallowTarget = C` for `regionId`,
        // while outer ancestors keep their own `shallowTarget = globalKey`!
        const childKeys = Object.keys(entry.tree.entries);
        const nextPrefix = usePrefix ? regionId : '';

        // Build child scope with per-direct-child shallowTarget tracking
        const subRes = registerCompoundChildren(
          entry.tree,
          regionId,
          nextPrefix,
          scope,
          ancestors,
          [...ownTrans, ...inheritedTransitions],
          ownDone,
          [...inheritedWatchers, ...ownWatch],
          childKeys,
        );

        for (let j = 0; j < subRes.leafDescendants.length; j++) {
          leafDescendants.push(subRes.leafDescendants[j]!);
        }

        pendingCompounds.push({
          regionId,
          entryStateName: globalKey,
          initialChildGlobalName: subRes.initialGlobalName,
          directChildGlobalNames: subRes.directChildren,
          leafDescendantGlobalNames: subRes.leafDescendants,
        });
      }
    }

    const initialGlobalName = localMap[tree.initial] ?? directChildren[0] ?? '';
    return { scope, directChildren, leafDescendants, initialGlobalName };
  }

  function registerCompoundChildren(
    tree: RawAstTree,
    regionId: string,
    regionPrefix: string,
    parentScope: ScopeNode,
    outerAncestors: readonly AncestorRecord[],
    inheritedTransitions: PendingLeaf['inheritedTransitions'],
    ownDone: PendingLeaf['inheritedDone'],
    inheritedWatchers: PendingLeaf['inheritedWatchers'],
    childKeys: string[],
  ): {
    directChildren: string[];
    leafDescendants: string[];
    initialGlobalName: string;
  } {
    const localMap: Record<string, string> = Object.create(null);

    for (let i = 0; i < childKeys.length; i++) {
      const localKey = childKeys[i]!;
      const entry = tree.entries[localKey]!;
      const globalKey =
        usePrefix && regionPrefix ? `${regionPrefix}${delimiter}${localKey}` : localKey;
      localMap[localKey] = globalKey;

      if (entry.kind === 'compound') {
        const subRegId =
          usePrefix && regionPrefix
            ? `${regionPrefix}${delimiter}${entry.explicitRegion ?? localKey}`
            : (entry.explicitRegion ?? localKey);
        localMap[shallowHistory(localKey, delimiter)] = shallowHistory(subRegId, delimiter);
        localMap[deepHistory(localKey, delimiter)] = deepHistory(subRegId, delimiter);
        if (entry.explicitRegion && entry.explicitRegion !== localKey) {
          localMap[shallowHistory(entry.explicitRegion, delimiter)] = shallowHistory(
            subRegId,
            delimiter,
          );
          localMap[deepHistory(entry.explicitRegion, delimiter)] = deepHistory(
            subRegId,
            delimiter,
          );
        }
      }
    }

    const scope: ScopeNode = { parent: parentScope, localMap };
    const directChildren: string[] = [];
    const leafDescendants: string[] = [];

    for (let i = 0; i < childKeys.length; i++) {
      const localKey = childKeys[i]!;
      const entry = tree.entries[localKey]!;
      const globalKey = localMap[localKey]!;
      directChildren.push(globalKey);

      const childAncestors: AncestorRecord[] = [
        ...outerAncestors,
        { region: regionId, shallowTarget: globalKey },
      ];

      if (entry.kind === 'leaf') {
        // Non-final leaves (and idle leaves in regions without a `done` exit) count as history targets
        if (!entry.def.final || ownDone.length === 0) {
          leafDescendants.push(globalKey);
        }
        pendingLeaves.push({
          globalName: globalKey,
          def: entry.def,
          scope,
          ancestors: childAncestors,
          inheritedTransitions,
          inheritedDone: ownDone,
          inheritedWatchers,
        });
      } else {
        const subRegionId =
          usePrefix && regionPrefix
            ? `${regionPrefix}${delimiter}${entry.explicitRegion ?? localKey}`
            : (entry.explicitRegion ?? localKey);

        const tempHolder = state(...entry.parentItems);
        const subDone: PendingLeaf['inheritedDone'] = [];
        const subTrans: PendingLeaf['inheritedTransitions'] = [];
        const subWatch: PendingLeaf['inheritedWatchers'] = [];

        for (const evName of Object.keys(tempHolder.transitions)) {
          const list = tempHolder.transitions[evName]!;
          for (let j = 0; j < list.length; j++) {
            if (evName === 'done') {
              subDone.push({ item: list[j]!, declScope: scope });
            } else {
              subTrans.push({ item: list[j]!, declScope: scope });
            }
          }
        }
        for (let j = 0; j < tempHolder.watchers.length; j++) {
          const w = tempHolder.watchers[j]!;
          subWatch.push({ selector: w.selector, event: w.event });
        }

        const subRes = registerCompoundChildren(
          entry.tree,
          subRegionId,
          usePrefix ? subRegionId : '',
          scope,
          childAncestors,
          [...subTrans, ...inheritedTransitions],
          subDone,
          [...inheritedWatchers, ...subWatch],
          Object.keys(entry.tree.entries),
        );

        for (let j = 0; j < subRes.leafDescendants.length; j++) {
          leafDescendants.push(subRes.leafDescendants[j]!);
        }

        pendingCompounds.push({
          regionId: subRegionId,
          entryStateName: globalKey,
          initialChildGlobalName: subRes.initialGlobalName,
          directChildGlobalNames: subRes.directChildren,
          leafDescendantGlobalNames: subRes.leafDescendants,
        });
      }
    }

    const initialGlobalName = localMap[tree.initial] ?? directChildren[0] ?? '';
    return { directChildren, leafDescendants, initialGlobalName };
  }

  registerTree(rootTree, '', null, [], [], [], []);

  // 1. Emit compound entry states and Shallow ($H) + Deep ($H*) history pseudo-states via public `state`/`immediate`/`guard`
  for (let i = 0; i < pendingCompounds.length; i++) {
    const c = pendingCompounds[i]!;

    // Normal compound entry state -> enters initial child
    outStates[c.entryStateName] = state(immediate(c.initialChildGlobalName));

    // Shallow history pseudo-state (`region.$H`) -> restores direct child (which enters its own initial if compound)
    const shallowItems: StateItem[] = [];
    for (let j = 0; j < c.directChildGlobalNames.length; j++) {
      const childTarget = c.directChildGlobalNames[j]!;
      shallowItems.push(
        immediate(
          childTarget,
          guard((ctx: any) => {
            const hs =
              ctx !== null && typeof ctx === 'object' ? ctx[historyKey] : undefined;
            return hs?.shallow?.[c.regionId] === childTarget;
          }),
        ),
      );
    }
    shallowItems.push(immediate(c.initialChildGlobalName));
    outStates[shallowHistory(c.regionId, delimiter)] = state(...shallowItems);

    // Deep history pseudo-state (`region.$H*`) -> restores exact leaf descendant at any depth
    const deepItems: StateItem[] = [];
    for (let j = 0; j < c.leafDescendantGlobalNames.length; j++) {
      const leafTarget = c.leafDescendantGlobalNames[j]!;
      deepItems.push(
        immediate(
          leafTarget,
          guard((ctx: any) => {
            const hs =
              ctx !== null && typeof ctx === 'object' ? ctx[historyKey] : undefined;
            return hs?.deep?.[c.regionId] === leafTarget;
          }),
        ),
      );
    }
    deepItems.push(immediate(c.initialChildGlobalName));
    outStates[deepHistory(c.regionId, delimiter)] = state(...deepItems);
  }

  // 2. Emit leaf states using public `state`, `final`, `invoke`, `transition`, `immediate`, `watch`
  for (let i = 0; i < pendingLeaves.length; i++) {
    const leaf = pendingLeaves[i]!;
    const src = leaf.def;

    // Final leaf state inside a compound region with `transition('done', ...)` -> fires composition `done` via `immediate`
    if (src.final) {
      if (leaf.inheritedDone.length > 0) {
        const doneImms: StateItem[] = [];
        for (let j = 0; j < leaf.inheritedDone.length; j++) {
          const d = leaf.inheritedDone[j]!;
          const resolvedTo = resolveScopedTarget(d.item.to, d.declScope, delimiter);
          const mods = instrumentModifiersWithHistory(
            d.item.m,
            leaf.ancestors,
            leaf.globalName,
            historyKey,
          );
          doneImms.push(immediate(resolvedTo, ...mods));
        }
        outStates[leaf.globalName] = state(...doneImms);
        continue;
      }
      if (leaf.inheritedTransitions.length === 0 && leaf.inheritedWatchers.length === 0) {
        outStates[leaf.globalName] = final();
        continue;
      }
    }

    const items: StateItem[] = [];

    // Watchers (own + inherited from enclosing compound regions)
    for (let j = 0; j < src.watchers.length; j++) {
      const w = src.watchers[j]!;
      items.push(watch(w.selector, w.event));
    }
    for (let j = 0; j < leaf.inheritedWatchers.length; j++) {
      const w = leaf.inheritedWatchers[j]!;
      items.push(watch(w.selector, w.event));
    }

    // Immediate transitions
    for (let j = 0; j < src.immediates.length; j++) {
      const imm = src.immediates[j]!;
      const resolvedTo = resolveScopedTarget(imm.to, leaf.scope, delimiter);
      const mods = instrumentModifiersWithHistory(
        imm.m,
        leaf.ancestors,
        leaf.globalName,
        historyKey,
      );
      items.push(immediate(resolvedTo, ...mods));
    }

    // Own event transitions (child priority)
    for (const evName of Object.keys(src.transitions)) {
      const list = src.transitions[evName]!;
      for (let j = 0; j < list.length; j++) {
        const t = list[j]!;
        const resolvedTo = resolveScopedTarget(t.to, leaf.scope, delimiter);
        const mods = instrumentModifiersWithHistory(
          t.m,
          leaf.ancestors,
          leaf.globalName,
          historyKey,
        );
        items.push(transition(evName, resolvedTo, ...mods));
      }
    }

    // Inherited compound transitions (evaluated after child transitions for the same event)
    for (let j = 0; j < leaf.inheritedTransitions.length; j++) {
      const inh = leaf.inheritedTransitions[j]!;
      const evName = inh.item.from!;
      const resolvedTo = resolveScopedTarget(inh.item.to, inh.declScope, delimiter);
      const mods = instrumentModifiersWithHistory(
        inh.item.m,
        leaf.ancestors,
        leaf.globalName,
        historyKey,
      );
      items.push(transition(evName, resolvedTo, ...mods));
    }

    if (src.invokeKind !== 0) {
      outStates[leaf.globalName] = invoke(src.invokeSource as any, ...items);
    } else {
      outStates[leaf.globalName] = state(...items);
    }
  }

  (COMPOSED_AST ??= new WeakMap()).set(outStates, rootTree);
  return outStates;
}

