import ELK, { type ElkExtendedEdge, type ElkNode } from "elkjs/lib/elk.bundled.js";
import { InvokeKind, ModifierKind, type MachineDef } from "@signal-fsm/core";
import type { Edge, Node } from "@xyflow/react";

export type DiagramDirection = "LR" | "TB";

export interface Point2D {
  x: number;
  y: number;
}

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
  kind: "transition" | "immediate" | "watch" | "history";
  modifiers: string[];
  isEnabled: boolean;
  isHighlighted: boolean;
  isSelfLoop: boolean;
  points?: Point2D[];
  labelX?: number;
  labelY?: number;
  customCenter?: Point2D;
  pairIndex?: number;
  pairTotal?: number;
  onSendEvent?: (event: string) => void;
}

const NODE_MIN_WIDTH = 144;
const NODE_HEIGHT = 48;

let elkInstance: InstanceType<typeof ELK> | null = null;
function getElk(): InstanceType<typeof ELK> {
  if (!elkInstance) {
    elkInstance = new ELK();
  }
  return elkInstance;
}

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

interface NodeMeta {
  type: "stateNode" | "groupNode" | "historyNode";
  parentGroupId?: string;
  data: Record<string, unknown>;
}

interface EdgeMeta {
  data: {
    label: string;
    kind: "transition" | "immediate" | "watch" | "history";
    modifiers: string[];
    isEnabled: boolean;
    isHighlighted: boolean;
    isSelfLoop: boolean;
    onSendEvent?: (event: string) => void;
  };
}

export async function buildElkReactFlowGraph(
  machine: MachineDef,
  currentState: string,
  childCurrentState?: string | null,
  onSendEvent?: (event: string) => void,
  direction: DiagramDirection = "LR",
  proximity = 1,
): Promise<{ nodes: Node[]; edges: Edge[] }> {
  const scale = Math.max(0.35, Math.min(2.5, proximity));
  const px = (base: number, min = 8) => String(Math.max(min, Math.round(base * scale)));
  const nodeMetas = new Map<string, NodeMeta>();
  const edgeMetas = new Map<string, EdgeMeta>();
  const initialTargets: Array<{ targetId: string; parentGroupId?: string }> = [];
  let edgeSeq = 0;

  function buildElkSubgraph(
    m: MachineDef,
    prefix: string,
    parentGroupId: string | undefined,
    activeState: string,
  ): { children: ElkNode[]; edges: ElkExtendedEdge[] } {
    const stateNames = Object.keys(m.states);
    const children: ElkNode[] = [];
    const edges: ElkExtendedEdge[] = [];
    const nodeId = (name: string) => `${prefix}${name}`;

    if (m.states[m.initial]) {
      initialTargets.push({ targetId: nodeId(m.initial), parentGroupId });
    }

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
        const sub = buildElkSubgraph(
          childMachine,
          `${id}::`,
          id,
          name === activeState ? (childCurrentState ?? childMachine.initial) : "",
        );
        nodeMetas.set(id, {
          type: "groupNode",
          parentGroupId,
          data: {
            label: name,
            stateName: name,
            isCurrent: name === activeState,
            hasHistory: Boolean(childMachine._h),
          } satisfies GroupNodeData,
        });
        children.push({
          id,
          layoutOptions: {
            "elk.padding": `[top=${px(48, 36)},left=${px(28, 20)},bottom=${px(20, 14)},right=${px(24, 16)}]`,
          },
          children: sub.children,
          edges: sub.edges,
        });
      } else {
        const width = Math.max(NODE_MIN_WIDTH, name.length * 9.5 + 56);
        nodeMetas.set(id, {
          type: "stateNode",
          parentGroupId,
          data: {
            label: name,
            stateName: name,
            isInitial: name === m.initial,
            isFinal: Boolean(def.final),
            isCurrent: name === activeState,
            invokeKind: def.invokeKind ?? InvokeKind.None,
          } satisfies StateNodeData,
        });
        children.push({
          id,
          width,
          height: NODE_HEIGHT,
        });
      }
    }

    if (m._h && m.states[m._h]) {
      const histId = `${prefix}__history__`;
      nodeMetas.set(histId, {
        type: "historyNode",
        parentGroupId,
        data: { rememberedState: m._h } satisfies HistoryNodeData,
      });
      children.push({ id: histId, width: 32, height: 32 });

      const eid = `e-${++edgeSeq}`;
      edgeMetas.set(eid, {
        data: {
          label: "H",
          kind: "history",
          modifiers: [],
          isEnabled: false,
          isHighlighted: true,
          isSelfLoop: false,
        },
      });
      edges.push({
        id: eid,
        sources: [histId],
        targets: [nodeId(m._h)],
      });
    }

    for (const from of stateNames) {
      const def = m.states[from]!;
      const srcId = nodeId(from);
      const isCurrentSource = from === activeState;

      const pushEdge = (
        to: string,
        label: string,
        kind: "transition" | "immediate" | "watch",
        mods: readonly { readonly k: ModifierKind }[],
      ) => {
        if (!m.states[to]) return;
        const dstId = nodeId(to);
        const eid = `e-${++edgeSeq}`;
        const modifiers = getModifierNames(mods);
        const isSelfLoop = srcId === dstId;

        edgeMetas.set(eid, {
          data: {
            label,
            kind,
            modifiers,
            isEnabled: isCurrentSource && kind === "transition",
            isHighlighted: isCurrentSource,
            isSelfLoop,
            onSendEvent,
          },
        });

        const labelW = Math.max(58, label.length * 8 + 26, modifiers.join(" · ").length * 6.5 + 20);
        const labelH = modifiers.length > 0 ? 40 : 24;

        edges.push({
          id: eid,
          sources: [srcId],
          targets: [dstId],
          labels: [
            {
              text: label,
              width: labelW,
              height: labelH,
            },
          ],
        });
      };

      for (const ev of Object.keys(def.transitions)) {
        for (const tr of def.transitions[ev] ?? []) {
          pushEdge(tr.to, ev, "transition", tr.m);
        }
      }
      for (const im of def.immediates) {
        pushEdge(im.to, "immediate", "immediate", im.m);
      }
      for (const w of def.watchers) {
        pushEdge(w.to, "watch", "watch", w.m);
      }
    }

    return { children, edges };
  }

  const rootGraph = buildElkSubgraph(machine, "", undefined, currentState);
  const elkRoot: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": direction === "TB" ? "DOWN" : "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.layered.spacing.nodeNodeBetweenLayers": px(direction === "LR" ? 88 : 76, 36),
      "elk.spacing.nodeNode": px(52, 22),
      "elk.spacing.edgeNode": px(34, 14),
      "elk.spacing.edgeEdge": px(24, 10),
      "elk.spacing.edgeLabel": px(14, 6),
      "elk.layered.crossingMinimization.strategy": "LAYER_SWEEP",
      "elk.edgeLabels.placement": "CENTER",
      "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
    },
    children: rootGraph.children,
    edges: rootGraph.edges,
  };

  const laidOut = await getElk().layout(elkRoot);

  const rfNodes: Node[] = [];
  const rfEdges: Edge[] = [];
  const placedLocalById = new Map<string, Node>();

  function collectResults(elkNode: ElkNode, absOffsetX: number, absOffsetY: number) {
    for (const child of elkNode.children ?? []) {
      const meta = nodeMetas.get(child.id);
      const x = child.x ?? 0;
      const y = child.y ?? 0;
      const w = child.width ?? NODE_MIN_WIDTH;
      const h = child.height ?? NODE_HEIGHT;

      if (meta) {
        const rfNode: Node = {
          id: child.id,
          type: meta.type,
          position: { x, y },
          width: w,
          height: h,
          zIndex: meta.type === "groupNode" ? -1 : 2,
          data: meta.data,
          ...(meta.parentGroupId
            ? { parentId: meta.parentGroupId, extent: "parent" as const }
            : {}),
          ...(meta.type === "groupNode" ? { style: { width: w, height: h } } : {}),
        };
        rfNodes.push(rfNode);
        placedLocalById.set(child.id, rfNode);
      }

      if (child.children && child.children.length > 0) {
        collectResults(child, absOffsetX + x, absOffsetY + y);
      }
    }

    for (const edge of elkNode.edges ?? []) {
      const meta = edgeMetas.get(edge.id);
      if (!meta) continue;

      const section = edge.sections?.[0];
      const points: Point2D[] | undefined = section
        ? [
          { x: section.startPoint.x + absOffsetX, y: section.startPoint.y + absOffsetY },
          ...(section.bendPoints ?? []).map((p) => ({
            x: p.x + absOffsetX,
            y: p.y + absOffsetY,
          })),
          { x: section.endPoint.x + absOffsetX, y: section.endPoint.y + absOffsetY },
        ]
        : undefined;

      const pickHandle = (
        pt: Point2D | undefined,
        nodeIdStr: string,
        kind: "src" | "tgt",
      ): string => {
        const n = placedLocalById.get(nodeIdStr);
        if (!pt || !n) {
          if (direction === "TB") return kind === "src" ? "bottom-src" : "top-tgt";
          return kind === "src" ? "right-src" : "left-tgt";
        }
        const nx = n.position.x + absOffsetX - (metaParentOffset(n.parentId)?.x ?? 0);
        const ny = n.position.y + absOffsetY - (metaParentOffset(n.parentId)?.y ?? 0);
        const w = n.width ?? NODE_MIN_WIDTH;
        const h = n.height ?? NODE_HEIGHT;
        const dLeft = Math.abs(pt.x - nx);
        const dRight = Math.abs(pt.x - (nx + w));
        const dTop = Math.abs(pt.y - ny);
        const dBottom = Math.abs(pt.y - (ny + h));
        const min = Math.min(dLeft, dRight, dTop, dBottom);
        if (min === dRight) return `right-${kind}`;
        if (min === dLeft) return `left-${kind}`;
        if (min === dTop) return `top-${kind}`;
        return `bottom-${kind}`;
      };

      const metaParentOffset = (pId?: string): Point2D | undefined => {
        if (!pId) return undefined;
        const p = placedLocalById.get(pId);
        return p ? p.position : undefined;
      };

      const sourceHandle = pickHandle(points?.[0], edge.sources[0]!, "src");
      const targetHandle = pickHandle(points?.[points.length - 1], edge.targets[0]!, "tgt");

      const lbl = edge.labels?.[0];
      const labelX =
        lbl && lbl.x !== undefined && lbl.width !== undefined
          ? lbl.x + lbl.width / 2 + absOffsetX
          : undefined;
      const labelY =
        lbl && lbl.y !== undefined && lbl.height !== undefined
          ? lbl.y + lbl.height / 2 + absOffsetY
          : undefined;

      rfEdges.push({
        id: edge.id,
        source: edge.sources[0]!,
        target: edge.targets[0]!,
        sourceHandle,
        targetHandle,
        type: "transitionEdge",
        data: {
          ...meta.data,
          points,
          labelX,
          labelY,
        } satisfies TransitionEdgeData,
      });
    }
  }

  collectResults(laidOut, 0, 0);

  // Add compact initial pseudostates next to each machine's initial state
  for (const init of initialTargets) {
    const target = placedLocalById.get(init.targetId);
    if (!target) continue;
    rfNodes.push({
      id: `${init.parentGroupId ? `${init.parentGroupId}::` : ""}__init__`,
      type: "initialNode",
      width: 24,
      height: 24,
      zIndex: 3,
      position: {
        x: target.position.x - 24,
        y: target.position.y - 8,
      },
      data: { targetId: init.targetId },
      ...(init.parentGroupId ? { parentId: init.parentGroupId } : {}),
    });
  }

  // Compute unordered pair counts so live-dragged edges stay separated
  const pairTotals = new Map<string, number>();
  const pairCounts = new Map<string, number>();
  for (const e of rfEdges) {
    const key = e.source <= e.target ? `${e.source}<->${e.target}` : `${e.target}<->${e.source}`;
    pairTotals.set(key, (pairTotals.get(key) ?? 0) + 1);
  }
  const finalEdges = rfEdges.map((e) => {
    const key = e.source <= e.target ? `${e.source}<->${e.target}` : `${e.target}<->${e.source}`;
    const pairIndex = pairCounts.get(key) ?? 0;
    pairCounts.set(key, pairIndex + 1);
    const pairTotal = pairTotals.get(key) ?? 1;
    return {
      ...e,
      data: {
        ...(e.data as TransitionEdgeData),
        pairIndex,
        pairTotal,
      } satisfies TransitionEdgeData,
    };
  });

  return { nodes: rfNodes, edges: finalEdges };
}
