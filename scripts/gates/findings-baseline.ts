import { existsSync, readFileSync } from "node:fs";
import { git, gitOut } from "@life/server/src/core/git";
import { existedAtOf, risesOf, withoutNewSwiftRules } from "./baselines";

const SOURCE_PATTERN = /\s*\n\s*/gu;

const MAX_CANDIDATES = 5;

export interface GateFinding {
  key: string;
  line: number;
  message: string;
  path: string;
}

export const findingCountsOf = (
  findings: GateFinding[],
  zeros: string[] = []
): Record<string, number> => {
  const counts: Record<string, number> = Object.fromEntries(
    zeros.map((key: string): [string, number] => [key, 0])
  );
  for (const finding of findings) {
    counts[finding.key] = (counts[finding.key] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(counts).toSorted(
      ([a]: [string, number], [b]: [string, number]): number =>
        a.localeCompare(b)
    )
  );
};

export const baselineProblemsOf = (
  baseline: Record<string, number>,
  actual: Record<string, number>
): string[] => {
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
};

/** Only changed files in a rising bucket, bounded per rule; a count alone cannot identify which old finding is new. */
export const risingFindingsOf = (
  findings: GateFinding[],
  baseline: Record<string, number>,
  changed: Set<string>,
  limit: number = MAX_CANDIDATES
): GateFinding[] => {
  const actual = findingCountsOf(findings);
  const printed = new Map<string, number>();
  return findings.filter((finding: GateFinding): boolean => {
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

export const checkFindingBaseline = (
  file: string,
  findings: GateFinding[],
  zeros: string[] = [],
  prefixes?: string[]
): void => {
  const inventory = JSON.parse(readFileSync(file, "utf8")) as Record<
    string,
    number
  >;
  const baseline = prefixes
    ? Object.fromEntries(
        Object.entries(inventory).filter(([key]: [string, number]): boolean =>
          prefixes.some((prefix: string): boolean => key.startsWith(prefix))
        )
      )
    : inventory;
  const base = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
  const old = git(".", ["show", `${base}:${file}`]);
  const actual = findingCountsOf(findings, zeros);
  const problems = baselineProblemsOf(baseline, actual);
  // The repo's one never-rise rule (baselines.ts): a moved file keeps its allowance.
  if (old.exitCode === 0) {
    const existedAtBase = existedAtOf(base, ".");
    problems.push(
      ...risesOf(
        JSON.parse(old.stdout.toString()),
        withoutNewSwiftRules(file, inventory, existedAtBase, existsSync),
        "baseline",
        existedAtBase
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
      `${finding.path}:${finding.line}: ${finding.message.replace(SOURCE_PATTERN, " ")}`
    );
  }
  for (const problem of problems) {
    console.error(`${file}:1: ${problem}`);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  } else {
    console.log(`${file}: exact baseline (${findings.length} findings)`);
  }
};

export const runFindingGate = (run: () => void): void => {
  try {
    run();
  } catch (error) {
    console.error(
      `scripts/gates/findings-baseline.ts:1: ${error instanceof Error ? error.message : String(error)}`
    );
    process.exitCode = 1;
  }
};
