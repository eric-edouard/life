// Each tool owns one inventory; no network, build, live data or automatic baseline rewrite.

import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { gitOut } from "@life/server/src/core/git";
import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { GateFinding } from "./findings-baseline";
import {
  checkFindingBaseline,
  findingCountsOf,
  runFindingGate,
} from "./findings-baseline";

type Diagnostic = {
  category: string;
  message: string;
  severity: string;
  location?: { path?: string; start?: { line: number } };
};
const pathOf = (path: string): string =>
  path.startsWith("/") ? relative(process.cwd(), path) : path;
const reportOf = (command: string[], cwd?: string) => {
  const result = execSyncResult(command, { cwd });
  if (![0, 1].includes(result.code)) {
    throw new Error(`${command.join(" ")} (${result.code}): ${result.stderr}`);
  }
  const report = JSON.parse(result.stdout);
  if (report.error) {
    throw new Error(report.message);
  }
  if (report.summary?.diagnosticsNotPrinted) {
    throw new Error("Biome omitted diagnostics");
  }
  for (const diagnostic of report.workspace_diagnostics ?? []) {
    // Native app directories have no npm manifest; manual TS entries are still analyzed.
    if (
      diagnostic.degrades_analysis &&
      diagnostic.kind !== "glob-matched-no-package-json"
    ) {
      throw new Error(`${diagnostic.path}:1: ${diagnostic.message}`);
    }
  }
  return report;
};
const biomeFindingsOf = (report: {
  diagnostics: Diagnostic[];
}): GateFinding[] =>
  report.diagnostics
    .filter((d: Diagnostic): boolean =>
      ["error", "warning", "fatal"].includes(d.severity)
    )
    .map(
      (
        d: Diagnostic
      ): { path: string; line: number; message: string; key: string } => {
        const path = pathOf(d.location?.path ?? "biome.json");
        return {
          path,
          line: Math.max(1, d.location?.start?.line ?? 1),
          message: `${d.category}: ${d.message}`,
          key: d.category === "plugin" ? `${path}:${d.message}` : d.category,
        };
      }
    );
const readBiomeFindings = (paths: string[] = [], cwd?: string): GateFinding[] =>
  biomeFindingsOf(
    reportOf(
      [
        resolve("node_modules/.bin/biome"),
        "check",
        "--reporter=json",
        "--max-diagnostics=none",
        ...paths,
      ],
      cwd
    )
  );
/** A scoped lint cannot spend a whole-repo allowance: each rule stays at or below its base-file count. */
const scopedBiomeProblemsOf = (
  before: GateFinding[],
  after: GateFinding[]
): string[] => {
  const previous = findingCountsOf(before);
  return Object.entries(findingCountsOf(after)).flatMap(
    ([key, count]: [string, number]): string[] =>
      count > (previous[key] ?? 0)
        ? [
            `${key}: ${count} findings, base files ${previous[key] ?? 0}; remove new findings`,
          ]
        : []
  );
};

const isPresent = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
const presentPathsOf = async (
  paths: string[],
  snapshot: string
): Promise<string[]> => {
  const statuses = await Promise.all(
    paths.map(
      async (path: string): Promise<{ path: string; isPresent: boolean }> => ({
        path,
        isPresent: await isPresent(join(snapshot, path)),
      })
    )
  );
  return statuses
    .filter(
      (status: { path: string; isPresent: boolean }): boolean =>
        status.isPresent
    )
    .map((status: { path: string; isPresent: boolean }): string => status.path);
};

const exportBiomeBase = async (
  base: string,
  staging: string
): Promise<void> => {
  const archive = `${staging}.tar`;
  try {
    for (const command of [
      ["git", "archive", "--format=tar", "--output", archive, base],
      ["tar", "-xf", archive, "-C", staging],
    ]) {
      const result = execSyncResult(command);
      if (result.code !== 0) {
        throw new Error(result.stderr);
      }
    }
  } finally {
    await rm(archive, { force: true });
  }
};

const configureBiomeBase = async (staging: string): Promise<void> => {
  await symlink(resolve("node_modules"), join(staging, "node_modules"), "dir");
  const file = join(staging, "biome.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.vcs = { ...config.vcs, enabled: false };
  await writeFile(file, JSON.stringify(config));
};

const publishBiomeBase = async (
  base: string,
  staging: string,
  snapshot: string
): Promise<void> => {
  await exportBiomeBase(base, staging);
  await configureBiomeBase(staging);
  try {
    await rename(staging, snapshot);
  } catch (error) {
    if (!(await isPresent(snapshot))) {
      throw error;
    }
  }
};

const readBiomeBaseSnapshot = async (base: string): Promise<string> => {
  // Immutable source snapshot, using this checkout's pinned tools; never edit the builder's files.
  const snapshots = resolve(".build/biome-base");
  const snapshot = join(snapshots, base);
  if (await isPresent(snapshot)) {
    return snapshot;
  }
  await mkdir(snapshots, { recursive: true });
  const staging = await mkdtemp(join(snapshots, "building-"));
  try {
    await publishBiomeBase(base, staging, snapshot);
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
  return snapshot;
};

const reportScopedBiome = (problems: string[], count: number): void => {
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  } else {
    process.stdout.write(
      `Scoped Biome: ${count} files, no rising findings (full inventory checked on landing)\n`
    );
  }
};

const checkScopedBiome = async (paths: string[]): Promise<void> => {
  const current = await presentPathsOf(paths, process.cwd());
  const findings = current.length > 0 ? readBiomeFindings(current) : [];
  const base = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
  if (!base) {
    throw new Error(
      "Scoped Biome needs a comparison base; run the whole check"
    );
  }
  const snapshot = await readBiomeBaseSnapshot(base);
  const previous = await presentPathsOf(paths, snapshot);
  const known = new Set(current.concat(previous));
  if (paths.some((path) => !known.has(path))) {
    throw new Error("Scoped Biome path exists in neither tree");
  }
  const before =
    previous.length > 0 ? readBiomeFindings(previous, snapshot) : [];
  reportScopedBiome(scopedBiomeProblemsOf(before, findings), paths.length);
};

/** A row of Fallow's JSON report. */
type DeadCodeRow = ReturnType<typeof JSON.parse>;
const deadCodeFindingOf = (category: string, row: DeadCodeRow): GateFinding => {
  const path = pathOf(row.path ?? row.used_in?.[0]?.path ?? "package.json");
  const message = row.message ?? row.name ?? row.export_name ?? category;
  return {
    path,
    line: row.line ?? row.used_in?.[0]?.line ?? 1,
    message: `${category}: ${message}`,
    key: `${path}:${category}:${row.rule_id ?? row.name ?? row.export_name ?? row.binary_name ?? ""}:${row.matched ?? ""}`,
  };
};
const deadCodeFindings = (): GateFinding[] => {
  const report = reportOf([
    "node_modules/.bin/fallow",
    "dead-code",
    "--format",
    "json",
  ]);
  // All summary categories are consumed; a new tool category cannot silently bypass the gate.
  return Object.entries(report.summary).flatMap(([category, count]) => {
    if (category === "total_issues" || count === 0) {
      return [];
    }
    const rows = report[category];
    if (!Array.isArray(rows)) {
      throw new Error(`Unmapped Fallow category ${category}`);
    }
    return rows.map((row) => deadCodeFindingOf(category, row));
  });
};
const healthFindings = (): GateFinding[] => {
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
  const findings: GateFinding[] = [];
  for (const row of health.findings) {
    findings.push({
      path: pathOf(row.path),
      line: row.line,
      message: `health/${row.exceeded}: ${row.name}`,
      key: `${pathOf(row.path)}:health/${row.exceeded}:${row.name}`,
    });
  }
  for (const row of health.shallow_directories.directories) {
    findings.push({
      path: row.anchor_file,
      line: 1,
      message: `shallow directory ${row.path}`,
      key: `${row.path}:shallow-directory`,
    });
  }
  return findings;
};
interface SuppressionFile {
  path: string;
  suppressions: { line?: number; kind?: string }[];
}
/** Every `fallow-ignore` marker is a finding, so the shrinking baseline ratchets them. */
const suppressionFindingsOf = (files: SuppressionFile[]): GateFinding[] =>
  files.flatMap((file) =>
    file.suppressions.map((marker) => ({
      path: pathOf(file.path),
      line: marker.line ?? 1,
      message: `fallow-ignore ${marker.kind ?? "all"}: fix the finding instead`,
      key: `${pathOf(file.path)}:suppression:${marker.kind ?? "all"}`,
    }))
  );
const readFallowFindings = (): GateFinding[] => [
  ...deadCodeFindings(),
  ...healthFindings(),
  ...suppressionFindingsOf(
    reportOf(["node_modules/.bin/fallow", "suppressions", "--format", "json"])
      .files
  ),
];
/** Rule-pack findings have their own shrinking inventory: it is where a new rule's legacy sites are listed. */
const checkFallowBaselines = (findings: GateFinding[]): void => {
  const isPolicy = (f: GateFinding): boolean =>
    f.key.includes(":policy_violations:");
  checkFindingBaseline(
    TS_BASELINES.fallow,
    findings.filter((f) => !isPolicy(f))
  );
  checkFindingBaseline(TS_BASELINES.fallowPolicy, findings.filter(isPolicy));
};
const readDupeFindings = (): GateFinding[] => {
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
    }): { path: string; line: number; message: string; key: string }[] =>
      group.instances.map(
        (
          row: (typeof group.instances)[number]
        ): { path: string; line: number; message: string; key: string } => ({
          path: row.file,
          line: row.start_line,
          message: `semantic clone ${group.fingerprint}`,
          key: `${row.file}:${group.fingerprint}`,
        })
      )
  );
};
const TS_BASELINES = {
  biome: "scripts/gates/biome-baseline.json",
  fallow: "scripts/gates/fallow-baseline.json",
  dupes: "scripts/gates/fallow-dupes-baseline.json",
  fallowPolicy: "scripts/gates/fallow-policy-baseline.json",
};
if (import.meta.main) {
  const { positionals } = parseScriptArgs({
    allowPositionals: true,
    usage: "Usage: bun scripts/gates/ts-static.ts <biome|fallow|dupes>",
  });
  try {
    if (positionals[0] === "biome" && positionals.length > 1) {
      await checkScopedBiome(positionals.slice(1));
    } else {
      runFindingGate((): void => {
        const kind = positionals[0];
        if (kind === "biome") {
          checkFindingBaseline(TS_BASELINES.biome, readBiomeFindings());
        } else if (kind === "fallow") {
          checkFallowBaselines(readFallowFindings());
        } else if (kind === "dupes") {
          checkFindingBaseline(TS_BASELINES.dupes, readDupeFindings());
        } else {
          throw new Error("Expected biome, fallow or dupes");
        }
      });
    }
  } catch (error) {
    runFindingGate((): never => {
      throw error;
    });
  }
}

export {
  biomeFindingsOf,
  readBiomeFindings,
  readDupeFindings,
  readFallowFindings,
  scopedBiomeProblemsOf,
  suppressionFindingsOf,
  TS_BASELINES,
};
