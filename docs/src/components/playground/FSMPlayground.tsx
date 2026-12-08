"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MachineDef, Service } from "@signal-fsm/core";
import { effect } from "@signal-fsm/signals";
import { CodeEditor } from "./CodeEditor";
import type { FSMSnapshot, OverlayPosition } from "./FSMGraph";
import type { DiagramDirection } from "./graph-layout";
import { evaluateMachineCode } from "./transpile";
import { PLAYGROUND_EXAMPLES, type PlaygroundExample } from "./examples";
import { resolveLanguageConfigs, type LanguageConfig } from "./languages";

const LazyFSMGraph = React.lazy(() => import("./FSMGraph"));

function CanvasSkeleton() {
  return (
    <div className="flex h-full min-h-[260px] flex-col items-center justify-center gap-3 bg-[#14171f] text-xs text-slate-400">
      <div className="flex items-center gap-4">
        <div className="h-10 w-24 animate-pulse rounded-lg border border-slate-700/70 bg-slate-800/70" />
        <div className="h-0.5 w-10 animate-pulse bg-slate-700" />
        <div className="h-10 w-24 animate-pulse rounded-lg border border-slate-700/70 bg-slate-800/70" />
      </div>
      <span className="font-mono text-[11px] text-slate-500">Loading interactive statechart...</span>
    </div>
  );
}

type InspectorTab = "code" | "state" | "events" | "outputs" | "child";

interface LogEntry {
  id: number;
  time: string;
  kind: "send" | "init" | "output" | "log" | "error";
  message: string;
}

export interface FSMPlaygroundProps {
  code?: string;
  codes?: Partial<Record<string, string>>;
  defaultLanguage?: string;
  languages?: Record<string, Partial<LanguageConfig>>;
  highlightActiveState?: boolean;
  direction?: DiagramDirection;
  proximity?: number;
  title?: string;
  defaultTab?: InspectorTab;
  height?: number | string;
  mode?: "inline" | "page";
  examples?: PlaygroundExample[];
  renderStateContent?: (stateName: string, snapshot: FSMSnapshot) => ReactNode;
  renderOverlay?: (
    snapshot: FSMSnapshot,
    send: (event: string, payload?: unknown) => void,
  ) => ReactNode;
  overlayPosition?: OverlayPosition;
}

function nowStamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

export function FSMPlayground({
  code: initialCode,
  codes: initialCodes,
  defaultLanguage = "ts",
  languages: languageOverrides,
  highlightActiveState: initialHighlight = false,
  direction: initialDirection = "LR",
  proximity = 1,
  title: initialTitle = "signalFSM Machine",
  defaultTab = "code",
  height = 460,
  mode = "inline",
  examples = PLAYGROUND_EXAMPLES,
  renderStateContent,
  renderOverlay,
  overlayPosition = "bottom-right",
}: FSMPlaygroundProps) {
  const langConfigs = useMemo(
    () => resolveLanguageConfigs(languageOverrides),
    [languageOverrides],
  );

  const defaultExample = examples[0]!;
  const [selectedExampleId, setSelectedExampleId] = useState<string>(defaultExample.id);

  const buildCodeMap = useCallback(
    (singleCode?: string, multiCodes?: Partial<Record<string, string>>) => {
      const map: Record<string, string> = {};
      if (multiCodes) {
        for (const [k, v] of Object.entries(multiCodes)) {
          if (typeof v === "string") map[k] = v.trim();
        }
      }
      if (singleCode && !map.ts) {
        map.ts = singleCode.trim();
      }
      if (!map.ts) {
        map.ts = defaultExample.code.trim();
      }
      return map;
    },
    [defaultExample.code],
  );

  const [codeByLang, setCodeByLang] = useState<Record<string, string>>(() =>
    buildCodeMap(initialCode, initialCodes ?? defaultExample.codes),
  );

  const availableLanguages = useMemo(() => {
    return Object.values(langConfigs).filter(
      (cfg) => cfg.id === "ts" || Boolean(codeByLang[cfg.id]) || Boolean(languageOverrides?.[cfg.id]),
    );
  }, [langConfigs, codeByLang, languageOverrides]);

  const [activeLangId, setActiveLangId] = useState<string>(
    langConfigs[defaultLanguage] ? defaultLanguage : "ts",
  );
  const activeLang = langConfigs[activeLangId] ?? langConfigs.ts!;
  const activeCode = codeByLang[activeLangId] ?? "";

  const [title, setTitle] = useState<string>(initialTitle);
  const [isClient, setIsClient] = useState<boolean>(false);
  useEffect(() => {
    setIsClient(true);
  }, []);
  const [direction, setDirection] = useState<DiagramDirection>(
    initialDirection ?? defaultExample.direction ?? "LR",
  );
  const [activeTab, setActiveTab] = useState<InspectorTab>(defaultTab);
  const [autoRun, setAutoRun] = useState<boolean>(true);
  const [highlightActiveState, setHighlightActiveState] = useState<boolean>(initialHighlight);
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
  const [errorDismissed, setErrorDismissed] = useState<boolean>(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);

  const serviceRef = useRef<Service<any> | null>(null);
  const stopEffectRef = useRef<(() => void) | null>(null);
  const evalDisposeRef = useRef<(() => void) | null>(null);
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
    async (codeToRun: string, langCfg: LanguageConfig) => {
      if (!langCfg.executable) {
        return;
      }

      if (stopEffectRef.current) {
        stopEffectRef.current();
        stopEffectRef.current = null;
      }
      if (evalDisposeRef.current) {
        evalDisposeRef.current();
        evalDisposeRef.current = null;
      }
      if (serviceRef.current) {
        try {
          serviceRef.current.dispose();
        } catch {
          // ignore
        }
        serviceRef.current = null;
      }

      const res = langCfg.executor
        ? await langCfg.executor(codeToRun)
        : evaluateMachineCode(codeToRun, langCfg.id);

      if (res.error || !res.service) {
        setError(res.error ?? "Failed to initialize machine");
        setErrorDismissed(false);
        return;
      }

      setError(null);
      setErrorDismissed(false);
      serviceRef.current = res.service;
      evalDisposeRef.current = res.dispose ?? null;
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

  // Initial mount: run active language if executable, otherwise fallback to TS
  useEffect(() => {
    const initialRunner = activeLang.executable ? activeLang : langConfigs.ts!;
    const initialSrc = activeLang.executable ? activeCode : (codeByLang.ts ?? "");
    void compileAndRun(initialSrc, initialRunner);

    return () => {
      if (stopEffectRef.current) {
        stopEffectRef.current();
      }
      if (evalDisposeRef.current) {
        evalDisposeRef.current();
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

  // Debounced live compile when autoRun is enabled and active language is executable
  useEffect(() => {
    if (!autoRun || !activeLang.executable) return;
    const timer = setTimeout(() => {
      void compileAndRun(activeCode, activeLang);
    }, 450);
    return () => clearTimeout(timer);
  }, [activeCode, activeLang, autoRun, compileAndRun]);

  const handleCodeChange = (nextCode: string) => {
    if (!activeLang.editable) return;
    setCodeByLang((prev) => ({ ...prev, [activeLangId]: nextCode }));
  };

  const handleSelectLanguage = (langId: string) => {
    setActiveLangId(langId);
    const nextCfg = langConfigs[langId];
    if (nextCfg?.executable) {
      void compileAndRun(codeByLang[langId] ?? "", nextCfg);
    }
  };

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
        setErrorDismissed(false);
      }
    },
    [payloadText, pushLog, syncSnapshot],
  );

  const handleSelectExample = (ex: PlaygroundExample) => {
    setSelectedExampleId(ex.id);
    setTitle(ex.title);
    setDirection(ex.direction ?? "LR");
    const nextMap = buildCodeMap(ex.code, ex.codes);
    setCodeByLang(nextMap);
    const targetLang = nextMap[activeLangId] ? activeLangId : "ts";
    setActiveLangId(targetLang);
    const cfg = langConfigs[targetLang] ?? langConfigs.ts!;
    const runner = cfg.executable ? cfg : langConfigs.ts!;
    const src = cfg.executable ? (nextMap[targetLang] ?? "") : (nextMap.ts ?? "");
    void compileAndRun(src, runner);
  };

  const availableEvents = useMemo(() => {
    if (!machine || !currentState) return [];
    const def = machine.states[currentState];
    const parentEvents = def ? Object.keys(def.transitions) : [];
    const ch = serviceRef.current?.child?.();
    if (ch) {
      const childDef = ch.machine.states[ch.current()];
      const childEvents = childDef ? Object.keys(childDef.transitions) : [];
      return Array.from(new Set([...parentEvents, ...childEvents]));
    }
    return parentEvents;
  }, [machine, currentState, childInfo]);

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
      className={`relative my-4 flex overflow-hidden rounded-xl border border-slate-700/70 bg-[#0f1117] text-slate-100 shadow-xl ${mode === "page" ? "my-0 rounded-none border-x-0 border-b-0" : ""
        }`}
    >
      {/* Floating Error Notification Toast */}
      {error && !errorDismissed && (
        <div
          role="alert"
          className="absolute bottom-14 left-3 z-30 flex max-w-md items-start gap-2.5 rounded-lg border border-rose-500/60 bg-rose-950/95 px-3 py-2.5 text-xs text-rose-100 shadow-2xl backdrop-blur"
        >
          <span className="mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-rose-500/30 font-bold text-rose-300">
            !
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-rose-200">Code / Runtime Error</div>
            <div className="mt-0.5 break-words font-mono text-[11px] text-rose-100/90">
              {error}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setErrorDismissed(true)}
            aria-label="Dismiss error notification"
            className="shrink-0 rounded px-1.5 py-0.5 text-rose-300 hover:bg-rose-800/60 hover:text-white"
          >
            ✕
          </button>
        </div>
      )}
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
                        className={`w-full rounded-md px-2.5 py-2 text-left text-xs transition-colors ${active
                            ? "border border-blue-500/30 bg-blue-600/20 font-semibold text-blue-300"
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
        {/* Left: Interactive React Flow Statechart Canvas */}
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
          {isClient ? (
            <Suspense fallback={<CanvasSkeleton />}>
              <LazyFSMGraph
                machine={machine}
                currentState={currentState}
                childCurrentState={childInfo?.current ?? null}
                context={contextValue}
                outputs={latestOutputs}
                isFinal={isFinal}
                title={title}
                direction={direction}
                proximity={proximity}
                renderStateContent={renderStateContent}
                renderOverlay={renderOverlay}
                overlayPosition={overlayPosition}
                onSendEvent={handleSendEvent}
                onReset={() => {
                  const runner = activeLang.executable ? activeLang : langConfigs.ts!;
                  const src = activeLang.executable ? activeCode : (codeByLang.ts ?? "");
                  void compileAndRun(src, runner);
                }}
              />
            </Suspense>
          ) : (
            <CanvasSkeleton />
          )}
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
                  className={`border-b-2 px-3 py-2.5 text-xs font-medium capitalize transition-colors ${activeTab === tab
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
                  className={`border-b-2 px-3 py-2.5 text-xs font-medium transition-colors ${activeTab === "child"
                      ? "border-amber-400 text-amber-300"
                      : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                >
                  Child
                </button>
              )}
            </div>

            <div className="flex items-center gap-3 pr-2">
              <label
                title="Highlight the active state definition in the code"
                className="flex cursor-pointer items-center gap-1 text-[11px] text-slate-400"
              >
                <input
                  type="checkbox"
                  checked={highlightActiveState}
                  onChange={(e) => setHighlightActiveState(e.target.checked)}
                  className="accent-blue-500"
                />
                Track
              </label>
              <label className="flex cursor-pointer items-center gap-1 text-[11px] text-slate-400">
                <input
                  type="checkbox"
                  checked={autoRun}
                  onChange={(e) => setAutoRun(e.target.checked)}
                  className="accent-blue-500"
                />
                Live
              </label>
            </div>
          </div>

          {/* Language Selector Bar (visible in Code tab) */}
          {activeTab === "code" && (
            <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#131720] px-2.5 py-1.5">
              <div className="flex items-center gap-1">
                {availableLanguages.map((lang) => {
                  const selected = lang.id === activeLangId;
                  return (
                    <button
                      key={lang.id}
                      type="button"
                      onClick={() => handleSelectLanguage(lang.id)}
                      className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-[11px] transition-colors ${selected
                          ? "bg-blue-600/25 text-blue-300 border border-blue-500/40 font-semibold"
                          : "text-slate-400 hover:bg-slate-800 hover:text-slate-200 border border-transparent"
                        }`}
                    >
                      <span>{lang.icon}</span>
                      <span>{lang.shortLabel}</span>
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                <span
                  className={`rounded px-1.5 py-0.5 ${activeLang.executable
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-slate-800 text-slate-400"
                    }`}
                >
                  {activeLang.executionWay}
                </span>
                {!activeLang.editable && (
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-400">
                    read-only
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="border-b border-rose-500/40 bg-rose-950/60 px-3 py-2 font-mono text-[11px] text-rose-200">
              {error}
            </div>
          )}

          {/* Tab Body */}
          <div
            className={`min-h-0 flex-1 ${activeTab === "code" ? "overflow-hidden" : "overflow-auto"
              }`}
          >
            {activeTab === "code" && (
              <CodeEditor
                code={activeCode}
                onChange={handleCodeChange}
                syntaxLanguage={activeLang.syntaxLanguage}
                langId={activeLang.id}
                editable={activeLang.editable}
                colorized={activeLang.colorized}
                highlightActiveState={highlightActiveState}
                currentState={currentState}
              />
            )}

            {activeTab === "state" && (
              <div className="space-y-3 p-3 text-xs">
                <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#12151e] px-3 py-2">
                  <span className="text-slate-400">Current State</span>
                  <span className="rounded-full border border-blue-500/30 bg-blue-500/15 px-2.5 py-0.5 font-mono font-semibold text-blue-300">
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
                  <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2.5 py-0.5 font-mono font-semibold text-amber-300">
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
          <div className="flex items-center justify-between gap-2 border-t border-slate-800 bg-[#1a1e29] px-3 py-2">
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={!activeLang.executable}
                onClick={() => void compileAndRun(activeCode, activeLang)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold text-white ${activeLang.executable
                    ? "bg-blue-600 hover:bg-blue-500"
                    : "cursor-not-allowed bg-slate-700 text-slate-400"
                  }`}
              >
                Visualize
              </button>
              <button
                type="button"
                onClick={() => {
                  const runner = activeLang.executable ? activeLang : langConfigs.ts!;
                  const src = activeLang.executable ? activeCode : (codeByLang.ts ?? "");
                  void compileAndRun(src, runner);
                }}
                className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                Reset
              </button>
            </div>
            <span className="truncate font-mono text-[10px] text-slate-400">
              {activeLang.footerComment}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
