"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { InvokeKind, type MachineDef, type Service } from "@signal-fsm/core";
import { effect } from "@signal-fsm/signals";
import {
  buildElkReactFlowGraph,
  type DiagramDirection,
  type GroupNodeData,
  type HistoryNodeData,
  type Point2D,
  type StateNodeData,
  type TransitionEdgeData,
} from "./graph-layout";

export interface FSMSnapshot {
  current: string;
  context: any;
  outputs: any[];
  isFinal: boolean;
  childCurrent?: string | null;
}

export type OverlayPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface FSMGraphProps {
  machine?: MachineDef | null;
  service?: Service<any> | null;
  currentState?: string;
  childCurrentState?: string | null;
  context?: any;
  outputs?: any[];
  isFinal?: boolean;
  title?: string;
  direction?: DiagramDirection;
  /** Relative spacing multiplier between nodes/edges (e.g. 0.55 = tight, 1 = default, 1.5 = spacious). */
  proximity?: number;
  onSendEvent?: (event: string, payload?: unknown) => void;
  onReset?: () => void;
  renderStateContent?: (stateName: string, snapshot: FSMSnapshot) => ReactNode;
  renderOverlay?: (
    snapshot: FSMSnapshot,
    send: (event: string, payload?: unknown) => void,
  ) => ReactNode;
  overlayPosition?: OverlayPosition;
}

const HIDDEN_HANDLE = "!h-2 !w-2 !border-0 !bg-transparent !pointer-events-none";

function buildRoundedOrthogonalPath(points: Point2D[], radius = 10): string {
  if (points.length < 2) return "";
  if (points.length === 2) {
    return `M ${points[0]!.x} ${points[0]!.y} L ${points[1]!.x} ${points[1]!.y}`;
  }

  const parts: string[] = [`M ${points[0]!.x} ${points[0]!.y}`];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const next = points[i + 1]!;

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r <= 0.5) {
      parts.push(`L ${curr.x} ${curr.y}`);
      continue;
    }

    const p1x = curr.x - (dx1 / len1) * r;
    const p1y = curr.y - (dy1 / len1) * r;
    const p2x = curr.x + (dx2 / len2) * r;
    const p2y = curr.y + (dy2 / len2) * r;

    parts.push(`L ${p1x} ${p1y} Q ${curr.x} ${curr.y} ${p2x} ${p2y}`);
  }

  const last = points[points.length - 1]!;
  parts.push(`L ${last.x} ${last.y}`);
  return parts.join(" ");
}

function FourSidedHandles() {
  return (
    <>
      <Handle id="left-tgt" type="target" position={Position.Left} className={HIDDEN_HANDLE} />
      <Handle id="left-src" type="source" position={Position.Left} className={HIDDEN_HANDLE} />
      <Handle id="right-tgt" type="target" position={Position.Right} className={HIDDEN_HANDLE} />
      <Handle id="right-src" type="source" position={Position.Right} className={HIDDEN_HANDLE} />
      <Handle id="top-tgt" type="target" position={Position.Top} className={HIDDEN_HANDLE} />
      <Handle id="top-src" type="source" position={Position.Top} className={HIDDEN_HANDLE} />
      <Handle id="bottom-tgt" type="target" position={Position.Bottom} className={HIDDEN_HANDLE} />
      <Handle id="bottom-src" type="source" position={Position.Bottom} className={HIDDEN_HANDLE} />
    </>
  );
}

interface StateNodeExtraData extends StateNodeData {
  extra?: ReactNode;
}

function StateNode({ data }: NodeProps) {
  const d = data as StateNodeExtraData;
  return (
    <div
      className={`relative flex h-12 min-w-[144px] items-center justify-center gap-2 rounded-lg border-2 px-3.5 font-mono text-xs font-semibold transition-all duration-300 ${d.isCurrent
          ? "border-blue-400 bg-[#1e293b] text-white shadow-[0_0_20px_rgba(59,130,246,0.45)]"
          : "border-slate-600/80 bg-[#232834] text-slate-300"
        }`}
    >
      <FourSidedHandles />
      {d.extra}
      {d.isFinal && (
        <span
          title="Final state"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border border-slate-400"
        >
          <span className="h-2 w-2 rounded-xs bg-slate-300" />
        </span>
      )}
      <span className="truncate">{d.label}</span>
      {d.invokeKind === InvokeKind.Function && (
        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9px] font-medium text-amber-300">
          async
        </span>
      )}
    </div>
  );
}

function GroupNode({ data }: NodeProps) {
  const d = data as GroupNodeData;
  return (
    <div
      className={`pointer-events-none h-full w-full rounded-xl border-2 transition-all duration-300 ${d.isCurrent
          ? "border-blue-400/90 bg-[#182032]/75 shadow-[0_0_22px_rgba(59,130,246,0.3)]"
          : "border-slate-600/70 bg-[#181c26]/70"
        }`}
    >
      <FourSidedHandles />
      <div className="pointer-events-auto flex cursor-grab items-center justify-between rounded-t-[10px] border-b border-slate-700/60 bg-[#1e2330]/90 px-3 py-1.5 active:cursor-grabbing">
        <span className="font-mono text-[11px] font-semibold text-slate-200">{d.label}</span>
        <div className="flex items-center gap-1.5">
          {d.hasHistory && (
            <span className="rounded bg-purple-500/20 px-1.5 py-0.5 font-mono text-[9px] text-purple-300">
              H
            </span>
          )}
          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
            child
          </span>
        </div>
      </div>
    </div>
  );
}

function InitialNode() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" className="pointer-events-none overflow-visible">
      <circle cx="5" cy="5" r="3.5" fill="#e2e8f0" />
      <path
        d="M 5 8.5 Q 5 16 17 16"
        fill="none"
        stroke="#e2e8f0"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path d="M 15 12.5 L 22 16 L 15 19.5 Z" fill="#e2e8f0" />
    </svg>
  );
}

function HistoryNode({ data }: NodeProps) {
  const d = data as HistoryNodeData;
  return (
    <div
      title={`Shallow history (resumes "${d.rememberedState}")`}
      className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-purple-400 bg-[#1f1a2e] font-mono text-xs font-bold text-purple-200 shadow"
    >
      <FourSidedHandles />
      H
    </div>
  );
}

function TransitionEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: EdgeProps) {
  const d = (data ?? {}) as TransitionEdgeData;
  const { getZoom, setEdges, getInternalNode } = useReactFlow();
  const dragRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);

  let edgePath = "";
  let labelX = 0;
  let labelY = 0;

  if (d.customCenter) {
    const cx = d.customCenter.x;
    const cy = d.customCenter.y;
    const isHoriz =
      sourcePosition === Position.Left ||
      sourcePosition === Position.Right ||
      targetPosition === Position.Left ||
      targetPosition === Position.Right;
    const [path] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 10,
      centerX: isHoriz ? cx : undefined,
      centerY: isHoriz ? undefined : cy,
    });
    edgePath = path;
    labelX = cx;
    labelY = cy;
  } else if (d.points && d.points.length >= 2) {
    edgePath = buildRoundedOrthogonalPath(d.points, 10);
    if (d.labelX !== undefined && d.labelY !== undefined) {
      labelX = d.labelX;
      labelY = d.labelY;
    } else {
      const mid = d.points[Math.floor(d.points.length / 2)]!;
      labelX = mid.x;
      labelY = mid.y;
    }
  } else {
    const total = d.pairTotal ?? 1;
    const idx = d.pairIndex ?? 0;
    const slotOffset = total > 1 ? idx - (total - 1) / 2 : 0;
    const isHoriz =
      sourcePosition === Position.Left ||
      sourcePosition === Position.Right ||
      targetPosition === Position.Left ||
      targetPosition === Position.Right;

    const sy = isHoriz ? sourceY + slotOffset * 10 : sourceY;
    const ty = isHoriz ? targetY + slotOffset * 10 : targetY;
    const sx = isHoriz ? sourceX : sourceX + slotOffset * 14;
    const tx = isHoriz ? targetX : targetX + slotOffset * 14;

    const [path, lx, ly] = getSmoothStepPath({
      sourceX: sx,
      sourceY: sy,
      sourcePosition,
      targetX: tx,
      targetY: ty,
      targetPosition,
      borderRadius: 10,
      offset: 24 + Math.abs(slotOffset) * 18,
    });
    edgePath = path;
    labelX = isHoriz ? lx : lx + slotOffset * 48;
    labelY = isHoriz ? ly + slotOffset * 32 : ly;
  }

  const handlePillPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: labelX,
      origY: labelY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePillPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    if (dist > 4) {
      drag.moved = true;
    }
    if (!drag.moved) return;

    const zoom = getZoom() || 1;
    const nextX = drag.origX + (e.clientX - drag.startX) / zoom;
    const nextY = drag.origY + (e.clientY - drag.startY) / zoom;

    const pickHandleToward = (nodeId: string, px: number, py: number, kind: "src" | "tgt") => {
      const internal = getInternalNode(nodeId);
      if (!internal) return undefined;
      const pos = internal.internals.positionAbsolute;
      const w = internal.measured?.width ?? internal.width ?? 144;
      const h = internal.measured?.height ?? internal.height ?? 48;
      const dx = px - (pos.x + w / 2);
      const dy = py - (pos.y + h / 2);
      if (Math.abs(dx) * (h / w) >= Math.abs(dy)) {
        return dx >= 0 ? `right-${kind}` : `left-${kind}`;
      }
      return dy >= 0 ? `bottom-${kind}` : `top-${kind}`;
    };

    setEdges((prev) =>
      prev.map((edge) => {
        if (edge.id !== id) return edge;
        const nextSourceHandle = pickHandleToward(edge.source, nextX, nextY, "src") ?? edge.sourceHandle;
        const nextTargetHandle = pickHandleToward(edge.target, nextX, nextY, "tgt") ?? edge.targetHandle;
        return {
          ...edge,
          sourceHandle: nextSourceHandle,
          targetHandle: nextTargetHandle,
          data: {
            ...(edge.data as TransitionEdgeData),
            points: undefined,
            customCenter: { x: nextX, y: nextY },
          },
        };
      }),
    );
  };

  const handlePillPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const wasMoved = drag.moved;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!wasMoved && d.isEnabled && d.kind === "transition") {
      d.onSendEvent?.(d.label);
    }
  };

  const stroke =
    d.kind === "history"
      ? "#c084fc"
      : d.isHighlighted
        ? "#60a5fa"
        : "#475569";

  const strokeDasharray =
    d.kind === "immediate"
      ? "5 4"
      : d.kind === "watch"
        ? "2 3"
        : d.kind === "history"
          ? "4 3"
          : undefined;

  const markerEnd =
    d.kind === "history"
      ? "url(#fsm-arrow-history)"
      : d.isHighlighted
        ? "url(#fsm-arrow-active)"
        : "url(#fsm-arrow-muted)";

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke,
          strokeWidth: d.isHighlighted ? 2 : 1.5,
          strokeDasharray,
        }}
        markerEnd={markerEnd}
      />
      {d.label && d.kind !== "history" && (
        <EdgeLabelRenderer>
          <div
            onPointerDown={handlePillPointerDown}
            onPointerMove={handlePillPointerMove}
            onPointerUp={handlePillPointerUp}
            title="Click to send event · Drag to reposition edge"
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "all",
              zIndex: 20,
            }}
            className="nodrag nopan flex cursor-grab flex-col items-center gap-0.5 active:cursor-grabbing"
          >
            <button
              type="button"
              disabled={!d.isEnabled || d.kind !== "transition"}
              className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-tight shadow transition-all ${d.isEnabled && d.kind === "transition"
                  ? "cursor-pointer bg-[#3b82f6] text-white ring-2 ring-blue-400/30 hover:scale-105 hover:bg-[#2563eb]"
                  : d.isHighlighted
                    ? "cursor-grab border border-slate-500 bg-slate-700 text-slate-200"
                    : "cursor-grab border border-slate-700/80 bg-[#2a303d] text-slate-400 opacity-85"
                }`}
            >
              {d.label}
            </button>
            {d.modifiers.length > 0 && (
              <span className="rounded border border-slate-700/60 bg-[#14171f]/90 px-1.5 font-mono text-[9px] text-slate-400">
                {d.modifiers.join(" · ")}
              </span>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = {
  stateNode: StateNode,
  groupNode: GroupNode,
  initialNode: InitialNode,
  historyNode: HistoryNode,
};

const edgeTypes = {
  transitionEdge: TransitionEdge,
};

function AutoFitView({
  layoutVersion,
}: {
  layoutVersion: number;
}) {
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();

  useEffect(() => {
    if (!nodesInitialized || layoutVersion === 0) return;
    const raf = requestAnimationFrame(() => {
      void fitView({ padding: 0.24, duration: 180, maxZoom: 0.92 });
    });
    const timer = setTimeout(() => {
      void fitView({ padding: 0.24, duration: 180, maxZoom: 0.92 });
    }, 60);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [layoutVersion, nodesInitialized, fitView]);

  return null;
}

const OVERLAY_POSITIONS: Record<OverlayPosition, string> = {
  "top-left": "left-3 top-14",
  "top-right": "right-3 top-14",
  "bottom-left": "bottom-14 left-3",
  "bottom-right": "bottom-3 right-3",
};

export function FSMGraph(props: FSMGraphProps) {
  const [isClient, setIsClient] = useState(false);
  useEffect(() => {
    setIsClient(true);
  }, []);

  if (!isClient) {
    return (
      <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 bg-[#14171f] text-xs text-slate-400">
        <span className="font-mono text-[11px] text-slate-500">Loading statechart...</span>
      </div>
    );
  }

  return <FSMGraphInner {...props} />;
}

function FSMGraphInner({
  machine: propMachine,
  service,
  currentState: propCurrent,
  childCurrentState: propChildCurrent,
  context: propContext,
  outputs: propOutputs,
  isFinal: propIsFinal,
  title = "machine",
  direction = "LR",
  proximity = 1,
  onSendEvent: propSendEvent,
  onReset,
  renderStateContent,
  renderOverlay,
  overlayPosition = "bottom-right",
}: FSMGraphProps) {
  const [svcSnap, setSvcSnap] = useState<FSMSnapshot | null>(null);

  // Subscribe reactively if a `service` is passed directly (standalone usage)
  useEffect(() => {
    if (!service) {
      setSvcSnap(null);
      return;
    }
    const stop = effect(() => {
      const ch = service.child?.();
      setSvcSnap({
        current: service.current(),
        context: service.context(),
        outputs: (service.outputs() as any[]) ?? [],
        isFinal: service.isFinal(),
        childCurrent: ch ? ch.current() : null,
      });
    });
    return () => stop();
  }, [service]);

  const machine = propMachine ?? service?.machine ?? null;
  const snapshot: FSMSnapshot = useMemo(
    () =>
      svcSnap ?? {
        current: propCurrent ?? machine?.initial ?? "",
        context: propContext ?? {},
        outputs: propOutputs ?? [],
        isFinal: propIsFinal ?? false,
        childCurrent: propChildCurrent ?? null,
      },
    [svcSnap, propCurrent, propContext, propOutputs, propIsFinal, propChildCurrent, machine?.initial],
  );

  const handleSend = useCallback(
    (ev: string, payload?: unknown) => {
      if (propSendEvent) {
        propSendEvent(ev, payload);
      } else if (service) {
        service.send(ev, payload);
      }
    },
    [propSendEvent, service],
  );

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [relayoutSeed, setRelayoutSeed] = useState(0);
  const [hydrated, setHydrated] = useState(false);

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  // Run ELK layout whenever machine structure or direction changes (or manual Auto-Layout)
  useEffect(() => {
    if (!machine) {
      setNodes([]);
      setEdges([]);
      return;
    }
    let cancelled = false;
    void buildElkReactFlowGraph(
      machine,
      snapshotRef.current.current,
      snapshotRef.current.childCurrent,
      handleSend,
      direction,
      proximity,
    ).then(({ nodes: nextNodes, edges: nextEdges }) => {
      if (cancelled) return;
      const withExtras = renderStateContent
        ? nextNodes.map((n) =>
          n.type === "stateNode"
            ? {
              ...n,
              data: {
                ...n.data,
                extra: renderStateContent((n.data as StateNodeData).stateName, snapshotRef.current),
              },
            }
            : n,
        )
        : nextNodes;

      setNodes(withExtras);
      setEdges(nextEdges);
      setLayoutVersion((v) => v + 1);
      requestAnimationFrame(() => setHydrated(true));
    });

    return () => {
      cancelled = true;
    };
  }, [machine, direction, proximity, relayoutSeed, handleSend, renderStateContent, setNodes, setEdges]);

  // Update active state highlights & edge enabled states in-place without re-running ELK
  useEffect(() => {
    setNodes((prev) =>
      prev.map((n) => {
        if (n.type === "stateNode") {
          const d = n.data as StateNodeData;
          const isChild = n.id.includes("::");
          const activeTarget = isChild ? snapshot.childCurrent : snapshot.current;
          const isCurrent = d.stateName === activeTarget;
          const nextExtra = renderStateContent
            ? renderStateContent(d.stateName, snapshot)
            : undefined;
          return {
            ...n,
            data: { ...d, isCurrent, ...(nextExtra !== undefined ? { extra: nextExtra } : {}) },
          };
        }
        if (n.type === "groupNode") {
          const d = n.data as GroupNodeData;
          return {
            ...n,
            data: { ...d, isCurrent: d.stateName === snapshot.current },
          };
        }
        return n;
      }),
    );

    setEdges((prev) =>
      prev.map((e) => {
        const d = e.data as TransitionEdgeData;
        if (!d || d.kind === "history") return e;
        const isChild = e.source.includes("::");
        const activeTarget = isChild ? snapshot.childCurrent : snapshot.current;
        const rawSource = isChild ? e.source.split("::").pop() : e.source;
        const isCurrentSource = rawSource === activeTarget;
        return {
          ...e,
          data: {
            ...d,
            isEnabled: isCurrentSource && d.kind === "transition",
            isHighlighted: isCurrentSource,
            onSendEvent: handleSend,
          },
        };
      }),
    );
  }, [snapshot, handleSend, renderStateContent, setNodes, setEdges]);

  const handleNodeDrag = useCallback(
    (_event: unknown, draggedNode: Node) => {
      // Clear static ELK points on connected edges so React Flow recalculates them live
      setEdges((prev) =>
        prev.map((e) => {
          if (e.source !== draggedNode.id && e.target !== draggedNode.id) return e;
          const d = e.data as TransitionEdgeData;
          if (!d?.points && d?.labelX === undefined) return e;
          return {
            ...e,
            data: { ...d, points: undefined, labelX: undefined, labelY: undefined },
          };
        }),
      );

      // Keep compact initial pseudostate attached to its target state
      setNodes((prev) =>
        prev.map((n) => {
          if (n.type !== "initialNode") return n;
          const targetId = (n.data as { targetId?: string })?.targetId;
          if (targetId !== draggedNode.id) return n;
          return {
            ...n,
            position: {
              x: draggedNode.position.x - 24,
              y: draggedNode.position.y - 8,
            },
          };
        }),
      );
    },
    [setEdges, setNodes],
  );

  if (!machine) {
    return (
      <div className="flex h-full min-h-[260px] items-center justify-center bg-[#14171f] text-sm text-slate-400">
        Fix code errors to visualize the state machine.
      </div>
    );
  }

  return (
    <div
      className={`relative h-full w-full bg-[#14171f] transition-all duration-500 ease-out ${hydrated ? "scale-100 opacity-100" : "scale-[0.985] opacity-0"
        }`}
    >
      {/* Top Machine Header & Controls */}
      <div className="pointer-events-none absolute left-3 right-3 top-3 z-10 flex items-center justify-between">
        <div className="pointer-events-auto flex items-center gap-2 rounded-md border border-slate-700/80 bg-[#1e2330]/95 px-2.5 py-1 shadow">
          <span className="font-mono text-xs font-semibold text-slate-200">{title}</span>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${snapshot.isFinal
                ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border border-blue-500/40 bg-blue-500/15 text-blue-300"
              }`}
          >
            {snapshot.current}
            {snapshot.isFinal ? " (final)" : ""}
          </span>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setRelayoutSeed((s) => s + 1)}
            title="Re-run ELK auto-layout"
            className="rounded-md border border-slate-700/80 bg-[#1e2330]/95 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-200 shadow hover:bg-slate-700"
          >
            Auto-Layout
          </button>
          {onReset && (
            <button
              type="button"
              onClick={onReset}
              className="rounded-md border border-slate-700/80 bg-[#1e2330]/95 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-200 shadow hover:bg-slate-700"
            >
              RESET
            </button>
          )}
        </div>
      </div>

      {/* Arbitrary FSM-driven Corner Overlay */}
      {renderOverlay && (
        <div className={`pointer-events-auto absolute z-20 ${OVERLAY_POSITIONS[overlayPosition]}`}>
          {renderOverlay(snapshot, handleSend)}
        </div>
      )}

      <ReactFlowProvider>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onNodeDrag={handleNodeDrag}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.24, maxZoom: 0.92 }}
          minZoom={0.2}
          maxZoom={1.8}
          nodesDraggable={true}
          nodesConnectable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <svg className="pointer-events-none absolute h-0 w-0">
            <defs>
              <marker
                id="fsm-arrow-active"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#60a5fa" />
              </marker>
              <marker
                id="fsm-arrow-muted"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#475569" />
              </marker>
              <marker
                id="fsm-arrow-history"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#c084fc" />
              </marker>
            </defs>
          </svg>
          <AutoFitView layoutVersion={layoutVersion} />
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#334155" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}

export default FSMGraph;

