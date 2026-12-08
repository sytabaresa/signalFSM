"use client";

import React from "react";
import type { FSMSnapshot } from "../FSMGraph";

export function renderSemaphoreStateContent(stateName: string, snapshot: FSMSnapshot) {
  const isActive = snapshot.current === stateName;
  const color =
    stateName === "green"
      ? isActive
        ? "bg-emerald-400 shadow-[0_0_10px_#34d399]"
        : "bg-emerald-900/60"
      : stateName === "yellow"
        ? isActive
          ? "bg-amber-400 shadow-[0_0_10px_#fbbf24]"
          : "bg-amber-900/60"
        : isActive
          ? "bg-rose-500 shadow-[0_0_10px_#f43f5e]"
          : "bg-rose-900/60";

  return <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full transition-all duration-300 ${color}`} />;
}

export function renderSemaphoreOverlay(
  snapshot: FSMSnapshot,
  send: (event: string) => void,
) {
  const cur = snapshot.current;
  const waiting = Boolean(snapshot.context?.waiting);

  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-700/80 bg-[#0d1117]/90 p-2.5 shadow-xl backdrop-blur">
      {/* 3-Light Housing */}
      <div className="flex flex-col gap-1.5 rounded-lg border border-slate-700 bg-slate-900 p-1.5">
        <span
          className={`h-3.5 w-3.5 rounded-full transition-all duration-300 ${
            cur === "red"
              ? "bg-rose-500 shadow-[0_0_12px_#f43f5e]"
              : "bg-rose-950/70 border border-rose-900/40"
          }`}
        />
        <span
          className={`h-3.5 w-3.5 rounded-full transition-all duration-300 ${
            cur === "yellow"
              ? "bg-amber-400 shadow-[0_0_12px_#fbbf24]"
              : "bg-amber-950/70 border border-amber-900/40"
          }`}
        />
        <span
          className={`h-3.5 w-3.5 rounded-full transition-all duration-300 ${
            cur === "green"
              ? "bg-emerald-400 shadow-[0_0_12px_#34d399]"
              : "bg-emerald-950/70 border border-emerald-900/40"
          }`}
        />
      </div>

      {/* Interactive Pedestrian Control */}
      <div className="flex flex-col gap-1.5 text-[10px] font-mono">
        <span className="text-slate-400 uppercase tracking-wider">Signal</span>
        <span className="font-semibold text-slate-200">{cur.toUpperCase()}</span>
        {cur === "green" ? (
          <button
            type="button"
            onClick={() => send("PEDESTRIAN")}
            className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/25"
          >
            🚶 Cross
          </button>
        ) : (
          <span
            className={`rounded px-1.5 py-0.5 text-center ${
              waiting ? "bg-amber-500/20 text-amber-300" : "bg-slate-800 text-slate-500"
            }`}
          >
            {waiting ? "WAIT..." : "AUTO"}
          </span>
        )}
      </div>
    </div>
  );
}

export function renderGhostStateContent(stateName: string) {
  const color =
    stateName === "chase"
      ? "bg-rose-500"
      : stateName === "scatter"
        ? "bg-pink-400"
        : stateName === "frightened"
          ? "bg-blue-500"
          : "bg-slate-400";
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${color}`} />;
}

export function renderGhostOverlay(snapshot: FSMSnapshot) {
  const cur = snapshot.current;
  const score = Number(snapshot.context?.score ?? 0);

  const bodyColor =
    cur === "chase"
      ? "#ef4444"
      : cur === "scatter"
        ? "#f472b6"
        : cur === "frightened"
          ? "#2563eb"
          : "transparent";

  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-700/80 bg-[#0d1117]/90 px-3 py-2 shadow-xl backdrop-blur">
      {/* Animated Pacman Ghost SVG */}
      <svg
        width="36"
        height="36"
        viewBox="0 0 32 32"
        className={cur === "frightened" ? "animate-pulse" : "animate-bounce"}
        style={{ animationDuration: cur === "frightened" ? "0.6s" : "1.8s" }}
      >
        {cur !== "eaten" && (
          <path
            d="M4 28 V14 C4 7.4 9.4 2 16 2 C22.6 2 28 7.4 28 14 V28 L24 24 L20 28 L16 24 L12 28 L8 24 Z"
            fill={bodyColor}
          />
        )}
        {/* Eyes */}
        <circle cx="11.5" cy="13" r="3" fill="#ffffff" />
        <circle cx="20.5" cy="13" r="3" fill="#ffffff" />
        <circle
          cx={cur === "frightened" ? "11.5" : "12.5"}
          cy="13"
          r="1.4"
          fill={cur === "frightened" ? "#93c5fd" : "#1e3a8a"}
        />
        <circle
          cx={cur === "frightened" ? "20.5" : "21.5"}
          cy="13"
          r="1.4"
          fill={cur === "frightened" ? "#93c5fd" : "#1e3a8a"}
        />
        {cur === "frightened" && (
          <path
            d="M9 20 L12 18 L15 20 L18 18 L21 20 L23 18"
            fill="none"
            stroke="#bfdbfe"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        )}
      </svg>

      <div className="font-mono text-[11px]">
        <div className="text-[10px] uppercase tracking-wider text-slate-400">
          {cur === "chase"
            ? "Blinky · Chasing"
            : cur === "scatter"
              ? "Patrol · Corner"
              : cur === "frightened"
                ? "Vulnerable!"
                : "Returning Home"}
        </div>
        <div className="font-semibold text-amber-300">SCORE: {score}</div>
      </div>
    </div>
  );
}

