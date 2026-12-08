import { InvokeKind, ModifierKind, type MachineDef } from "@signal-fsm/core";

export interface GraphNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isInitial: boolean;
  isFinal: boolean;
  invokeKind: InvokeKind;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: "transition" | "immediate" | "watch";
  modifiers: string[];
  isSelfLoop: boolean;
  path: string;
  labelX: number;
  labelY: number;
  /** Parallel edge offset index when multiple edges connect the same pair. */
  slotIndex: number;
}

export interface GraphLayout {
  nodes: GraphNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
}

const NODE_MIN_WIDTH = 132;
const NODE_HEIGHT = 48;
const COL_GAP = 160;
const ROW_GAP = 104;
const PADDING_X = 76;
const PADDING_Y = 72;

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

export function computeMachineLayout(machine: MachineDef): GraphLayout {
  const stateNames = Object.keys(machine.states);
  if (stateNames.length === 0) {
    return { nodes: [], edges: [], width: 400, height: 240 };
  }

  // BFS layering from initial state
  const layerOf = new Map<string, number>();
  const queue: string[] = [machine.initial];
  layerOf.set(machine.initial, 0);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    const curLayer = layerOf.get(cur) ?? 0;
    const def = machine.states[cur];
    if (!def) continue;

    const targets: string[] = [];
    for (const ev of Object.keys(def.transitions)) {
      for (const tr of def.transitions[ev] ?? []) {
        targets.push(tr.to);
      }
    }
    for (const im of def.immediates) targets.push(im.to);
    for (const w of def.watchers) targets.push(w.to);

    for (const target of targets) {
      if (!layerOf.has(target) && machine.states[target]) {
        layerOf.set(target, curLayer + 1);
        queue.push(target);
      }
    }
  }

  // Assign unreachable states to the end
  let maxLayer = 0;
  for (const l of layerOf.values()) {
    if (l > maxLayer) maxLayer = l;
  }
  for (const name of stateNames) {
    if (!layerOf.has(name)) {
      maxLayer += 1;
      layerOf.set(name, maxLayer);
    }
  }

  // Group by layer
  const columns = new Map<number, string[]>();
  for (const name of stateNames) {
    const layer = layerOf.get(name) ?? 0;
    const list = columns.get(layer) ?? [];
    list.push(name);
    columns.set(layer, list);
  }

  const colCount = Math.max(...columns.keys()) + 1;
  const maxRows = Math.max(...Array.from(columns.values()).map((c) => c.length));

  const nodeMap = new Map<string, GraphNode>();
  const nodes: GraphNode[] = [];

  for (let col = 0; col < colCount; col++) {
    const colStates = columns.get(col) ?? [];
    const totalColHeight =
      colStates.length * NODE_HEIGHT + Math.max(0, colStates.length - 1) * (ROW_GAP - NODE_HEIGHT);
    const maxColHeight =
      maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * (ROW_GAP - NODE_HEIGHT);
    const startY = PADDING_Y + (maxColHeight - totalColHeight) / 2;

    colStates.forEach((name, rowIdx) => {
      const def = machine.states[name]!;
      const width = Math.max(NODE_MIN_WIDTH, name.length * 10 + 48);
      const x = PADDING_X + col * (NODE_MIN_WIDTH + COL_GAP);
      const y = startY + rowIdx * ROW_GAP;
      const node: GraphNode = {
        id: name,
        x,
        y,
        width,
        height: NODE_HEIGHT,
        isInitial: name === machine.initial,
        isFinal: Boolean(def.final),
        invokeKind: def.invokeKind ?? InvokeKind.None,
      };
      nodeMap.set(name, node);
      nodes.push(node);
    });
  }

  // Collect raw edges and group by pair for parallel offset
  interface RawEdge {
    from: string;
    to: string;
    label: string;
    kind: "transition" | "immediate" | "watch";
    modifiers: string[];
  }

  const rawEdges: RawEdge[] = [];
  for (const from of stateNames) {
    const def = machine.states[from]!;
    for (const ev of Object.keys(def.transitions)) {
      for (const tr of def.transitions[ev] ?? []) {
        rawEdges.push({
          from,
          to: tr.to,
          label: ev,
          kind: "transition",
          modifiers: getModifierNames(tr.m),
        });
      }
    }
    for (const im of def.immediates) {
      rawEdges.push({
        from,
        to: im.to,
        label: "immediate",
        kind: "immediate",
        modifiers: getModifierNames(im.m),
      });
    }
    for (const w of def.watchers) {
      rawEdges.push({
        from,
        to: w.to,
        label: "watch",
        kind: "watch",
        modifiers: getModifierNames(w.m),
      });
    }
  }

  const pairCounts = new Map<string, number>();
  const pairTotals = new Map<string, number>();
  for (const e of rawEdges) {
    const key = e.from <= e.to ? `${e.from}->${e.to}` : `${e.to}->${e.from}`;
    pairTotals.set(key, (pairTotals.get(key) ?? 0) + 1);
  }

  const edges: GraphEdge[] = rawEdges.map((e, idx) => {
    const src = nodeMap.get(e.from)!;
    const dst = nodeMap.get(e.to)!;
    const key = e.from <= e.to ? `${e.from}->${e.to}` : `${e.to}->${e.from}`;
    const slotIndex = pairCounts.get(key) ?? 0;
    pairCounts.set(key, slotIndex + 1);
    const total = pairTotals.get(key) ?? 1;

    if (!src || !dst) {
      return {
        id: `e-${idx}`,
        ...e,
        isSelfLoop: false,
        path: "",
        labelX: 0,
        labelY: 0,
        slotIndex,
      };
    }

    if (e.from === e.to) {
      const loopOffset = 34 + slotIndex * 28;
      const sx = src.x + src.width * 0.35;
      const sy = src.y;
      const ex = src.x + src.width * 0.72;
      const ey = src.y;
      const cx1 = sx - 10;
      const cy1 = sy - loopOffset - 18;
      const cx2 = ex + 14;
      const cy2 = ey - loopOffset - 18;
      return {
        id: `e-${idx}`,
        ...e,
        isSelfLoop: true,
        path: `M ${sx} ${sy} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${ex} ${ey}`,
        labelX: (sx + ex) / 2,
        labelY: sy - loopOffset - 10,
        slotIndex,
      };
    }

    const srcCx = src.x + src.width / 2;
    const srcCy = src.y + src.height / 2;
    const dstCx = dst.x + dst.width / 2;
    const dstCy = dst.y + dst.height / 2;

    const dx = dstCx - srcCx;
    const dy = dstCy - srcCy;
    const forward = dx >= 0;

    const startX = forward ? src.x + src.width : src.x;
    const endX = forward ? dst.x : dst.x + dst.width;
    const startY = srcCy;
    const endY = dstCy;

    // Spread parallel or bidirectional edges vertically
    const centeredSlot = slotIndex - (total - 1) / 2;
    const curveOffset = centeredSlot * 42 + (forward ? 0 : 22);

    const midX = (startX + endX) / 2;
    const midY = (startY + endY) / 2 + curveOffset;

    const cpOffset = Math.max(40, Math.abs(endX - startX) * 0.42);
    const cp1x = forward ? startX + cpOffset : startX - cpOffset;
    const cp2x = forward ? endX - cpOffset : endX + cpOffset;
    const cp1y = startY + curveOffset * 0.75;
    const cp2y = endY + curveOffset * 0.75;

    return {
      id: `e-${idx}`,
      ...e,
      isSelfLoop: false,
      path: `M ${startX} ${startY} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${endX} ${endY}`,
      labelX: midX,
      labelY: midY + (Math.abs(dy) < 5 && curveOffset === 0 ? 0 : 0),
      slotIndex,
    };
  });

  const maxX = Math.max(...nodes.map((n) => n.x + n.width)) + PADDING_X;
  const maxY = Math.max(...nodes.map((n) => n.y + n.height)) + PADDING_Y;

  return {
    nodes,
    edges,
    width: Math.max(480, maxX),
    height: Math.max(280, maxY),
  };
}
