import { existsSync, readFileSync } from "node:fs";

import { git, gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

import {
  baseInventoryOf,
  existedAtOf,
  risesOf,
  withoutNewSwiftRules,
} from "./baselines";
import type { FindingTool } from "./finding-classes";
import { classOf, toolOfBaseline } from "./finding-classes";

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
  void Bun.write(file, `${JSON.stringify(next, undefined, 2)}\n`)
    .then((): void => {
      process.stdout.write(
        `${file}: shrank ${shrunk} stale baseline entries\n`
      );
    })
    .catch((error: unknown): void => {
      const msg = error instanceof Error ? error.message : String(error);
      process.stderr.write(
        `${file}:1: failed to write shrunk baseline: ${msg}\n`
      );
      process.exitCode = 1;
    });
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

const reportFindingOutcome = (
  file: string,
  findings: GateFinding[],
  problems: string[],
  listed: string[],
  stale: number
): void => {
  for (const item of listed) {
    process.stdout.write(`listed: ${file}:1: ${item}\n`);
  }
  for (const problem of problems) {
    process.stderr.write(`${file}:1: ${problem}\n`);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  } else {
    const parts: string[] = [`${findings.length} findings`];
    if (listed.length > 0) {
      parts.push(`${listed.length} listed`);
    }
    if (stale > 0) {
      parts.push(`${stale} below ceiling`);
    }
    process.stdout.write(`${file}: within ceiling (${parts.join(", ")})\n`);
  }
};

export interface GateFinding {
  key: string;
  line: number;
  message: string;
  path: string;
}

export interface KeyedProblem {
  isInvalid?: boolean;
  key: string;
  message: string;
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

export const staleBaselineCountOf = (
  baseline: Record<string, number>,
  actual: Record<string, number>,
  zeros: string[] = []
): number => {
  const zeroSet = new Set(zeros);
  return Object.entries(baseline).filter(([key, allowed]) => {
    const count = actual[key] ?? 0;
    return (
      count < allowed || (count === 0 && !zeroSet.has(key) && !(key in actual))
    );
  }).length;
};

export const keyedBaselineProblemsOf = (
  baseline: Record<string, number>,
  actual: Record<string, number>
): KeyedProblem[] => {
  const problems: KeyedProblem[] = [];
  for (const key of new Set([
    ...Object.keys(baseline),
    ...Object.keys(actual),
  ])) {
    const allowed = baseline[key] ?? 0;
    const count = actual[key] ?? 0;
    if (!Number.isSafeInteger(allowed) || allowed < 0) {
      problems.push({
        isInvalid: true,
        key,
        message: `${key}: invalid baseline count`,
      });
    } else if (count > allowed) {
      problems.push({
        key,
        message: `${key}: ${count} findings, ceiling ${allowed}; remove new findings`,
      });
    }
  }
  return problems;
};

export const baselineProblemsOf = (
  baseline: Record<string, number>,
  actual: Record<string, number>
): string[] =>
  keyedBaselineProblemsOf(baseline, actual).map(
    (problem: KeyedProblem): string => problem.message
  );

/** Classifies structured findings by key before they become output lines. */
export const splitKeyedProblemsOf = (
  tool: FindingTool | undefined,
  problems: readonly KeyedProblem[]
): { blocking: string[]; listed: string[] } => {
  const blocking: string[] = [];
  const listed: string[] = [];
  for (const problem of problems) {
    if (
      problem.isInvalid !== true &&
      tool !== undefined &&
      classOf(tool, problem.key) === "listed"
    ) {
      listed.push(problem.message);
    } else {
      blocking.push(problem.message);
    }
  }
  return { blocking, listed };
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

// Hash path, diagnostic and trimmed source for each occurrence. Moving an unchanged
// line preserves the hash, but replacing one violation with another changes it.
const reportMembers = (
  file: string,
  findings: GateFinding[],
  baseline: Record<string, number>,
  actual: Record<string, number>,
  tool?: FindingTool
): void => {
  if (Bun.env.COMPARE_BASE === undefined || Bun.env.COMPARE_BASE === "") {
    return;
  }
  const lines = new Map<string, string[]>();
  for (const { key, path, line, message } of findings) {
    if (
      (actual[key] ?? 0) <= (baseline[key] ?? 0) ||
      (tool && classOf(tool, key) === "listed")
    ) {
      continue;
    }
    try {
      const source = lines.get(path) ?? readFileSync(path, "utf8").split("\n");
      lines.set(path, source);
      const text = source[line - 1];
      if (text !== undefined) {
        const hash = sha256Hex(JSON.stringify([path, message, text.trim()]));
        process.stderr.write(`finding ${file}: ${key}: ${hash}\n`);
      }
    } catch {
      // Missing evidence means the ceiling failure cannot be inherited.
    }
  }
};

export const checkFindingBaseline = (
  file: string,
  findings: GateFinding[],
  zeros: string[] = [],
  options?:
    | string[]
    | {
        extraKeyedProblems?: KeyedProblem[];
        extraProblems?: string[];
        prefixes?: string[];
        tool?: FindingTool;
      }
): void => {
  const prefixes = Array.isArray(options) ? options : options?.prefixes;
  const extraProblems = Array.isArray(options)
    ? []
    : (options?.extraProblems ?? []);
  const extraKeyedProblems = Array.isArray(options)
    ? []
    : (options?.extraKeyedProblems ?? []);
  const tool = Array.isArray(options)
    ? toolOfBaseline(file)
    : (options?.tool ?? toolOfBaseline(file));
  const actual = findingCountsOf(findings, zeros);
  const inventory = maybeShrinkInventory({
    actual,
    file,
    inventory: z
      .record(z.string(), z.number())
      .parse(JSON.parse(readFileSync(file, "utf8"))),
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
  const { blocking, listed } = splitKeyedProblemsOf(tool, [
    ...keyedBaselineProblemsOf(baseline, actual),
    ...extraKeyedProblems,
  ]);
  const problems = [...blocking, ...extraProblems];
  reportMembers(file, findings, baseline, actual, tool);
  // The repo's one never-rise rule (baselines.ts): a moved file keeps its allowance.
  if (old.exitCode === 0) {
    const existedAtBase = existedAtOf(base, ".");
    problems.push(
      ...risesOf(
        baseInventoryOf(file, old.stdout.toString()),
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
    const line = `${finding.path}:${finding.line}: ${finding.message.replace(SOURCE_PATTERN, " ")}`;
    if (tool !== undefined && classOf(tool, finding.key) === "listed") {
      process.stdout.write(`listed: ${line}\n`);
    } else {
      process.stderr.write(`${line}\n`);
    }
  }
  reportFindingOutcome(
    file,
    findings,
    problems,
    listed,
    staleBaselineCountOf(baseline, actual, zeros)
  );
};

export const runFindingGate = (run: () => void): void => {
  try {
    run();
  } catch (error) {
    process.stderr.write(
      `scripts/gates/findings-baseline.ts:1: ${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  }
};
