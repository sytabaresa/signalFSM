import {
  SIZES_GENERATED_AT,
  SIZES_SCENARIOS,
  formatBytes,
  formatKB,
  getScenario,
  type SizeMetric,
} from "../lib/sizes";

export interface SizeValueProps {
  scenario: string;
  metric?: SizeMetric;
  format?: "bytes" | "kb";
  decimals?: number;
}

export function SizeValue({
  scenario,
  metric = "minifiedBytes",
  format = "bytes",
  decimals = 1,
}: SizeValueProps) {
  const bytes = getScenario(scenario)[metric];
  return <>{format === "kb" ? formatKB(bytes, decimals) : formatBytes(bytes)}</>;
}

export function SizesTable() {
  return (
    <div className="space-y-2">
      <table>
        <thead>
          <tr>
            <th align="left">Target / Scenario</th>
            <th align="right">Minified</th>
            <th align="right">Gzip</th>
            <th align="right">Brotli</th>
            <th align="left">Description</th>
          </tr>
        </thead>
        <tbody>
          {SIZES_SCENARIOS.map((s) => (
            <tr key={s.name}>
              <td>
                <code>{s.name}</code>
              </td>
              <td align="right">
                <strong>{formatBytes(s.minifiedBytes)}</strong>
              </td>
              <td align="right">
                <strong>{formatBytes(s.gzipBytes)}</strong>
              </td>
              <td align="right">{formatBytes(s.brotliBytes)}</td>
              <td>{s.description}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-fd-muted-foreground">
        Measured by <code>pnpm run size:report</code> (<code>sizes.json</code>,{" "}
        {SIZES_GENERATED_AT.slice(0, 10)}).
      </p>
    </div>
  );
}

