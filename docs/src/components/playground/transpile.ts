import { transform } from "sucrase";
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
  dispose?: () => void;
}

function formatLogArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

export function evaluateMachineCode(
  source: string,
  lang: "ts" | "js" | string = "ts",
): EvalResult {
  const logs: string[] = [];
  let lastMachine: MachineDef | null = null;
  let lastService: Service<any> | null = null;

  const trackedCreateMachine = (...args: any[]) => {
    const m = (compat.createMachine as any)(...args);
    lastMachine = m;
    return m;
  };

  const trackedInterpret = (...args: any[]) => {
    const s = (signals.interpret as any)(...args);
    lastService = s;
    return s;
  };

  const trackedInterpretMinimal = (...args: any[]) => {
    const s = (minimal.interpret as any)(...args);
    lastService = s;
    return s;
  };

  const userDisposables: Array<() => void> = [];
  const trackedEffect: typeof signals.effect = (fn) => {
    const stop = signals.effect(fn);
    userDisposables.push(stop);
    return stop;
  };

  const modules: Record<string, Record<string, unknown>> = {
    "@signal-fsm/core": {
      ...core,
      createMachine: trackedCreateMachine,
    },
    "@signal-fsm/core/compat": {
      ...compat,
      createMachine: trackedCreateMachine,
    },
    "@signal-fsm/core/debug": {
      ...debug,
    },
    "@signal-fsm/signals": {
      ...signals,
      interpret: trackedInterpret,
      effect: trackedEffect,
    },
    "@signal-fsm/minimal": {
      ...minimal,
      createMachine: trackedCreateMachine,
      interpret: trackedInterpretMinimal,
    },
  };

  const require = (id: string) => {
    const mod = modules[id];
    if (!mod) {
      throw new Error(`Module "${id}" is not available in the browser playground.`);
    }
    return mod;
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
    const { code } = transform(source, {
      transforms: lang === "js" ? ["imports"] : ["typescript", "imports"],
    });

    const exports: Record<string, unknown> = {};
    const module = { exports };

    const fn = new Function("require", "exports", "module", "console", `"use strict";\n${code}`);
    fn(require, exports, module, mockConsole);

    const exported = module.exports?.default ?? exports.default;
    if (!lastService && exported && typeof exported === "object" && "send" in exported && "current" in exported) {
      lastService = exported as Service<any>;
    }
    if (!lastMachine && exported && typeof exported === "object" && "states" in exported && "initial" in exported) {
      lastMachine = exported as MachineDef;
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
      dispose: () => {
        for (const stop of userDisposables) {
          try {
            stop();
          } catch {
            // ignore
          }
        }
      },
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
