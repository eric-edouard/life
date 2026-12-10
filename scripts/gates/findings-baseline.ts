import { readFileSync } from "node:fs";
import { git, gitOut } from "@life/server/src/core/git";
import { existedAtOf, risesOf } from "./baselines";

const MAX_CANDIDATES = 5;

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

/** Only changed files in a rising bucket, bounded per rule; a count alone cannot identify which old finding is new. */
export const risingFindingsOf = (
  findings: GateFinding[],
  baseline: Record<string, number>,
  changed: Set<string>,
  limit = MAX_CANDIDATES
): GateFinding[] => {
  const actual = findingCountsOf(findings);
  const printed = new Map<string, number>();
  return findings.filter((finding) => {
    if (
      !changed.has(finding.path) ||
      (actual[finding.key] ?? 0) <= (baseline[finding.key] ?? 0)
    ) {
      return false;
    }
    const count = printed.get(finding.key) ?? 0;
    printed.set(finding.key, count + 1);
    return count < limit;
  });
};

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
  const changed = new Set([
    ...gitOut(".", ["diff", "--name-only", "--relative", base]).split("\n"),
    ...gitOut(".", ["ls-files", "--others", "--exclude-standard"]).split("\n"),
  ]);
  for (const finding of risingFindingsOf(findings, baseline, changed)) {
    console.error(
      `${finding.path}:${finding.line}: ${finding.message.replace(/\s*\n\s*/g, " ")}`
    );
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
