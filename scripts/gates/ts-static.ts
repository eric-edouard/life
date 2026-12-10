// Each tool owns one inventory; no network, build, live data or automatic baseline rewrite.
import { relative } from "node:path";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { GateFinding } from "./findings-baseline";
import { checkFindingBaseline, runFindingGate } from "./findings-baseline";

type Diagnostic = {
  category: string;
  message: string;
  severity: string;
  location: { path?: string; start?: { line: number } };
};
const pathOf = (path: string) =>
  path.startsWith("/") ? relative(process.cwd(), path) : path;
function reportOf(command: string[]) {
  const result = execSyncResult(command);
  if (![0, 1].includes(result.code))
    throw new Error(`${command.join(" ")} (${result.code}): ${result.stderr}`);
  const report = JSON.parse(result.stdout);
  if (report.error) throw new Error(report.message);
  if (report.summary?.diagnosticsNotPrinted)
    throw new Error("Biome omitted diagnostics");
  for (const diagnostic of report.workspace_diagnostics ?? []) {
    // Native app directories have no npm manifest; manual TS entries are still analyzed.
    if (
      diagnostic.degrades_analysis &&
      diagnostic.kind !== "glob-matched-no-package-json"
    )
      throw new Error(`${diagnostic.path}:1: ${diagnostic.message}`);
  }
  return report;
}
export function biomeFindingsOf(report: {
  diagnostics: Diagnostic[];
}): GateFinding[] {
  return report.diagnostics
    .filter((d) => ["error", "warning", "fatal"].includes(d.severity))
    .map((d) => {
      const path = pathOf(d.location?.path ?? "biome.json");
      return {
        path,
        line: Math.max(1, d.location?.start?.line ?? 1),
        message: `${d.category}: ${d.message}`,
        key: d.category === "plugin" ? `${path}:${d.message}` : d.category,
      };
    });
}
export function readBiomeFindings() {
  return biomeFindingsOf(
    reportOf([
      "node_modules/.bin/biome",
      "check",
      "--reporter=json",
      "--max-diagnostics=none",
    ])
  );
}
export function readFallowFindings(): GateFinding[] {
  const report = reportOf([
    "node_modules/.bin/fallow",
    "dead-code",
    "--format",
    "json",
  ]);
  const findings: GateFinding[] = [];
  // All summary categories are consumed; a new tool category cannot silently bypass the gate.
  for (const [category, count] of Object.entries(report.summary)) {
    if (category === "total_issues" || !count) continue;
    const rows = report[category];
    if (!Array.isArray(rows))
      throw new Error(`Unmapped Fallow category ${category}`);
    for (const row of rows) {
      const path = pathOf(row.path ?? row.used_in?.[0]?.path ?? "package.json");
      const message = row.message ?? row.name ?? row.export_name ?? category;
      findings.push({
        path,
        line: row.line ?? row.used_in?.[0]?.line ?? 1,
        message: `${category}: ${message}`,
        key: `${path}:${category}:${row.rule_id ?? row.name ?? row.export_name ?? row.binary_name ?? ""}:${row.matched ?? ""}`,
      });
    }
  }
  const health = reportOf([
    "node_modules/.bin/fallow",
    "health",
    "--complexity",
    "--shallow-directories",
    "--file-scores",
    "--max-file-lines",
    "800",
    "--format",
    "json",
  ]);
  for (const row of health.findings)
    findings.push({
      path: pathOf(row.path),
      line: row.line,
      message: `health/${row.exceeded}: ${row.name}`,
      key: `${pathOf(row.path)}:health/${row.exceeded}:${row.name}`,
    });
  for (const row of health.shallow_directories.directories)
    findings.push({
      path: row.anchor_file,
      line: 1,
      message: `shallow directory ${row.path}`,
      key: `${row.path}:shallow-directory`,
    });
  return findings;
}
export function readDupeFindings(): GateFinding[] {
  const report = reportOf([
    "node_modules/.bin/fallow",
    "dupes",
    "--mode",
    "semantic",
    "--near",
    "--skip-local",
    "--no-fragments",
    "--format",
    "json",
  ]);
  return report.clone_groups.flatMap(
    (group: {
      fingerprint: string;
      instances: { file: string; start_line: number }[];
    }) =>
      group.instances.map((row) => ({
        path: row.file,
        line: row.start_line,
        message: `semantic clone ${group.fingerprint}`,
        key: `${row.file}:${group.fingerprint}`,
      }))
  );
}
export const TS_BASELINES = {
  biome: "scripts/gates/biome-baseline.json",
  fallow: "scripts/gates/fallow-baseline.json",
  dupes: "scripts/gates/fallow-dupes-baseline.json",
};
if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage: "Usage: bun scripts/gates/ts-static.ts <biome|fallow|dupes>",
  });
  runFindingGate(() => {
    const kind = positionals[0];
    if (kind === "biome")
      checkFindingBaseline(TS_BASELINES.biome, readBiomeFindings());
    else if (kind === "fallow")
      checkFindingBaseline(TS_BASELINES.fallow, readFallowFindings());
    else if (kind === "dupes")
      checkFindingBaseline(TS_BASELINES.dupes, readDupeFindings());
    else throw new Error("Expected biome, fallow or dupes");
  });
}
