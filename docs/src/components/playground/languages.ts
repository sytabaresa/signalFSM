import type { EvalResult } from "./transpile";

export type ExecutionWay = "function" | "wasm" | "api" | "none";

export interface LanguageConfig {
  id: string;
  label: string;
  shortLabel: string;
  icon: string;
  syntaxLanguage: string;
  executable: boolean;
  editable: boolean;
  colorized: boolean;
  executionWay: ExecutionWay;
  footerComment: string;
  executor?: (code: string) => Promise<EvalResult> | EvalResult;
}

export const DEFAULT_LANGUAGES: Record<string, LanguageConfig> = {
  ts: {
    id: "ts",
    label: "TypeScript",
    shortLabel: "TS",
    icon: "TS",
    syntaxLanguage: "typescript",
    executable: true,
    editable: true,
    colorized: true,
    executionWay: "function",
    footerComment: "@signal-fsm/core · browser runtime (Sucrase)",
  },
  js: {
    id: "js",
    label: "JavaScript",
    shortLabel: "JS",
    icon: "JS",
    syntaxLanguage: "javascript",
    executable: true,
    editable: true,
    colorized: true,
    executionWay: "function",
    footerComment: "@signal-fsm/core · browser runtime",
  },
  c: {
    id: "c",
    label: "C99",
    shortLabel: "C",
    icon: "C",
    syntaxLanguage: "c",
    executable: false,
    editable: false,
    colorized: true,
    executionWay: "wasm",
    footerComment: "C99 target (0 malloc) · Wasm executor coming soon",
  },
  python: {
    id: "python",
    label: "MicroPython",
    shortLabel: "PY",
    icon: "🐍",
    syntaxLanguage: "python",
    executable: false,
    editable: false,
    colorized: true,
    executionWay: "wasm",
    footerComment: "MicroPython target (__slots__) · Wasm executor coming soon",
  },
};

export function resolveLanguageConfigs(
  overrides?: Record<string, Partial<LanguageConfig>>,
): Record<string, LanguageConfig> {
  const result: Record<string, LanguageConfig> = {};
  for (const [id, cfg] of Object.entries(DEFAULT_LANGUAGES)) {
    result[id] = overrides?.[id] ? { ...cfg, ...overrides[id], id } : { ...cfg };
  }
  if (overrides) {
    for (const [id, partial] of Object.entries(overrides)) {
      if (!result[id]) {
        result[id] = {
          id,
          label: partial.label ?? id.toUpperCase(),
          shortLabel: partial.shortLabel ?? id.slice(0, 3).toUpperCase(),
          icon: partial.icon ?? id.slice(0, 2).toUpperCase(),
          syntaxLanguage: partial.syntaxLanguage ?? id,
          executable: partial.executable ?? false,
          editable: partial.editable ?? false,
          colorized: partial.colorized ?? true,
          executionWay: partial.executionWay ?? "none",
          footerComment: partial.footerComment ?? `${id} · read-only`,
          executor: partial.executor,
        };
      }
    }
  }
  return result;
}

