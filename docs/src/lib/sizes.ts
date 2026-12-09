import sizesData from "../../../sizes.json";

export type SizeMetric = "minifiedBytes" | "gzipBytes" | "brotliBytes";

export interface SizeScenario {
  name: string;
  description: string;
  external: string[];
  minifiedBytes: number;
  gzipBytes: number;
  brotliBytes: number;
}

export const SIZES_GENERATED_AT: string = sizesData.generatedAt;
export const SIZES_SCENARIOS: readonly SizeScenario[] = sizesData.scenarios;

const SCENARIO_MAP = new Map<string, SizeScenario>(
  SIZES_SCENARIOS.map((scenario) => [scenario.name, scenario]),
);

export function getScenario(name: string): SizeScenario {
  const scenario = SCENARIO_MAP.get(name);
  if (!scenario) {
    throw new Error(`Unknown size scenario in sizes.json: "${name}"`);
  }
  return scenario;
}

export function formatBytes(bytes: number): string {
  return `${bytes.toLocaleString("en-US")} B`;
}

export function formatKB(bytes: number, decimals = 1): string {
  return `${(bytes / 1000).toFixed(decimals)} kB`;
}

