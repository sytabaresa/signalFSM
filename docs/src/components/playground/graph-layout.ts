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

export interface TransitionEdgeData extends Record<string, unknown> {
  label: string;
  kind: "transition" | "immediate" | "watch" | "initial" | "history";
  modifiers: string[];
  isEnabled: boolean;
  isHighlighted: boolean;
  isSelfLoop: boolean;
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

export function buildReactFlowGraph(
  machine: MachineDef,
  currentState: string,
  childCurrentState?: string | null,
  onSendEvent?: (event: string) => void,
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true });
  g.setGraph({
    rankdir: "LR",
    nodesep: 56,
    ranksep: 105,
    marginx: 32,
    marginy: 32,
  });
  g.setDefaultEdgeLabel(() => ({}));

  const rawNodes: Node[] = [];
  const rawEdges: Edge[] = [];
  let edgeSeq = 0;

  function addMachineSubgraph(
    m: MachineDef,
    prefix: string,
    parentGroupId: string | undefined,
    activeState: string,
  ) {
    const stateNames = Object.keys(m.states);
    if (stateNames.length === 0) return;

    const nodeId = (name: string) => `${prefix}${name}`;

    // Initial pseudo-state dot
    const initId = `${prefix}__init__`;
    g.setNode(initId, { width: 18, height: 18 });
    if (parentGroupId) g.setParent(initId, parentGroupId);
    rawNodes.push({
      id: initId,
      type: "initialNode",
      position: { x: 0, y: 0 },
      data: {},
      ...(parentGroupId ? { parentId: parentGroupId, extent: "parent" as const } : {}),
    });

    if (m.states[m.initial]) {
      const eid = `e-${++edgeSeq}`;
      g.setEdge(initId, nodeId(m.initial), {}, eid);
      rawEdges.push({
        id: eid,
        source: initId,
        target: nodeId(m.initial),
        type: "transitionEdge",
        data: {
          label: "",
          kind: "initial",
          modifiers: [],
          isEnabled: false,
          isHighlighted: true,
          isSelfLoop: false,
        } satisfies TransitionEdgeData,
      });
    }

    // History pseudo-state (H) when withHistory() is active
    if (m._h) {
      const histId = `${prefix}__history__`;
      g.setNode(histId, { width: 32, height: 32 });
      if (parentGroupId) g.setParent(histId, parentGroupId);
      rawNodes.push({
        id: histId,
        type: "historyNode",
        position: { x: 0, y: 0 },
        data: { rememberedState: m._h } satisfies HistoryNodeData,
        ...(parentGroupId ? { parentId: parentGroupId, extent: "parent" as const } : {}),
      });

      if (m.states[m._h]) {
        const eid = `e-${++edgeSeq}`;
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
    }

    // State nodes (including nested compound groups for invokeMachine)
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
        g.setNode(id, { clusterLabelPos: "top", paddingTop: 38, paddingBottom: 20, paddingLeft: 20, paddingRight: 20 });
        if (parentGroupId) g.setParent(id, parentGroupId);

        rawNodes.push({
          id,
          type: "groupNode",
          position: { x: 0, y: 0 },
          data: {
            label: name,
            stateName: name,
            isCurrent: name === activeState,
            hasHistory: Boolean(childMachine._h),
          } satisfies GroupNodeData,
          ...(parentGroupId ? { parentId: parentGroupId, extent: "parent" as const } : {}),
        });

        addMachineSubgraph(
          childMachine,
          `${id}::`,
          id,
          name === activeState ? (childCurrentState ?? childMachine.initial) : "",
        );
      } else {
        const width = Math.max(NODE_WIDTH, name.length * 9.5 + 54);
        g.setNode(id, { width, height: NODE_HEIGHT });
        if (parentGroupId) g.setParent(id, parentGroupId);

        rawNodes.push({
          id,
          type: "stateNode",
          position: { x: 0, y: 0 },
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

    // Transitions, immediates, watchers
    for (const from of stateNames) {
      const def = m.states[from]!;
      const srcId = nodeId(from);
      const isCurrentSource = from === activeState;

      for (const ev of Object.keys(def.transitions)) {
        for (const tr of def.transitions[ev] ?? []) {
          if (!m.states[tr.to]) continue;
          const dstId = nodeId(tr.to);
          const eid = `e-${++edgeSeq}`;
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
        const eid = `e-${++edgeSeq}`;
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
        const eid = `e-${++edgeSeq}`;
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
  }

  addMachineSubgraph(machine, "", undefined, currentState);
  dagre.layout(g);

  // Convert Dagre center coords to React Flow top-left coords (relative to parentId if nested)
  const positionedNodes = rawNodes.map((node) => {
    const dagreNode = g.node(node.id);
    if (!dagreNode) return node;

    const w = dagreNode.width ?? NODE_WIDTH;
    const h = dagreNode.height ?? NODE_HEIGHT;
    let absX = dagreNode.x - w / 2;
    let absY = dagreNode.y - h / 2;

    if (node.parentId) {
      const parentDagre = g.node(node.parentId);
      if (parentDagre) {
        const pw = parentDagre.width ?? 0;
        const ph = parentDagre.height ?? 0;
        absX -= parentDagre.x - pw / 2;
        absY -= parentDagre.y - ph / 2;
      }
    }

    return {
      ...node,
      position: { x: absX, y: absY },
      style:
        node.type === "groupNode"
          ? { width: w, height: h }
          : undefined,
    };
  });

  return { nodes: positionedNodes, edges: rawEdges };
}
