import * as core from "@signal-fsm/core";
import * as compat from "@signal-fsm/core/compat";
import * as debug from "@signal-fsm/core/debug";
import * as minimal from "@signal-fsm/minimal";
import * as signals from "@signal-fsm/signals";
import type { MachineDef, Service } from "@signal-fsm/core";

export interface EvalResult {
  service: Service<any> | null;
  machine: MachineDef | null;
  logs: string[];
  error: string | null;
}

/**
 * Lightweight, synchronous TypeScript-to-JavaScript stripper for browser
 * playground snippets. Handles imports, exports, interface/type blocks,
 * generic call arguments, parameter type annotations, and `as` assertions.
 */
export function stripTypeScript(source: string): string {
  let code = source;

  // 1. Remove import statements (single and multi-line)
  code = code.replace(
    /^\s*import\s+(?:type\s+)?[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*$/gm,
    "",
  );
  code = code.replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, "");

  // 2. Remove `interface Name { ... }` blocks (balanced braces)
  code = stripInterfaceBlocks(code);

  // 3. Remove `type Name = ...;` statements
  code = code.replace(/^\s*(?:export\s+)?type\s+[A-Za-z_$][\w$]*(?:<[^>]*>)?\s*=\s*[\s\S]*?;\s*$/gm, "");

  // 4. Strip `export default ` / `export `
  code = code.replace(/^\s*export\s+default\s+/gm, "return ");
  code = code.replace(/^\s*export\s+(?=(?:const|let|var|function|async\s+function)\b)/gm, "");

  // 5. Strip generic type arguments on known calls like createMachine<Ctx>(, signal<number>(
  code = code.replace(
    /\b(createMachine|signal|computed|interpret|reduce|guard|action|output|transduce|invokeFn|invokeMachine|withHistory)<[^()\n]+>\s*\(/g,
    "$1(",
  );

  // 6. Strip `as Type` assertions (including unions/intersections and array types)
  code = code.replace(
    /\s+as\s+(?:const|[A-Za-z_$][\w$.]*(?:<[^;\n,)]+>)?(?:\[\])?(?:\s*[|&]\s*[A-Za-z_$][\w$.]*(?:<[^;\n,)]+>)?(?:\[\])?)*)/g,
    "",
  );

  // 7. Strip parameter type annotations inside arrow/function parameter lists
  code = stripParamTypes(code);

  return code;
}

function stripInterfaceBlocks(code: string): string {
  const re = /(?:^|\n)\s*(?:export\s+)?interface\s+[A-Za-z_$][\w$]*(?:<[^>]*>)?(?:\s+extends\s+[^{]+)?\s*\{/g;
  let result = "";
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = re.exec(code)) !== null) {
    result += code.slice(lastIndex, match.index);
    let depth = 1;
    let i = re.lastIndex;
    while (i < code.length && depth > 0) {
      if (code[i] === "{") depth++;
      else if (code[i] === "}") depth--;
      i++;
    }
    lastIndex = i;
    re.lastIndex = i;
  }

  return result + code.slice(lastIndex);
}

function stripParamTypes(code: string): string {
  // Match arrow / function parameter lists: `(a: Type, b?: Type) =>` or `(a: Type): Ret =>`
  return code.replace(
    /\(([^()\n]{1,220})\)\s*(?::\s*[A-Za-z_$][\w$.<>[\]|&\s]*?)?\s*=>/g,
    (_full, params: string) => {
      // Skip if it doesn't look like typed params
      if (!params.includes(":")) return _full;
      const cleaned = splitTopLevel(params, ",")
        .map((part) => {
          const idx = findTopLevelColon(part);
          if (idx === -1) return part;
          const before = part.slice(0, idx).replace(/\?$/, "");
          const after = part.slice(idx + 1);
          const eqIdx = findTopLevelEquals(after);
          if (eqIdx !== -1) {
            return `${before} =${after.slice(eqIdx + 1)}`;
          }
          return before;
        })
        .join(", ");
      return `(${cleaned}) =>`;
    },
  );
}

function splitTopLevel(str: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") depth++;
    else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") depth = Math.max(0, depth - 1);
    else if (ch === sep && depth === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

function findTopLevelColon(str: string): number {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") depth++;
    else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") depth = Math.max(0, depth - 1);
    else if (ch === ":" && depth === 0) return i;
  }
  return -1;
}

function findTopLevelEquals(str: string): number {
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") depth++;
    else if (ch === ")" || ch === "}" || ch === "]" || ch === ">") depth = Math.max(0, depth - 1);
    else if (ch === "=" && str[i + 1] !== ">" && depth === 0) return i;
  }
  return -1;
}

export function evaluateMachineCode(source: string): EvalResult {
  const logs: string[] = [];
  let lastMachine: MachineDef | null = null;
  let lastService: Service<any> | null = null;

  const trackedCreateMachine = (...args: any[]) => {
    const m = (compat.createMachine as any)(...args);
    lastMachine = m;
    return m;
  };

  const trackedInterpret: typeof signals.interpret = (...args: any[]) => {
    const s = (signals.interpret as any)(...args);
    lastService = s;
    return s;
  };

  const trackedInterpretMinimal: typeof minimal.interpret = (...args: any[]) => {
    const s = (minimal.interpret as any)(...args);
    lastService = s;
    return s;
  };

  const mockConsole = {
    log: (...args: unknown[]) => {
      logs.push(args.map(formatLogArg).join(" "));
    },
    warn: (...args: unknown[]) => {
      logs.push(`[warn] ${args.map(formatLogArg).join(" ")}`);
    },
    error: (...args: unknown[]) => {
      logs.push(`[error] ${args.map(formatLogArg).join(" ")}`);
    },
  };

  try {
    const js = stripTypeScript(source);

    const scope: Record<string, unknown> = {
      ...core,
      ...signals,
      ...compat,
      ...debug,
      interpretMinimal: trackedInterpretMinimal,
      createMachine: trackedCreateMachine,
      interpret: trackedInterpret,
      console: mockConsole,
    };

    const keys = Object.keys(scope);
    const values = Object.values(scope);
    const fn = new Function(...keys, `"use strict";\n${js}`);
    const returned = fn(...values);

    if (!lastService && returned && typeof returned === "object" && "send" in returned && "current" in returned) {
      lastService = returned as Service<any>;
    }
    if (!lastMachine && returned && typeof returned === "object" && "states" in returned && "initial" in returned) {
      lastMachine = returned as MachineDef;
    }

    if (!lastService && lastMachine) {
      lastService = signals.interpret(lastMachine);
    }

    if (!lastService) {
      return {
        service: null,
        machine: lastMachine,
        logs,
        error: "No machine or service was created. Call createMachine(...) or interpret(...).",
      };
    }

    return {
      service: lastService,
      machine: lastService.machine ?? lastMachine,
      logs,
      error: null,
    };
  } catch (err) {
    return {
      service: null,
      machine: null,
      logs,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}
