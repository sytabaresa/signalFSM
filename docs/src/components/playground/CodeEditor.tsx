"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createHighlighterCore, type HighlighterCore, type ThemedToken } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

let highlighterPromise: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [import("shiki/themes/github-dark.mjs")],
      langs: [
        import("shiki/langs/typescript.mjs"),
        import("shiki/langs/javascript.mjs"),
        import("shiki/langs/c.mjs"),
        import("shiki/langs/python.mjs"),
      ],
      engine: createJavaScriptRegexEngine(),
    });
  }
  return highlighterPromise;
}

/**
 * Locate the 0-based line range of the active state definition in TS/JS, C, or Python code.
 */
export function findActiveStateLines(
  code: string,
  stateName: string,
  langId: string,
): Set<number> {
  const result = new Set<number>();
  if (!stateName) return result;
  const lines = code.split("\n");
  const escaped = stateName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  let startLine = -1;

  if (langId === "c") {
    const upper = stateName.toUpperCase();
    const reC = new RegExp(`(?:STATE_${upper}\\b|\\.${escaped}\\b|case\\s+.*${upper})`);
    startLine = lines.findIndex((l) => reC.test(l));
  } else if (langId === "python") {
    const rePy = new RegExp(`(?:['"]${escaped}['"]\\s*:|\\bdef\\s+on_${escaped}\\b|\\b${escaped}\\s*=\\s*state\\()`);
    startLine = lines.findIndex((l) => rePy.test(l));
  } else {
    // TS / JS: e.g. `idle: state(`, `loading: invokeFn(`, `success: final()`
    const reJs = new RegExp(`^\\s*['"]?${escaped}['"]?\\s*:\\s*(?:state|final|invokeFn|invokeMachine|invoke)\\s*\\(`);
    startLine = lines.findIndex((l) => reJs.test(l));
  }

  if (startLine === -1) return result;

  // Track parenthesis / brace depth from startLine until the state block closes
  let depth = 0;
  let opened = false;
  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i]!;
    result.add(i);
    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (ch === "(" || ch === "{" || ch === "[") {
        depth++;
        opened = true;
      } else if (ch === ")" || ch === "}" || ch === "]") {
        depth--;
      }
    }
    if (opened && depth <= 0) break;
    if (!opened && i > startLine) break;
  }

  return result;
}

interface CodeEditorProps {
  code: string;
  onChange: (next: string) => void;
  syntaxLanguage: string;
  langId: string;
  editable: boolean;
  colorized: boolean;
  highlightActiveState: boolean;
  currentState: string;
}

export function CodeEditor({
  code,
  onChange,
  syntaxLanguage,
  langId,
  editable,
  colorized,
  highlightActiveState,
  currentState,
}: CodeEditorProps) {
  const [tokenLines, setTokenLines] = useState<ThemedToken[][] | null>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const activeLines = useMemo(() => {
    if (!highlightActiveState || !currentState) return new Set<number>();
    return findActiveStateLines(code, currentState, langId);
  }, [code, currentState, highlightActiveState, langId]);

  useEffect(() => {
    if (!colorized) {
      setTokenLines(null);
      return;
    }
    let cancelled = false;
    getHighlighter()
      .then((hl) => {
        if (cancelled) return;
        const loaded = hl.getLoadedLanguages();
        const targetLang = loaded.includes(syntaxLanguage) ? syntaxLanguage : "text";
        const res = hl.codeToTokens(code, {
          lang: targetLang as any,
          theme: "github-dark",
        });
        if (!cancelled) {
          setTokenLines(res.tokens);
        }
      })
      .catch(() => {
        if (!cancelled) setTokenLines(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, syntaxLanguage, colorized]);

  // Compute contiguous [startLine, lineCount] for the smooth sliding highlight band
  const activeBand = useMemo(() => {
    if (activeLines.size === 0) return null;
    const min = Math.min(...activeLines);
    const max = Math.max(...activeLines);
    return { start: min, count: max - min + 1 };
  }, [activeLines]);

  // Smoothly scroll highlighted line into view when currentState changes
  useEffect(() => {
    if (!highlightActiveState || activeLines.size === 0) return;
    const firstLine = Math.min(...activeLines);
    const lineHeight = 19.2; // 12px * 1.6
    const targetTop = Math.max(0, firstLine * lineHeight - 60);
    if (textareaRef.current) {
      textareaRef.current.scrollTo({ top: targetTop, behavior: "smooth" });
    }
    if (preRef.current) {
      preRef.current.scrollTo({ top: targetTop, behavior: "smooth" });
    }
  }, [currentState, highlightActiveState, activeLines]);

  const handleScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    if (preRef.current) {
      preRef.current.scrollTop = e.currentTarget.scrollTop;
      preRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
  };

  const rawLines = useMemo(() => code.split("\n"), [code]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0d1117] font-mono text-[12px] leading-[1.6]">
      {/* Highlighted Code Backdrop */}
      <pre
        ref={preRef}
        aria-hidden={editable}
        className={`relative m-0 h-full w-full overflow-auto py-3 ${
          editable ? "pointer-events-none select-none" : "select-text"
        }`}
        style={{ tabSize: 2 }}
      >
        {/* Smoothly sliding active-state highlight band */}
        <div
          aria-hidden="true"
          style={{
            transform: activeBand
              ? `translateY(${activeBand.start * 19.2}px)`
              : "translateY(0px)",
            height: activeBand ? `${activeBand.count * 19.2}px` : "0px",
            opacity: activeBand ? 1 : 0,
          }}
          className="pointer-events-none absolute left-0 right-0 top-3 z-0 bg-blue-500/18 shadow-[inset_2px_0_0_#60a5fa] transition-[transform,height,opacity] duration-300 ease-out"
        />
        <code className="relative z-10 block min-w-full">
          {(tokenLines ?? rawLines.map((l) => [{ content: l, color: "#e6edf3" } as ThemedToken])).map(
            (lineTokens, lineIdx) => {
              return (
                <div
                  key={lineIdx}
                  className="flex min-h-[19.2px] px-3"
                >
                  <span className="mr-3 inline-block w-7 shrink-0 select-none text-right text-[11px] text-slate-600">
                    {lineIdx + 1}
                  </span>
                  <span className="whitespace-pre">
                    {lineTokens.length === 0 ? (
                      "\n"
                    ) : (
                      lineTokens.map((tok, tIdx) => (
                        <span key={tIdx} style={{ color: tok.color }}>
                          {tok.content}
                        </span>
                      ))
                    )}
                  </span>
                </div>
              );
            },
          )}
        </code>
      </pre>

      {/* Transparent Editable Overlay */}
      {editable && (
        <textarea
          ref={textareaRef}
          value={code}
          onChange={(e) => onChange(e.target.value)}
          onScroll={handleScroll}
          spellCheck={false}
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          style={{
            tabSize: 2,
            paddingLeft: "calc(0.75rem + 1.75rem + 0.75rem)",
            paddingRight: "0.75rem",
            paddingTop: "0.75rem",
            paddingBottom: "0.75rem",
          }}
          className="absolute inset-0 block h-full w-full resize-none overflow-auto bg-transparent font-mono text-[12px] leading-[1.6] text-transparent caret-blue-400 selection:bg-blue-500/30 focus:outline-none"
        />
      )}
    </div>
  );
}
