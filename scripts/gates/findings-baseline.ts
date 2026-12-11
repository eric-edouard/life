import { existsSync, readFileSync } from "node:fs";
import { git, gitOut } from "@life/server/src/core/git";
import { existedAtOf, risesOf, withoutNewSwiftRules } from "./baselines";

const SOURCE_PATTERN = /\s*\n\s*/gu;
const MAX_CANDIDATES = 5;
const SHRINK_ENV = "SHRINK_BASELINES";

const shrinkEntryOf = (
  inventory: Record<string, number>,
  actual: Record<string, number>,
  zeros: string[],
  prefixes?: string[]
): { next: Record<string, number>; shrunk: number } => {
  const zeroSet = new Set(zeros);
  const isInScope = (key: string): boolean =>
    !prefixes ||
    prefixes.some((prefix: string): boolean => key.startsWith(prefix));
  let shrunk = 0;
  const entries = Object.entries(inventory)
    .flatMap(([key, allowed]: [string, number]): [string, number][] => {
      const count = actual[key] ?? 0;
      if (!isInScope(key) || count >= allowed) {
        return [[key, allowed]];
      }
      shrunk += 1;
      return count > 0 || zeroSet.has(key) ? [[key, count]] : [];
    })
    .toSorted(([a]: [string, number], [b]: [string, number]): number =>
      a.localeCompare(b)
    );
  return { next: Object.fromEntries(entries), shrunk };
};

const writeShrunkBaseline = (
  file: string,
  next: Record<string, number>,
  shrunk: number
): void => {
  Bun.write(file, `${JSON.stringify(next, undefined, 2)}\n`).then(
    (): void => {
      process.stdout.write(
        `${file}: shrank ${shrunk} stale baseline entries\n`
      );
    },
    (error: unknown): void => {
      const msg = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `${file}:1: failed to write shrunk baseline: ${msg}\n`
      );
      process.exitCode = 1;
    }
  );
};

const maybeShrinkInventory = (opts: {
  actual: Record<string, number>;
  file: string;
  inventory: Record<string, number>;
  prefixes?: string[];
  zeros: string[];
}): Record<string, number> => {
  if (Bun.env[SHRINK_ENV] !== "1") {
    return opts.inventory;
  }
  const { next, shrunk } = shrinkEntryOf(
    opts.inventory,
    opts.actual,
    opts.zeros,
    opts.prefixes
  );
  if (shrunk > 0) {
    writeShrunkBaseline(opts.file, next, shrunk);
  }
  return next;
};

const hintShrinkIfStale = (problems: string[]): void => {
  if (
    problems.some(
      (problem: string): boolean =>
        problem.includes("shrink the stale baseline") ||
        problem.includes("remove stale baseline entry")
    )
  ) {
    process.stderr.write(
      "Run: bun scripts/gates/shrink-baselines.ts (shrinks stale counts downward only)\n"
    );
  }
};

export interface GateFinding {
  key: string;
  line: number;
  message: string;
  path: string;
}

export const shrinkBaselineOf = (
  inventory: Record<string, number>,
  actual: Record<string, number>,
  zeros: string[] = [],
  prefixes?: string[]
): { next: Record<string, number>; shrunk: number } =>
  shrinkEntryOf(inventory, actual, zeros, prefixes);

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
  const actual = findingCountsOf(findings, zeros);
  const inventory = maybeShrinkInventory({
    actual,
    file,
    inventory: JSON.parse(readFileSync(file, "utf8")) as Record<string, number>,
    prefixes,
    zeros,
  });
  const baseline = prefixes
    ? Object.fromEntries(
        Object.entries(inventory).filter(([key]: [string, number]): boolean =>
          prefixes.some((prefix: string): boolean => key.startsWith(prefix))
        )
      )
    : inventory;
  const base = gitOut(".", ["merge-base", "origin/main", "HEAD"]);
  const old = git(".", ["show", `${base}:${file}`]);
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
    hintShrinkIfStale(problems);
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
