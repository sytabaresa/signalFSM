"use client";

import React, { useEffect, useMemo } from "react";
import {
  Background,
  BackgroundVariant,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getSmoothStepPath,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type EdgeProps,
  type NodeProps,
} from "@xyflow/react";
import { InvokeKind, type MachineDef } from "@signal-fsm/core";
import {
  buildReactFlowGraph,
  type DiagramDirection,
  type GroupNodeData,
  type HistoryNodeData,
  type StateNodeData,
  type TransitionEdgeData,
} from "./graph-layout";

const HIDDEN_HANDLE = "!h-2 !w-2 !border-0 !bg-transparent !pointer-events-none";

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

function StateNode({ data }: NodeProps) {
  const d = data as StateNodeData;
  return (
    <div
      className={`relative flex h-12 min-w-[140px] items-center justify-center gap-2 rounded-lg border-2 px-3.5 font-mono text-xs font-semibold transition-all ${d.isCurrent
          ? "border-blue-400 bg-[#1e293b] text-white shadow-[0_0_20px_rgba(59,130,246,0.45)]"
          : "border-slate-600/80 bg-[#232834] text-slate-300"
        }`}
    >
      <FourSidedHandles />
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
      className={`h-full w-full rounded-xl border-2 transition-all ${d.isCurrent
          ? "border-blue-400/90 bg-[#182032]/75 shadow-[0_0_22px_rgba(59,130,246,0.3)]"
          : "border-slate-600/70 bg-[#181c26]/70"
        }`}
    >
      <FourSidedHandles />
      <div className="flex items-center justify-between border-b border-slate-700/60 bg-[#1e2330]/90 px-3 py-1.5 rounded-t-[10px]">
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
    <svg width="24" height="24" viewBox="0 0 24 24" className="overflow-visible pointer-events-none">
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
      H
      <Handle type="source" position={Position.Right} className="!h-1 !w-1 !border-0 !bg-transparent" />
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

  let edgePath = "";
  let labelX = 0;
  let labelY = 0;

  if (d.isSelfLoop) {
    const w = 22;
    const h = 38;
    const r = 8;
    edgePath = [
      `M ${sourceX - w} ${sourceY}`,
      `L ${sourceX - w} ${sourceY - h + r}`,
      `Q ${sourceX - w} ${sourceY - h} ${sourceX - w + r} ${sourceY - h}`,
      `L ${sourceX + w - r} ${sourceY - h}`,
      `Q ${sourceX + w} ${sourceY - h} ${sourceX + w} ${sourceY - h + r}`,
      `L ${sourceX + w} ${sourceY}`,
    ].join(" ");
    labelX = sourceX;
    labelY = sourceY - h;
  } else if (d.isBackward) {
    const slot = d.slotIndex ?? 0;
    const useAlt = slot % 2 === 1;
    const dir = useAlt ? 1 : -1;
    const span = 46 + Math.floor(slot / 2) * 38;
    const r = 10;

    if (d.direction === "TB") {
      // Orthogonal loop to the right (or left) of vertically-arranged nodes
      const railX = (dir > 0 ? Math.min(sourceX, targetX) - span : Math.max(sourceX, targetX) + span);
      const sxDir = railX > sourceX ? 1 : -1;
      const syDir = targetY > sourceY ? 1 : -1;
      edgePath = [
        `M ${sourceX} ${sourceY}`,
        `L ${railX - sxDir * r} ${sourceY}`,
        `Q ${railX} ${sourceY} ${railX} ${sourceY + syDir * r}`,
        `L ${railX} ${targetY - syDir * r}`,
        `Q ${railX} ${targetY} ${railX - sxDir * r} ${targetY}`,
        `L ${targetX} ${targetY}`,
      ].join(" ");
      labelX = railX;
      labelY = (sourceY + targetY) / 2;
    } else {
      // Orthogonal loop above (or below) horizontally-arranged nodes
      const railY = (dir < 0 ? Math.min(sourceY, targetY) - span : Math.max(sourceY, targetY) + span);
      const syDir = railY > sourceY ? 1 : -1;
      const sxDir = targetX > sourceX ? 1 : -1;
      edgePath = [
        `M ${sourceX} ${sourceY}`,
        `L ${sourceX} ${railY - syDir * r}`,
        `Q ${sourceX} ${railY} ${sourceX + sxDir * r} ${railY}`,
        `L ${targetX - sxDir * r} ${railY}`,
        `Q ${targetX} ${railY} ${targetX} ${railY - syDir * r}`,
        `L ${targetX} ${targetY}`,
      ].join(" ");
      labelX = (sourceX + targetX) / 2;
      labelY = railY;
    }
  } else {
    const slot = d.slotIndex ?? 0;
    const total = d.pairTotal ?? 1;
    const offset = total > 1 ? (slot - (total - 1) / 2) * 28 : 0;
    const [path, lx, ly] = getSmoothStepPath({
      sourceX,
      sourceY,
      sourcePosition,
      targetX,
      targetY,
      targetPosition,
      borderRadius: 10,
      offset: 20 + Math.abs(offset),
    });
    edgePath = path;
    labelX = lx;
    labelY = ly + (d.direction === "TB" ? 0 : offset * 0.5);
  }

  const stroke =
    d.kind === "history"
      ? "#c084fc"
      : d.kind === "initial"
        ? "#e2e8f0"
        : d.isHighlighted
          ? "#60a5fa"
          : "#475569";

  const strokeDasharray =
    d.kind === "immediate" ? "5 4" : d.kind === "watch" ? "2 3" : d.kind === "history" ? "4 3" : undefined;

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
        markerEnd={MarkerType.ArrowClosed}
      />
      {d.label && d.kind !== "initial" && d.kind !== "history" && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: "all",
            }}
            className="nodrag nopan flex flex-col items-center gap-0.5"
          >
            <button
              type="button"
              disabled={!d.isEnabled || d.kind !== "transition"}
              onClick={() => d.isEnabled && d.kind === "transition" && d.onSendEvent?.(d.label)}
              className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-tight shadow transition-all ${d.isEnabled && d.kind === "transition"
                  ? "cursor-pointer bg-[#3b82f6] text-white hover:bg-[#2563eb] hover:scale-105 ring-2 ring-blue-400/30"
                  : d.isHighlighted
                    ? "cursor-default border border-slate-500 bg-slate-700 text-slate-200"
                    : "cursor-not-allowed border border-slate-700/80 bg-[#2a303d] text-slate-400 opacity-85"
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

interface FSMCanvasProps {
  machine: MachineDef | null;
  currentState: string;
  childCurrentState?: string | null;
  isFinal: boolean;
  title?: string;
  direction?: DiagramDirection;
  onSendEvent: (event: string) => void;
  onReset: () => void;
}

function AutoFitView({
  machine,
  nodeCount,
  direction,
}: {
  machine: MachineDef;
  nodeCount: number;
  direction: DiagramDirection;
}) {
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();

  useEffect(() => {
    if (!nodesInitialized) return;
    const raf = requestAnimationFrame(() => {
      void fitView({ padding: 0.24, duration: 120, maxZoom: 0.9 });
    });
    const timer = setTimeout(() => {
      void fitView({ padding: 0.24, duration: 120, maxZoom: 0.9 });
    }, 60);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [machine, nodeCount, direction, nodesInitialized, fitView]);

  return null;
}

export function FSMCanvas({
  machine,
  currentState,
  childCurrentState,
  isFinal,
  title = "machine",
  direction = "LR",
  onSendEvent,
  onReset,
}: FSMCanvasProps) {
  const { nodes, edges } = useMemo(() => {
    if (!machine) return { nodes: [], edges: [] };
    return buildReactFlowGraph(machine, currentState, childCurrentState, onSendEvent, direction);
  }, [machine, currentState, childCurrentState, onSendEvent, direction]);

  if (!machine) {
    return (
      <div className="flex h-full min-h-[260px] items-center justify-center bg-[#14171f] text-sm text-slate-400">
        Fix code errors to visualize the state machine.
      </div>
    );
  }

  return (
    <div className="relative h-full w-full bg-[#14171f]">
      {/* Top Machine Header Pill */}
      <div className="pointer-events-none absolute left-3 right-3 top-3 z-10 flex items-center justify-between">
        <div className="pointer-events-auto flex items-center gap-2 rounded-md border border-slate-700/80 bg-[#1e2330]/95 px-2.5 py-1 shadow">
          <span className="font-mono text-xs font-semibold text-slate-200">{title}</span>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${isFinal
                ? "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                : "border border-blue-500/40 bg-blue-500/15 text-blue-300"
              }`}
          >
            {currentState}
            {isFinal ? " (final)" : ""}
          </span>
        </div>

        <button
          type="button"
          onClick={onReset}
          className="pointer-events-auto rounded-md border border-slate-700/80 bg-[#1e2330]/95 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-200 shadow hover:bg-slate-700"
        >
          RESET
        </button>
      </div>

      <ReactFlowProvider>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.24, maxZoom: 0.9 }}
          minZoom={0.2}
          maxZoom={1.8}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <AutoFitView machine={machine} nodeCount={nodes.length} direction={direction} />
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#334155" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </ReactFlowProvider>

      <ReactFlowProvider>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={{ padding: 0.24, maxZoom: 0.9 }}
          minZoom={0.2}
          maxZoom={1.8}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <AutoFitView machine={machine} nodeCount={nodes.length} direction={direction} />
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#334155" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}
