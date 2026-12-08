"use client";

import React, { useState } from "react";
import Link from "fumadocs-core/link";
import { FSMPlayground } from "./FSMPlayground";
import { PLAYGROUND_EXAMPLES } from "./examples";
import {
  renderGhostOverlay,
  renderGhostStateContent,
  renderSemaphoreOverlay,
  renderSemaphoreStateContent,
} from "./demos/CanvasOverlays";

const HOME_EXAMPLE_IDS = [
  "fetch",
  "traffic-light",
  "pacman-ghost",
  "child-machine",
  "transducer",
] as const;

export function HomePlaygroundSection() {
  const homeExamples = HOME_EXAMPLE_IDS.map(
    (id) => PLAYGROUND_EXAMPLES.find((e) => e.id === id)!,
  ).filter(Boolean);

  const [selectedId, setSelectedId] = useState<string>(homeExamples[0]!.id);
  const active = homeExamples.find((e) => e.id === selectedId) ?? homeExamples[0]!;

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold">Try it live in your browser</h2>
          <p className="text-sm text-fd-muted-foreground">
            Click event pills on the diagram, edit TypeScript/JS in real time, or switch examples below.
          </p>
        </div>
        <Link
          href="/playground"
          className="text-sm font-medium text-indigo-500 hover:underline"
        >
          Full-page Playground →
        </Link>
      </div>

      {/* Example Selector Pills */}
      <div className="flex flex-wrap items-center gap-2">
        {homeExamples.map((ex) => {
          const isSelected = ex.id === active.id;
          return (
            <button
              key={ex.id}
              type="button"
              onClick={() => setSelectedId(ex.id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${isSelected
                  ? "border-indigo-500/60 bg-indigo-500/15 text-indigo-500 dark:text-indigo-300"
                  : "border-fd-border bg-fd-card text-fd-muted-foreground hover:text-fd-foreground"
                }`}
            >
              {ex.title}
            </button>
          );
        })}
      </div>

      <FSMPlayground
        key={active.id}
        code={active.code}
        codes={active.codes}
        direction={active.direction}
        proximity={0.55}
        highlightActiveState={true}
        title={active.id}
        defaultTab="code"
        height={600}
        renderStateContent={
          active.id === "traffic-light"
            ? renderSemaphoreStateContent
            : active.id === "pacman-ghost"
              ? renderGhostStateContent
              : undefined
        }
        renderOverlay={
          active.id === "traffic-light"
            ? renderSemaphoreOverlay
            : active.id === "pacman-ghost"
              ? renderGhostOverlay
              : undefined
        }
      />
    </section>
  );
}

