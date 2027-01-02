import { readFileSync } from "node:fs";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { git } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { isObject } from "@life/server/src/core/settings";

import { overdueOf, parseDated } from "./exemptions";

export interface RetiringEntry {
  /** An owner ruling's reference, required for a `due` past `REBUILD_END`. */
  approved?: string;
  args: string[];
  /** The day the path must be gone; the check fails once it passes with uses left. */
  due: string;
  issue?: number;
  max: number;
  /** The removal condition, in words. */
  until: string;
}

const retiringIssuePrefix = (issue?: number) =>
  issue !== undefined ? `#${issue} ` : "";

const retiringLabelOf = (entry: Pick<RetiringEntry, "args" | "issue">) =>
  entry.issue !== undefined
    ? `#${entry.issue} (${patternOf(entry.args)})`
    : patternOf(entry.args);

export interface GrepResult {
  error?: string;
  matches: string[];
}

export function parseRetiringList(
  raw: string,
  src = "scripts/gates/retiring.json"
) {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new TypeError(`${src}: expected a JSON array`);
  }
  const entries = parsed.map((item, i): RetiringEntry => {
    const rec = isObject(item) ? item : {};
    const { approved, args, due, issue, max, until } = rec;
    if (
      issue !== undefined &&
      !(typeof issue === "number" && Number.isInteger(issue) && issue > 0)
    ) {
      throw new Error(`${src}[${i}]: issue must be a positive integer`);
    }
    if (
      !(
        Array.isArray(args) &&
        args.length > 0 &&
        args.every((a): a is string => typeof a === "string") &&
        args.some((a) => !a.startsWith("-"))
      )
    ) {
      throw new Error(`${src}[${i}]: args must be a non-empty string array`);
    }
    if (!(typeof max === "number" && Number.isInteger(max) && max >= 0)) {
      throw new Error(`${src}[${i}]: max must be a non-negative integer`);
    }
    return {
      ...(typeof approved === "string" ? { approved } : {}),
      args,
      due: typeof due === "string" ? due : "",
      ...(issue !== undefined ? { issue } : {}),
      max,
      until: typeof until === "string" ? until : "",
    };
  });
  return parseDated<RetiringEntry>(
    entries,
    src,
    (entry) => JSON.stringify([entry.issue ?? null, entry.args]),
    ["due", "until"]
  );
}

export const readRetiringList = (
  path = join(LIFE_CODE_DIR, "scripts/gates/retiring.json")
) => parseRetiringList(readFileSync(path, "utf8"), path);

export const patternOf = (args: string[]) =>
  args.find((a) => !a.startsWith("-")) ?? args.join(" ");

export function runGitGrep(
  args: string[],
  { cwd = LIFE_CODE_DIR, ref }: { cwd?: string; ref?: string } = {}
): GrepResult {
  const i = args.findIndex((a) => !a.startsWith("-"));
  const pat = i !== -1 ? args[i] : undefined;
  if (pat === undefined || pat === "") {
    return { error: "retiring entry has no pattern", matches: [] };
  }
  const proc = git(cwd, [
    "grep",
    "-P",
    "-n",
    ...args.slice(0, i),
    "-e",
    pat,
    ...(ref !== undefined && ref !== "" ? [ref] : []),
    "--",
    ...args.slice(i + 1),
    ":!scripts/gates/retiring.json",
  ]);
  if (proc.exitCode === 1) {
    return { matches: [] };
  }
  if (proc.exitCode !== 0) {
    const msg = proc.stderr.toString().trim();
    return {
      error: msg || `git grep failed (exit ${proc.exitCode})`,
      matches: [],
    };
  }
  return { matches: proc.stdout.toString().split("\n").filter(Boolean) };
}

export function checkRetiring(
  entries: RetiringEntry[],
  run: (args: string[]) => GrepResult = (args) => runGitGrep(args)
): string[] {
  const errors: string[] = [];
  for (const { args, issue, max } of entries) {
    const pat = patternOf(args);
    const label = retiringLabelOf({ args, issue });
    const { error, matches } = run(args);
    if (error !== undefined && error !== "") {
      errors.push(`${label}: git grep errored: ${error}`);
    } else if (matches.length > max) {
      errors.push(
        `new use of something ${issue !== undefined ? `#${issue}` : "retiring.json"} retires: ${pat} rose to ${matches.length} (max ${max})`
      );
    } else if (matches.length < max) {
      errors.push(
        `${label} dropped to ${matches.length}; lower max to ${matches.length} in scripts/gates/retiring.json (was ${max})`
      );
    }
  }
  return errors;
}

export function readRetiringAt(ref: string, cwd = LIFE_CODE_DIR): string {
  const shown = git(cwd, ["show", `${ref}:scripts/gates/retiring.json`]);
  if (shown.exitCode !== 0) {
    throw new Error(
      `cannot read scripts/gates/retiring.json at ${ref}: ${shown.stderr.toString().trim()}`
    );
  }
  return shown.stdout.toString();
}

export function mergedTreeOf(
  base: string,
  head: string,
  cwd = LIFE_CODE_DIR
): string {
  const merged = git(cwd, ["merge-tree", "--write-tree", base, head]);
  if (merged.exitCode !== 0) {
    throw new Error(
      `base and head conflict or cannot be merged: ${merged.stdout.toString().trim()} ${merged.stderr.toString().trim()}`
    );
  }
  return merged.stdout.toString().trim();
}

/** A removed entry and a lowered `max` are checked here; a raised one is `scripts/gates/baselines.ts`'s. */
export function checkRetiringMerge(
  read: (side: "base" | "head") => string,
  search: (args: string[], side: "base" | "head") => GrepResult,
  today = clock().toISOString().slice(0, 10)
): { errors: string[]; issues: Set<number>; listed: string[] } {
  let base: RetiringEntry[];
  let head: RetiringEntry[];
  try {
    base = parseRetiringList(read("base"), "base scripts/gates/retiring.json");
    head = parseRetiringList(
      read("head"),
      "merged scripts/gates/retiring.json"
    );
  } catch (error) {
    return {
      errors: [error instanceof Error ? error.message : String(error)],
      issues: new Set(),
      listed: [],
    };
  }
  const errors = checkRetiring(head, (args) => search(args, "head"));
  const issues = new Set(
    [...base, ...head].flatMap((entry) =>
      entry.issue !== undefined ? [entry.issue] : []
    )
  );
  const key = (entry: RetiringEntry) =>
    JSON.stringify([entry.issue ?? null, entry.args]);
  const patKey = (entry: RetiringEntry) =>
    `${retiringIssuePrefix(entry.issue)}${patternOf(entry.args)}`;
  const byKey = new Map(head.map((entry) => [key(entry), entry]));
  const baseKeys = new Set(base.map(key));
  const basePats = new Set(base.map(patKey));
  for (const old of base) {
    const next = byKey.get(key(old));
    const label = retiringLabelOf(old);
    if (!next) {
      if (old.max > 0) {
        errors.push(`scripts/gates/retiring.json removed entry ${label}`);
      }
    } else if (next.max < old.max) {
      errors.push(...checkRetiringDrop(old, next.max, search));
    }
  }
  const listed: string[] = [];
  const activeHead = head.filter((entry) => entry.max > 0);
  for (const entry of overdueOf(activeHead, today)) {
    const msg = `scripts/gates/retiring.json: ${patKey(entry)} is past due (${entry.due}) with ${entry.max} uses left`;
    const isNew = !(baseKeys.has(key(entry)) || basePats.has(patKey(entry)));
    (isNew ? errors : listed).push(msg);
  }
  return { errors, issues, listed };
}

function checkRetiringDrop(
  old: RetiringEntry,
  max: number,
  search: (args: string[], side: "base" | "head") => GrepResult
): string[] {
  const i = old.args.findIndex((arg) => !arg.startsWith("-"));
  const args = [
    ...old.args.slice(0, i + 1),
    ...old.args
      .slice(i + 1)
      .filter((arg) => arg.startsWith(":!") || arg.startsWith(":(exclude)")),
  ];
  const before = search(args, "base");
  const after = search(args, "head");
  const prefix = old.issue !== undefined ? `#${old.issue}` : "retiring.json";
  if (
    (before.error !== undefined && before.error !== "") ||
    (after.error !== undefined && after.error !== "")
  ) {
    return [
      `${prefix}: broad retirement search failed: ${before.error ?? after.error}`,
    ];
  }
  return before.matches.length - after.matches.length < old.max - max
    ? [
        `${prefix}: ${patternOf(old.args)} lowered max without the same decrease across the tree`,
      ]
    : [];
}
