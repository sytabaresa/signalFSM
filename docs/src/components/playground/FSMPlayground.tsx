"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MachineDef, Service } from "@signal-fsm/core";
import { effect } from "@signal-fsm/signals";
import { FSMCanvas } from "./FSMCanvas";
import { evaluateMachineCode } from "./transpile";
import { PLAYGROUND_EXAMPLES, type PlaygroundExample } from "./examples";

type InspectorTab = "code" | "state" | "events" | "outputs" | "child";

interface LogEntry {
  id: number;
  time: string;
  kind: "send" | "init" | "output" | "log" | "error";
  message: string;
}

export interface FSMPlaygroundProps {
  code?: string;
  title?: string;
  defaultTab?: InspectorTab;
  height?: number | string;
  mode?: "inline" | "page";
  examples?: PlaygroundExample[];
}

function nowStamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export function FSMPlayground({
  code: initialCode,
  title: initialTitle = "signalFSM Machine",
  defaultTab = "code",
  height = 460,
  mode = "inline",
  examples = PLAYGROUND_EXAMPLES,
}: FSMPlaygroundProps) {
  const defaultExample = examples[0]!;
  const [selectedExampleId, setSelectedExampleId] = useState<string>(defaultExample.id);
  const [sourceCode, setSourceCode] = useState<string>(
    initialCode?.trim() || defaultExample.code,
  );
  const [title, setTitle] = useState<string>(initialTitle);
  const [activeTab, setActiveTab] = useState<InspectorTab>(defaultTab);
  const [autoRun, setAutoRun] = useState<boolean>(true);
  const [payloadText, setPayloadText] = useState<string>("");
  const [customEvent, setCustomEvent] = useState<string>("");

  const [machine, setMachine] = useState<MachineDef | null>(null);
  const [currentState, setCurrentState] = useState<string>("");
  const [isFinal, setIsFinal] = useState<boolean>(false);
  const [contextValue, setContextValue] = useState<unknown>({});
  const [latestOutputs, setLatestOutputs] = useState<unknown[]>([]);
  const [outputHistory, setOutputHistory] = useState<unknown[]>([]);
  const [childInfo, setChildInfo] = useState<{ current: string; context: unknown } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const serviceRef = useRef<Service<any> | null>(null);
  const stopEffectRef = useRef<(() => void) | null>(null);
  const logSeq = useRef(0);

  const pushLog = useCallback((kind: LogEntry["kind"], message: string) => {
    logSeq.current += 1;
    setLogs((prev) => [
      { id: logSeq.current, time: nowStamp(), kind, message },
      ...prev.slice(0, 79),
    ]);
  }, []);

  const syncSnapshot = useCallback((svc: Service<any>) => {
    setCurrentState(svc.current());
    setIsFinal(svc.isFinal());
    setContextValue(svc.context());
    const outs = svc.outputs() as unknown[];
    setLatestOutputs(outs);
    const ch = svc.child?.();
    if (ch) {
      setChildInfo({ current: ch.current(), context: ch.context() });
    } else {
      setChildInfo(null);
    }
  }, []);

  const compileAndRun = useCallback(
    (codeToRun: string) => {
      if (stopEffectRef.current) {
        stopEffectRef.current();
        stopEffectRef.current = null;
      }
      if (serviceRef.current) {
        try {
          serviceRef.current.dispose();
        } catch {
          // ignore disposal errors
        }
        serviceRef.current = null;
      }

      const res = evaluateMachineCode(codeToRun);
      if (res.error || !res.service) {
        setError(res.error ?? "Failed to initialize machine");
        return;
      }

      setError(null);
      serviceRef.current = res.service;
      setMachine(res.machine);
      setOutputHistory([]);
      setLogs([]);

      for (const l of res.logs) {
        pushLog("log", l);
      }
      pushLog("init", `Initialized in state "${res.service.current()}"`);

      syncSnapshot(res.service);

      const svc = res.service;
      stopEffectRef.current = effect(() => {
        svc.current();
        svc.context();
        svc.outputs();
        svc.child();
        syncSnapshot(svc);
      });
    },
    [pushLog, syncSnapshot],
  );

  // Initial mount
  useEffect(() => {
    compileAndRun(sourceCode);
    return () => {
      if (stopEffectRef.current) {
        stopEffectRef.current();
      }
      if (serviceRef.current) {
        try {
          serviceRef.current.dispose();
        } catch {
          // ignore
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced live compile when autoRun is enabled
  useEffect(() => {
    if (!autoRun) return;
    const timer = setTimeout(() => {
      compileAndRun(sourceCode);
    }, 450);
    return () => clearTimeout(timer);
  }, [sourceCode, autoRun, compileAndRun]);

  const handleSendEvent = useCallback(
    (eventName: string) => {
      const svc = serviceRef.current;
      if (!svc || !eventName.trim()) return;

      let payload: unknown = undefined;
      const raw = payloadText.trim();
      if (raw !== "") {
        try {
          payload = JSON.parse(raw);
        } catch {
          payload = raw;
        }
      }

      try {
        const before = svc.current();
        const emitted = svc.send(eventName.trim(), payload);
        const after = svc.current();
        syncSnapshot(svc);

        if (emitted === null) {
          pushLog("send", `send("${eventName}") -> null (blocked or unhandled in "${before}")`);
        } else {
          pushLog(
            "send",
            `send("${eventName}"${payload !== undefined ? `, ${JSON.stringify(payload)}` : ""}): "${before}" -> "${after}"`,
          );
          if (Array.isArray(emitted) && emitted.length > 0) {
            setOutputHistory((prev) => [...emitted, ...prev].slice(0, 50));
            pushLog("output", `outputs: ${JSON.stringify(emitted)}`);
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        pushLog("error", msg);
        setError(msg);
      }
    },
    [payloadText, pushLog, syncSnapshot],
  );

  const handleSelectExample = (ex: PlaygroundExample) => {
    setSelectedExampleId(ex.id);
    setTitle(ex.title);
    setSourceCode(ex.code);
    compileAndRun(ex.code);
  };

  const availableEvents = useMemo(() => {
    if (!machine || !currentState) return [];
    const def = machine.states[currentState];
    return def ? Object.keys(def.transitions) : [];
  }, [machine, currentState]);

  const groupedExamples = useMemo(() => {
    const groups: Record<string, PlaygroundExample[]> = {};
    for (const ex of examples) {
      const list = groups[ex.category] ?? [];
      list.push(ex);
      groups[ex.category] = list;
    }
    return groups;
  }, [examples]);

  const containerHeight =
    mode === "page"
      ? "calc(100vh - 4rem)"
      : typeof height === "number"
        ? `${height}px`
        : height;

  return (
    <div
      style={{ height: containerHeight }}
      className={`my-4 flex overflow-hidden rounded-xl border border-slate-700/70 bg-[#0f1117] text-slate-100 shadow-xl ${
        mode === "page" ? "my-0 rounded-none border-x-0 border-b-0" : ""
      }`}
    >
      {/* Page Mode: Left Examples Menu */}
      {mode === "page" && (
        <aside className="hidden w-64 shrink-0 flex-col border-r border-slate-800 bg-[#14171f] md:flex">
          <div className="border-b border-slate-800 px-4 py-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Examples
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-4">
            {Object.entries(groupedExamples).map(([category, list]) => (
              <div key={category}>
                <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {category}
                </div>
                <div className="space-y-0.5">
                  {list.map((ex) => {
                    const active = ex.id === selectedExampleId;
                    return (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={() => handleSelectExample(ex)}
                        className={`w-full rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                          active
                            ? "bg-blue-600/20 text-blue-300 font-semibold border border-blue-500/30"
                            : "text-slate-300 hover:bg-slate-800/70 hover:text-white"
                        }`}
                      >
                        <div>{ex.title}</div>
                        <div className="mt-0.5 line-clamp-1 text-[10px] text-slate-500">
                          {ex.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>
      )}

      {/* Main Split Pane */}
      <div className="grid min-w-0 flex-1 grid-cols-1 lg:grid-cols-12">
        {/* Left: Visual Statechart Canvas */}
        <div className="relative min-h-[240px] border-b border-slate-800 lg:col-span-7 lg:border-b-0 lg:border-r">
          {mode === "page" && (
            <div className="border-b border-slate-800 bg-[#181c26] px-3 py-2 md:hidden">
              <select
                value={selectedExampleId}
                onChange={(e) => {
                  const found = examples.find((x) => x.id === e.target.value);
                  if (found) handleSelectExample(found);
                }}
                className="w-full rounded border border-slate-700 bg-[#0f1117] px-2 py-1.5 text-xs text-slate-200"
              >
                {examples.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    {ex.category}: {ex.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          <FSMCanvas
            machine={machine}
            currentState={currentState}
            isFinal={isFinal}
            title={title}
            onSendEvent={handleSendEvent}
            onReset={() => compileAndRun(sourceCode)}
          />
        </div>

        {/* Right: Code / State / Events / Outputs Inspector */}
        <div className="flex min-h-0 flex-col bg-[#161922] lg:col-span-5">
          {/* Tab Header */}
          <div className="flex items-center justify-between border-b border-slate-800 bg-[#1a1e29] px-2">
            <div className="flex items-center gap-1">
              {(["code", "state", "events", "outputs"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`border-b-2 px-3 py-2.5 text-xs font-medium capitalize transition-colors ${
                    activeTab === tab
                      ? "border-blue-500 text-white"
                      : "border-transparent text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab}
                  {tab === "events" && availableEvents.length > 0 && (
                    <span className="ml-1.5 rounded bg-slate-700 px-1.5 py-0.5 text-[10px] text-slate-200">
                      {availableEvents.length}
                    </span>
                  )}
                </button>
              ))}
              {childInfo && (
                <button
                  type="button"
                  onClick={() => setActiveTab("child")}
                  className={`border-b-2 px-3 py-2.5 text-xs font-medium transition-colors ${
                    activeTab === "child"
                      ? "border-amber-400 text-amber-300"
                      : "border-transparent text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Child
                </button>
              )}
            </div>
            <label className="flex cursor-pointer items-center gap-1.5 pr-2 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={autoRun}
                onChange={(e) => setAutoRun(e.target.checked)}
                className="accent-blue-500"
              />
              Live
            </label>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="border-b border-rose-500/40 bg-rose-950/60 px-3 py-2 font-mono text-[11px] text-rose-200">
              {error}
            </div>
          )}

          {/* Tab Body */}
          <div
            className={`min-h-0 flex-1 ${
              activeTab === "code" ? "overflow-hidden" : "overflow-auto"
            }`}
          >
            {activeTab === "code" && (
              <textarea
                value={sourceCode}
                onChange={(e) => setSourceCode(e.target.value)}
                spellCheck={false}
                className="block h-full w-full resize-none overflow-y-auto bg-[#12151e] p-3 font-mono text-[12px] leading-relaxed text-slate-200 focus:outline-none"
              />
            )}

            {activeTab === "state" && (
              <div className="space-y-3 p-3 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#12151e] px-3 py-2">
                  <span className="text-slate-400">Current State</span>
                  <span className="rounded-full bg-blue-500/15 px-2.5 py-0.5 font-mono font-semibold text-blue-300 border border-blue-500/30">
                    {currentState}
                    {isFinal ? " (final)" : ""}
                  </span>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Context
                  </div>
                  <pre className="overflow-auto rounded-lg border border-slate-800 bg-[#12151e] p-2.5 font-mono text-[11px] text-emerald-300">
                    {JSON.stringify(contextValue, null, 2)}
                  </pre>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Latest Outputs
                  </div>
                  <pre className="overflow-auto rounded-lg border border-slate-800 bg-[#12151e] p-2.5 font-mono text-[11px] text-amber-300">
                    {JSON.stringify(latestOutputs, null, 2)}
                  </pre>
                </div>
              </div>
            )}

            {activeTab === "events" && (
              <div className="flex h-full flex-col gap-3 p-3 text-xs">
                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Payload (JSON or string)
                  </div>
                  <input
                    type="text"
                    value={payloadText}
                    onChange={(e) => setPayloadText(e.target.value)}
                    placeholder='e.g. 2 or {"coupon":"SAVE20"} or "hello"'
                    className="w-full rounded-md border border-slate-700 bg-[#12151e] px-2.5 py-1.5 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Available Transitions
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {availableEvents.length === 0 ? (
                      <span className="text-slate-500">No outgoing transitions from "{currentState}"</span>
                    ) : (
                      availableEvents.map((ev) => (
                        <button
                          key={ev}
                          type="button"
                          onClick={() => handleSendEvent(ev)}
                          className="rounded-md border border-blue-500/40 bg-blue-600/20 px-2.5 py-1 font-mono text-xs font-semibold text-blue-300 hover:bg-blue-600/35"
                        >
                          {ev}
                        </button>
                      ))
                    )}
                  </div>
                </div>

                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={customEvent}
                    onChange={(e) => setCustomEvent(e.target.value)}
                    placeholder="Custom event name..."
                    className="flex-1 rounded-md border border-slate-700 bg-[#12151e] px-2.5 py-1 font-mono text-xs text-slate-200 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => handleSendEvent(customEvent)}
                    className="rounded-md bg-slate-700 px-3 py-1 text-xs font-medium text-white hover:bg-slate-600"
                  >
                    Send
                  </button>
                </div>

                <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-800 bg-[#12151e] p-2 font-mono text-[11px]">
                  {logs.map((entry) => (
                    <div key={entry.id} className="border-b border-slate-800/60 py-1 last:border-b-0">
                      <span className="mr-2 text-slate-500">{entry.time}</span>
                      <span
                        className={
                          entry.kind === "error"
                            ? "text-rose-400"
                            : entry.kind === "output"
                              ? "text-amber-300"
                              : entry.kind === "init"
                                ? "text-emerald-400"
                                : "text-slate-200"
                        }
                      >
                        {entry.message}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {activeTab === "outputs" && (
              <div className="space-y-2 p-3 text-xs">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Emitted Outputs History
                </div>
                {outputHistory.length === 0 ? (
                  <p className="text-slate-500">
                    No transducer outputs emitted yet. Send an event with output() or transduce().
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {outputHistory.map((item, idx) => (
                      <pre
                        key={idx}
                        className="overflow-auto rounded-md border border-slate-800 bg-[#12151e] p-2 font-mono text-[11px] text-amber-300"
                      >
                        {JSON.stringify(item, null, 2)}
                      </pre>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === "child" && childInfo && (
              <div className="space-y-3 p-3 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#12151e] px-3 py-2">
                  <span className="text-slate-400">Child State</span>
                  <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 font-mono font-semibold text-amber-300 border border-amber-500/30">
                    {childInfo.current}
                  </span>
                </div>
                <pre className="overflow-auto rounded-lg border border-slate-800 bg-[#12151e] p-2.5 font-mono text-[11px] text-slate-200">
                  {JSON.stringify(childInfo.context, null, 2)}
                </pre>
              </div>
            )}
          </div>

          {/* Bottom Action Bar */}
          <div className="flex items-center justify-between border-t border-slate-800 bg-[#1a1e29] px-3 py-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => compileAndRun(sourceCode)}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
              >
                Visualize
              </button>
              <button
                type="button"
                onClick={() => compileAndRun(sourceCode)}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Reset
              </button>
            </div>
            <span className="font-mono text-[10px] text-slate-500">
              @signal-fsm/core · browser runtime
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
