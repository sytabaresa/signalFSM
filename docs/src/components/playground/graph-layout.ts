import dagre from "@dagrejs/dagre";
import { InvokeKind, ModifierKind, type MachineDef } from "@signal-fsm/core";
import type { Edge, Node } from "@xyflow/react";

export interface StateNodeData extends Record<string, unknown> {
  label: string;
  stateName: string;
  isInitial: boolean;
  isFinal: boolean;
  isCurrent: boolean;
  invokeKind: InvokeKind;
}

export interface GroupNodeData extends Record<string, unknown> {
  label: string;
  stateName: string;
  isCurrent: boolean;
  hasHistory: boolean;
}

export interface HistoryNodeData extends Record<string, unknown> {
  rememberedState: string;
}

export type DiagramDirection = "LR" | "TB";

export interface TransitionEdgeData extends Record<string, unknown> {
  label: string;
  kind: "transition" | "immediate" | "watch" | "initial" | "history";
  modifiers: string[];
  isEnabled: boolean;
  isHighlighted: boolean;
  isSelfLoop: boolean;
  isBackward?: boolean;
  direction?: DiagramDirection;
  slotIndex?: number;
  pairTotal?: number;
  onSendEvent?: (event: string) => void;
}

const NODE_WIDTH = 148;
const NODE_HEIGHT = 48;

function getModifierNames(mods: readonly { readonly k: ModifierKind }[]): string[] {
  const names: string[] = [];
  for (const m of mods) {
    if (m.k === ModifierKind.Guard && !names.includes("guard")) names.push("guard");
    else if (m.k === ModifierKind.Reduce && !names.includes("reduce")) names.push("reduce");
    else if (m.k === ModifierKind.Action && !names.includes("action")) names.push("action");
    else if (m.k === ModifierKind.Output && !names.includes("output")) names.push("output");
    else if (m.k === ModifierKind.Transduce && !names.includes("transduce")) names.push("transduce");
  }
  return names;
}

interface SubgraphLayout {
  nodes: Node[];
  edges: Edge[];
  width: number;
  height: number;
}

/**
 * Lay out a single MachineDef using a flat (non-compound) Dagre graph.
 * Child machines invoked via `invokeMachine` are laid out recursively first,
 * avoiding Dagre's compound-graph `rank` crashes when edges connect to groups.
 */
function layoutMachineFlat(
  m: MachineDef,
  prefix: string,
  parentGroupId: string | undefined,
  activeState: string,
  childCurrentState: string | null | undefined,
  onSendEvent: ((event: string) => void) | undefined,
  edgeCounter: { value: number },
  direction: DiagramDirection,
): SubgraphLayout {
  const stateNames = Object.keys(m.states);
  if (stateNames.length === 0) {
    return { nodes: [], edges: [], width: 220, height: 120 };
  }

  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({
    rankdir: direction,
    nodesep: direction === "LR" ? 78 : 96,
    ranksep: direction === "LR" ? 155 : 115,
    marginx: 24,
    marginy: 24,
  });
  g.setDefaultEdgeLabel(() => ({}));

  const nodeId = (name: string) => `${prefix}${name}`;
  const rawNodes: Node[] = [];
  const rawEdges: Edge[] = [];
  const childSubgraphs = new Map<string, SubgraphLayout>();

  // 1. Register state nodes (and lay out any child machines recursively)
  for (const name of stateNames) {
    const def = m.states[name]!;
    const id = nodeId(name);
    const isChildMachine =
      def.invokeKind === InvokeKind.Machine &&
      def.invokeSource &&
      typeof def.invokeSource === "object" &&
      "states" in (def.invokeSource as object);

    if (isChildMachine) {
      const childMachine = def.invokeSource as MachineDef;
      const sub = layoutMachineFlat(
        childMachine,
        `${id}::`,
        id,
        name === activeState ? (childCurrentState ?? childMachine.initial) : "",
        null,
        onSendEvent,
        edgeCounter,
        direction,
      );
      childSubgraphs.set(id, sub);

      const groupWidth = Math.max(260, sub.width + 56);
      const groupHeight = Math.max(150, sub.height + 76);
      g.setNode(id, { width: groupWidth, height: groupHeight });

      rawNodes.push({
        id,
        type: "groupNode",
        position: { x: 0, y: 0 },
        width: groupWidth,
        height: groupHeight,
        data: {
          label: name,
          stateName: name,
          isCurrent: name === activeState,
          hasHistory: Boolean(childMachine._h),
        } satisfies GroupNodeData,
        ...(parentGroupId ? { parentId: parentGroupId, extent: "parent" as const } : {}),
      });
    } else {
      const width = Math.max(NODE_WIDTH, name.length * 9.5 + 54);
      g.setNode(id, { width, height: NODE_HEIGHT });

      rawNodes.push({
        id,
        type: "stateNode",
        position: { x: 0, y: 0 },
        width,
        height: NODE_HEIGHT,
        data: {
          label: name,
          stateName: name,
          isInitial: name === m.initial,
          isFinal: Boolean(def.final),
          isCurrent: name === activeState,
          invokeKind: def.invokeKind ?? InvokeKind.None,
        } satisfies StateNodeData,
        ...(parentGroupId ? { parentId: parentGroupId, extent: "parent" as const } : {}),
      });
    }
  }

  // 2. History pseudo-state (H) when withHistory() is active
  if (m._h && m.states[m._h]) {
    const histId = `${prefix}__history__`;
    g.setNode(histId, { width: 32, height: 32 });
    rawNodes.push({
      id: histId,
      type: "historyNode",
      position: { x: 0, y: 0 },
      width: 32,
      height: 32,
      data: { rememberedState: m._h } satisfies HistoryNodeData,
      ...(parentGroupId ? { parentId: parentGroupId, extent: "parent" as const } : {}),
    });

    const eid = `e-${++edgeCounter.value}`;
    g.setEdge(histId, nodeId(m._h), {}, eid);
    rawEdges.push({
      id: eid,
      source: histId,
      target: nodeId(m._h),
      type: "transitionEdge",
      data: {
        label: "H",
        kind: "history",
        modifiers: [],
        isEnabled: false,
        isHighlighted: true,
        isSelfLoop: false,
      } satisfies TransitionEdgeData,
    });
  }

  // 3. Transitions, immediates, watchers
  for (const from of stateNames) {
    const def = m.states[from]!;
    const srcId = nodeId(from);
    const isCurrentSource = from === activeState;

    for (const ev of Object.keys(def.transitions)) {
      for (const tr of def.transitions[ev] ?? []) {
        if (!m.states[tr.to]) continue;
        const dstId = nodeId(tr.to);
        const eid = `e-${++edgeCounter.value}`;
        if (srcId !== dstId) {
          g.setEdge(srcId, dstId, { minlen: 1 }, eid);
        }
        rawEdges.push({
          id: eid,
          source: srcId,
          target: dstId,
          type: "transitionEdge",
          data: {
            label: ev,
            kind: "transition",
            modifiers: getModifierNames(tr.m),
            isEnabled: isCurrentSource,
            isHighlighted: isCurrentSource,
            isSelfLoop: srcId === dstId,
            onSendEvent,
          } satisfies TransitionEdgeData,
        });
      }
    }

    for (const im of def.immediates) {
      if (!m.states[im.to]) continue;
      const dstId = nodeId(im.to);
      const eid = `e-${++edgeCounter.value}`;
      if (srcId !== dstId) {
        g.setEdge(srcId, dstId, { minlen: 1 }, eid);
      }
      rawEdges.push({
        id: eid,
        source: srcId,
        target: dstId,
        type: "transitionEdge",
        data: {
          label: "immediate",
          kind: "immediate",
          modifiers: getModifierNames(im.m),
          isEnabled: false,
          isHighlighted: isCurrentSource,
          isSelfLoop: srcId === dstId,
        } satisfies TransitionEdgeData,
      });
    }

    for (const w of def.watchers) {
      if (!m.states[w.to]) continue;
      const dstId = nodeId(w.to);
      const eid = `e-${++edgeCounter.value}`;
      if (srcId !== dstId) {
        g.setEdge(srcId, dstId, { minlen: 1 }, eid);
      }
      rawEdges.push({
        id: eid,
        source: srcId,
        target: dstId,
        type: "transitionEdge",
        data: {
          label: "watch",
          kind: "watch",
          modifiers: getModifierNames(w.m),
          isEnabled: false,
          isHighlighted: isCurrentSource,
          isSelfLoop: srcId === dstId,
        } satisfies TransitionEdgeData,
      });
    }
  }

  dagre.layout(g);

  // 4. Compute positioned nodes & bounding box
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const placedById = new Map<string, Node>();

  const positionedNodes = rawNodes.map((node) => {
    const dn = g.node(node.id);
    if (!dn) return node;
    const w = dn.width ?? NODE_WIDTH;
    const h = dn.height ?? NODE_HEIGHT;
    const x = dn.x - w / 2;
    const y = dn.y - h / 2;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);

    const placed: Node = {
      ...node,
      width: w,
      height: h,
      position: { x, y },
      style: node.type === "groupNode" ? { width: w, height: h } : undefined,
    };
    placedById.set(node.id, placed);
    return placed;
  });

  // Normalize coordinates if inside a parent group so children start at (28, 52)
  if (parentGroupId && Number.isFinite(minX)) {
    for (const n of positionedNodes) {
      n.position = {
        x: n.position.x - minX + 28,
        y: n.position.y - minY + 52,
      };
    }
  }

  // 5. Add compact initial pseudostate node next to m.initial
  if (m.states[m.initial]) {
    const target = placedById.get(nodeId(m.initial));
    if (target) {
      positionedNodes.push({
        id: `${prefix}__init__`,
        type: "initialNode",
        width: 24,
        height: 24,
        position: {
          x: target.position.x - 24,
          y: target.position.y - 8,
        },
        data: {},
        ...(parentGroupId ? { parentId: parentGroupId } : {}),
      });
    }
  }

  // 6. Compute forward & backward edge slots
  const forwardTotals = new Map<string, number>();
  const forwardCounts = new Map<string, number>();
  const backwardCounts = new Map<string, number>();

  for (const edge of rawEdges) {
    const d = edge.data as TransitionEdgeData;
    if (d.kind === "initial" || d.kind === "history" || d.isSelfLoop) continue;
    const srcDagre = g.node(edge.source);
    const dstDagre = g.node(edge.target);
    const isBackward =
      direction === "LR"
        ? ((dstDagre?.x ?? 0) - (srcDagre?.x ?? 0)) < -10
        : ((dstDagre?.y ?? 0) - (srcDagre?.y ?? 0)) < -10;
    if (!isBackward) {
      const key = `${edge.source}->${edge.target}`;
      forwardTotals.set(key, (forwardTotals.get(key) ?? 0) + 1);
    }
  }

  const edgesWithSlots = rawEdges.map((edge) => {
    const d = edge.data as TransitionEdgeData;
    if (d.kind === "initial" || d.kind === "history") return edge;
    if (d.isSelfLoop) {
      return {
        ...edge,
        sourceHandle: "top-src",
        targetHandle: "top-tgt",
        data: { ...d, direction } satisfies TransitionEdgeData,
      };
    }

    const srcDagre = g.node(edge.source);
    const dstDagre = g.node(edge.target);
    const dx = (dstDagre?.x ?? 0) - (srcDagre?.x ?? 0);
    const dy = (dstDagre?.y ?? 0) - (srcDagre?.y ?? 0);

    const primaryDelta = direction === "LR" ? dx : dy;
    const secondaryDelta = direction === "LR" ? dy : dx;
    const isBackward = primaryDelta < -10;
    const isSameRank = Math.abs(primaryDelta) <= 10;

    let sourceHandle = direction === "LR" ? "right-src" : "bottom-src";
    let targetHandle = direction === "LR" ? "left-tgt" : "top-tgt";
    let slotIndex = 0;
    let pairTotal = 1;

    if (isBackward) {
      const key = `${edge.source}->${edge.target}`;
      slotIndex = backwardCounts.get(key) ?? 0;
      backwardCounts.set(key, slotIndex + 1);
      const useAlt = slotIndex % 2 === 1;
      if (direction === "LR") {
        sourceHandle = useAlt ? "bottom-src" : "top-src";
        targetHandle = useAlt ? "bottom-tgt" : "top-tgt";
      } else {
        sourceHandle = useAlt ? "left-src" : "right-src";
        targetHandle = useAlt ? "left-tgt" : "right-tgt";
      }
    } else if (isSameRank) {
      const key = `${edge.source}->${edge.target}`;
      slotIndex = forwardCounts.get(key) ?? 0;
      forwardCounts.set(key, slotIndex + 1);
      pairTotal = forwardTotals.get(key) ?? 1;
      if (direction === "LR") {
        sourceHandle = secondaryDelta >= 0 ? "bottom-src" : "top-src";
        targetHandle = secondaryDelta >= 0 ? "top-tgt" : "bottom-tgt";
      } else {
        sourceHandle = secondaryDelta >= 0 ? "right-src" : "left-src";
        targetHandle = secondaryDelta >= 0 ? "left-tgt" : "right-tgt";
      }
    } else {
      const key = `${edge.source}->${edge.target}`;
      slotIndex = forwardCounts.get(key) ?? 0;
      forwardCounts.set(key, slotIndex + 1);
      pairTotal = forwardTotals.get(key) ?? 1;
    }

    return {
      ...edge,
      sourceHandle,
      targetHandle,
      data: { ...d, isBackward, direction, slotIndex, pairTotal } satisfies TransitionEdgeData,
    };
  });

  // 7. Merge child subgraphs right after their parent group nodes
  const allNodes: Node[] = [];
  const allEdges: Edge[] = [...edgesWithSlots];
  for (const n of positionedNodes) {
    allNodes.push(n);
    const sub = childSubgraphs.get(n.id);
    if (sub) {
      allNodes.push(...sub.nodes);
      allEdges.push(...sub.edges);
    }
  }

  return {
    nodes: allNodes,
    edges: allEdges,
    width: Number.isFinite(maxX - minX) ? maxX - minX : 240,
    height: Number.isFinite(maxY - minY) ? maxY - minY : 120,
  };
}

export function buildReactFlowGraph(
  machine: MachineDef,
  currentState: string,
  childCurrentState?: string | null,
  onSendEvent?: (event: string) => void,
  direction: DiagramDirection = "LR",
): { nodes: Node[]; edges: Edge[] } {
  const layout = layoutMachineFlat(
    machine,
    "",
    undefined,
    currentState,
    childCurrentState,
    onSendEvent,
    { value: 0 },
    direction,
  );
  return { nodes: layout.nodes, edges: layout.edges };
}
