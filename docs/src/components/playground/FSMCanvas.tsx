"use client";

import React, { useMemo, useRef, useState } from "react";
import { InvokeKind, type MachineDef } from "@signal-fsm/core";
import { computeMachineLayout } from "./graph-layout";

interface FSMCanvasProps {
  machine: MachineDef | null;
  currentState: string;
  isFinal: boolean;
  title?: string;
  onSendEvent: (event: string) => void;
  onReset: () => void;
}

export function FSMCanvas({
  machine,
  currentState,
  isFinal,
  title = "machine",
  onSendEvent,
  onReset,
}: FSMCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOrigin = useRef({ x: 0, y: 0, panX: 0, panY: 0 });

  const layout = useMemo(() => {
    if (!machine) return null;
    return computeMachineLayout(machine);
  }, [machine]);

  const initialNode = layout?.nodes.find((n) => n.isInitial);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    setDragging(true);
    dragOrigin.current = { x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setPan({
      x: dragOrigin.current.panX + (e.clientX - dragOrigin.current.x),
      y: dragOrigin.current.panY + (e.clientY - dragOrigin.current.y),
    });
  };

  const handlePointerUp = () => {
    setDragging(false);
  };

  const handleFit = () => {
    if (!containerRef.current || !layout) return;
    const rect = containerRef.current.getBoundingClientRect();
    const scaleX = (rect.width - 48) / layout.width;
    const scaleY = (rect.height - 64) / layout.height;
    const nextZoom = Math.min(1.15, Math.max(0.45, Math.min(scaleX, scaleY)));
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({ x: 0, y: 0 });
  };

  const handleCenter = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  if (!layout || !machine) {
    return (
      <div className="flex h-full min-h-[260px] items-center justify-center bg-[#14171f] text-sm text-slate-400">
        Fix code errors to visualize the state machine.
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      className="relative flex h-full w-full select-none items-center justify-center overflow-hidden bg-[#14171f] text-slate-100"
      style={{
        cursor: dragging ? "grabbing" : "grab",
        backgroundImage:
          "radial-gradient(circle at 1px 1px, rgba(148,163,184,0.12) 1px, transparent 0)",
        backgroundSize: "20px 20px",
      }}
    >
      {/* Transformed Graph Container */}
      <div
        className="relative transition-transform duration-75"
        style={{
          width: layout.width,
          height: layout.height,
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: "center center",
        }}
      >
        {/* Outer Machine Frame (Stately-style) */}
        <div
          className="absolute inset-3 rounded-lg border-2 border-[#3b82f6]/80 bg-[#181c26]/90 shadow-2xl"
        >
          <div className="flex items-center justify-between border-b border-slate-700/70 bg-[#1e2330] px-3.5 py-2 rounded-t-md">
            <span className="font-mono text-xs font-semibold tracking-wide text-slate-200">
              {title}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-medium ${
                isFinal
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/40"
                  : "bg-blue-500/15 text-blue-300 border border-blue-500/40"
              }`}
            >
              {currentState}
              {isFinal ? " (final)" : ""}
            </span>
          </div>
        </div>

        {/* SVG Edges Layer */}
        <svg
          width={layout.width}
          height={layout.height}
          className="pointer-events-none absolute inset-0"
        >
          <defs>
            <marker
              id="fsm-arrow-active"
              viewBox="0 0 10 10"
              refX="8"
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
              refX="8"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#475569" />
            </marker>
          </defs>

          {/* Initial entry arrow */}
          {initialNode && (
            <g>
              <circle
                cx={initialNode.x - 28}
                cy={initialNode.y + initialNode.height / 2 - 14}
                r={4.5}
                fill="#e2e8f0"
              />
              <path
                d={`M ${initialNode.x - 25} ${initialNode.y + initialNode.height / 2 - 12} Q ${initialNode.x - 16} ${initialNode.y + initialNode.height / 2 + 2}, ${initialNode.x - 2} ${initialNode.y + initialNode.height / 2}`}
                fill="none"
                stroke="#e2e8f0"
                strokeWidth={1.75}
                markerEnd="url(#fsm-arrow-active)"
              />
            </g>
          )}

          {/* Transition edges */}
          {layout.edges.map((edge) => {
            const isActiveSource = edge.from === currentState;
            const stroke = isActiveSource ? "#60a5fa" : "#475569";
            const dash =
              edge.kind === "immediate"
                ? "5 4"
                : edge.kind === "watch"
                  ? "2 3"
                  : undefined;
            return (
              <path
                key={edge.id}
                d={edge.path}
                fill="none"
                stroke={stroke}
                strokeWidth={isActiveSource ? 2 : 1.5}
                strokeDasharray={dash}
                markerEnd={isActiveSource ? "url(#fsm-arrow-active)" : "url(#fsm-arrow-muted)"}
              />
            );
          })}
        </svg>

        {/* State Nodes Layer */}
        {layout.nodes.map((node) => {
          const isCurrent = node.id === currentState;
          return (
            <div
              key={node.id}
              style={{
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height,
              }}
              className={`absolute flex items-center justify-center gap-2 rounded-lg border-2 px-3 font-mono text-xs font-semibold transition-all ${
                isCurrent
                  ? "border-blue-400 bg-[#1e293b] text-white shadow-[0_0_18px_rgba(59,130,246,0.45)]"
                  : "border-slate-600/80 bg-[#232834] text-slate-300"
              }`}
            >
              {node.isFinal && (
                <span
                  title="Final state"
                  className="inline-flex h-4 w-4 items-center justify-center rounded border border-slate-400"
                >
                  <span className="h-2 w-2 rounded-xs bg-slate-300" />
                </span>
              )}
              <span className="truncate">{node.id}</span>
              {node.invokeKind !== InvokeKind.None && (
                <span
                  title={
                    node.invokeKind === InvokeKind.Machine
                      ? "Invokes child machine"
                      : "Invokes async function"
                  }
                  className="rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-medium text-amber-300"
                >
                  {node.invokeKind === InvokeKind.Machine ? "child" : "async"}
                </span>
              )}
            </div>
          );
        })}

        {/* Clickable Transition Event Pills Layer */}
        {layout.edges.map((edge) => {
          const isEnabled = edge.from === currentState && edge.kind === "transition";
          const isHighlighted = edge.from === currentState;
          return (
            <div
              key={`${edge.id}-pill`}
              style={{
                left: edge.labelX,
                top: edge.labelY,
                transform: "translate(-50%, -50%)",
              }}
              className="absolute z-10 flex flex-col items-center gap-0.5"
            >
              <button
                type="button"
                disabled={!isEnabled}
                onClick={() => isEnabled && onSendEvent(edge.label)}
                title={
                  isEnabled
                    ? `Send "${edge.label}" event`
                    : edge.kind === "transition"
                      ? `Available when in "${edge.from}"`
                      : `Automatic (${edge.kind})`
                }
                className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold tracking-tight shadow transition-all ${
                  isEnabled
                    ? "cursor-pointer bg-[#3b82f6] text-white hover:bg-[#2563eb] hover:scale-105 active:scale-95 ring-2 ring-blue-400/30"
                    : isHighlighted
                      ? "cursor-default bg-slate-700 text-slate-200 border border-slate-500"
                      : "cursor-not-allowed bg-[#2a303d] text-slate-400 border border-slate-700/80 opacity-80"
                }`}
              >
                {edge.label}
              </button>
              {edge.modifiers.length > 0 && (
                <span className="rounded bg-[#14171f]/90 px-1.5 py-0.2 font-mono text-[9px] text-slate-400 border border-slate-700/60">
                  {edge.modifiers.join(" · ")}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {/* Bottom-Left Canvas Controls (Zoom, Fit, Center, Reset) */}
      <div className="absolute bottom-3 left-3 z-20 flex items-center gap-1 rounded-md border border-slate-700/80 bg-[#1e2330]/95 p-1 shadow-lg">
        <button
          type="button"
          onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
          title="Zoom out"
          className="flex h-6 w-6 items-center justify-center rounded text-xs font-bold text-slate-300 hover:bg-slate-700 hover:text-white"
        >
          −
        </button>
        <button
          type="button"
          onClick={() => setZoom((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
          title="Zoom in"
          className="flex h-6 w-6 items-center justify-center rounded text-xs font-bold text-slate-300 hover:bg-slate-700 hover:text-white"
        >
          +
        </button>
        <button
          type="button"
          onClick={handleFit}
          title="Fit to view"
          className="rounded px-1.5 py-1 font-mono text-[10px] text-slate-300 hover:bg-slate-700 hover:text-white"
        >
          FIT
        </button>
        <button
          type="button"
          onClick={handleCenter}
          title="Reset zoom & pan"
          className="rounded px-1.5 py-1 font-mono text-[10px] text-slate-300 hover:bg-slate-700 hover:text-white"
        >
          100%
        </button>
        <div className="mx-0.5 h-4 w-px bg-slate-700" />
        <button
          type="button"
          onClick={onReset}
          title="Reset machine to initial state"
          className="rounded bg-slate-700/80 px-2 py-1 font-mono text-[10px] font-semibold text-slate-100 hover:bg-slate-600"
        >
          RESET
        </button>
      </div>
    </div>
  );
}
