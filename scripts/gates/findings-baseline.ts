import { readFileSync } from "node:fs";
import { git, gitOut } from "@life/server/src/core/git";
import { existedAtOf, risesOf } from "./baselines";

export interface GateFinding {
  key: string;
  line: number;
  message: string;
  path: string;
}

export function findingCountsOf(findings: GateFinding[], zeros: string[] = []) {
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

export function baselineProblemsOf(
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

export function checkFindingBaseline(
  file: string,
  findings: GateFinding[],
  zeros: string[] = []
) {
  const baseline = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    number
  >;
  const base = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
  const old = git(".", ["show", `${base}:${file}`]);
  const actual = findingCountsOf(findings, zeros);
  const problems = baselineProblemsOf(baseline, actual);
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
      console.error(
        `${finding.path}:${finding.line}: ${finding.message.replace(/\s*\n\s*/g, " ")}`
      );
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

export function runFindingGate(run: () => void) {
  try {
    run();
  } catch (error) {
    console.error(
      `scripts/gates/findings-baseline.ts:1: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
}
