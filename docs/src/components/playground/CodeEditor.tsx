"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import RawEditor from "react-simple-code-editor";
import { createHighlighterCore, type HighlighterCore, type ThemedToken } from "shiki/core";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";

const Editor = ((RawEditor as unknown as { default?: typeof RawEditor }).default ??
  RawEditor) as typeof RawEditor;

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
    const reJs = new RegExp(`^\\s*['"]?${escaped}['"]?\\s*:\\s*(?:state|final|invokeFn|invokeMachine|invoke)\\s*\\(`);
    startLine = lines.findIndex((l) => reJs.test(l));
  }

  if (startLine === -1) return result;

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
  const [highlighter, setHighlighter] = useState<HighlighterCore | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!colorized) return;
    let cancelled = false;
    getHighlighter()
      .then((hl) => {
        if (!cancelled) setHighlighter(hl);
      })
      .catch(() => {
        // fallback to uncolored text
      });
    return () => {
      cancelled = true;
    };
  }, [colorized]);

  const activeLines = useMemo(() => {
    if (!highlightActiveState || !currentState) return new Set<number>();
    return findActiveStateLines(code, currentState, langId);
  }, [code, currentState, highlightActiveState, langId]);

  const activeBand = useMemo(() => {
    if (activeLines.size === 0) return null;
    const min = Math.min(...activeLines);
    const max = Math.max(...activeLines);
    return { start: min, count: max - min + 1 };
  }, [activeLines]);

  useEffect(() => {
    if (!highlightActiveState || activeLines.size === 0 || !scrollRef.current) return;
    const firstLine = Math.min(...activeLines);
    const lineHeight = 19.2;
    const targetTop = Math.max(0, firstLine * lineHeight - 60);
    scrollRef.current.scrollTo({ top: targetTop, behavior: "smooth" });
  }, [currentState, highlightActiveState, activeLines]);

  const renderHighlighted = useCallback(
    (source: string): React.ReactNode => {
      if (!colorized || !highlighter) {
        return source;
      }
      try {
        const loaded = highlighter.getLoadedLanguages();
        const targetLang = loaded.includes(syntaxLanguage) ? syntaxLanguage : "text";
        const { tokens } = highlighter.codeToTokens(source, {
          lang: targetLang as any,
          theme: "github-dark",
        });

        return tokens.map((lineTokens: ThemedToken[], lineIdx: number) => (
          <React.Fragment key={lineIdx}>
            {lineTokens.map((tok, tIdx) => (
              <span key={tIdx} style={{ color: tok.color }}>
                {tok.content}
              </span>
            ))}
            {lineIdx < tokens.length - 1 ? "\n" : null}
          </React.Fragment>
        ));
      } catch {
        return source;
      }
    },
    [colorized, highlighter, syntaxLanguage],
  );

  const lineCount = useMemo(() => code.split("\n").length, [code]);

  return (
    <div
      ref={scrollRef}
      className="relative h-full w-full overflow-auto bg-[#0d1117] font-mono text-[12px] leading-[1.6] scrollbar-thin scrollbar-thumb-slate-700 scrollbar-track-transparent hover:scrollbar-thumb-slate-600"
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

      <div className="relative z-10 flex min-h-full min-w-max">
        {/* Line Numbers Gutter */}
        <div
          aria-hidden="true"
          className="sticky left-0 z-10 select-none bg-[#0d1117] py-3 pl-3 pr-2 text-right text-[11px] leading-[1.6] text-slate-600"
        >
          {Array.from({ length: lineCount }, (_, idx) => (
            <div key={idx} className="min-h-[19.2px]">
              {idx + 1}
            </div>
          ))}
        </div>

        {/* react-simple-code-editor (no line wrapping) */}
        <div className="min-w-max flex-1">
          <Editor
            value={code}
            onValueChange={(next) => {
              if (editable) onChange(next);
            }}
            highlight={renderHighlighted}
            readOnly={!editable}
            tabSize={2}
            insertSpaces={true}
            padding={{ top: 12, bottom: 12, left: 6, right: 24 }}
            textareaClassName="focus:outline-none !whitespace-pre !break-normal"
            preClassName="!whitespace-pre !break-normal"
            style={{
              fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
              fontSize: 12,
              lineHeight: 1.6,
              color: "#e6edf3",
              minHeight: "100%",
              whiteSpace: "pre",
              backgroundColor: "transparent",
            }}
          />
        </div>
      </div>
    </div>
  );
}
