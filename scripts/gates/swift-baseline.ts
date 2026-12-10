import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { git, gitOut } from "@life/server/src/core/git";
import { execSyncResult } from "../shared/script-cli";
import { existedAtOf, risesOf } from "./baselines";

export interface SwiftFinding {
  key: string;
  line: number;
  message: string;
  path: string;
}

export const swiftPath = (path: string) =>
  path.startsWith("/") ? relative(process.cwd(), path) : path;
const TEST_PATH = /(?:^|\/)(?:Tests|[^/]*Tests)(?:\/|\.swift$)/;
export const isSwiftTest = (path: string) => TEST_PATH.test(path);

export function swiftCommand(command: string[], accepted = [0]) {
  const result = execSyncResult(command);
  if (!accepted.includes(result.code)) {
    throw new Error(
      `${command[0]} failed (${result.code}): ${result.stderr.trim()}`
    );
  }
  return result.stdout;
}

export function swiftCounts(findings: SwiftFinding[], zeros: string[] = []) {
  const counts: Record<string, number> = Object.fromEntries(
    zeros.map((key) => [key, 0])
  );
  for (const finding of findings) {
    counts[finding.key] = (counts[finding.key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).toSorted(([a], [b]) => a.localeCompare(b))
  );
}

export function swiftBaselineProblems(
  baseline: Record<string, number>,
  actual: Record<string, number>
) {
  const problems: string[] = [];
  for (const key of new Set([
    ...Object.keys(baseline),
    ...Object.keys(actual),
  ])) {
    const allowed = baseline[key] ?? 0;
    const count = actual[key] ?? 0;
    if (!Number.isSafeInteger(allowed) || allowed < 0) {
      problems.push(`${key}: invalid baseline count`);
    } else if (count !== allowed) {
      problems.push(
        `${key}: ${count} findings, baseline ${allowed}; ${count > allowed ? "remove new findings" : "shrink the stale baseline"}`
      );
    }
    if (count === 0 && key in baseline && !(key in actual)) {
      problems.push(`${key}: remove stale baseline entry`);
    }
  }
  return problems;
}

export function checkSwiftBaseline(
  file: string,
  findings: SwiftFinding[],
  zeros: string[] = []
) {
  const baseline = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    number
  >;
  const base = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
  const old = git(".", ["show", `${base}:${file}`]);
  const actual = swiftCounts(findings, zeros);
  const problems = swiftBaselineProblems(baseline, actual);
  // The repo's one never-rise rule (baselines.ts): a moved file keeps its allowance.
  if (old.exitCode === 0) {
    problems.push(
      ...risesOf(
        JSON.parse(old.stdout.toString()),
        baseline,
        "baseline",
        existedAtOf(base, ".")
      )
    );
  }
  for (const key of zeros) {
    if (baseline[key] !== 0) {
      problems.push(`${key}: safety baseline must stay zero`);
    }
  }
  for (const finding of findings) {
    if ((actual[finding.key] ?? 0) > (baseline[finding.key] ?? 0)) {
      console.error(`${finding.path}:${finding.line}: ${finding.message}`);
    }
  }
  for (const problem of problems) {
    console.error(`${file}:1: ${problem}`);
  }
  if (problems.length) {
    process.exitCode = 1;
  } else {
    console.log(`${file}: exact baseline (${findings.length} findings)`);
  }
}

export function swiftGate(run: () => void) {
  try {
    run();
  } catch (error) {
    console.error(
      `scripts/gates/swift-baseline.ts:1: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}
