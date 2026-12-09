import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { PIPE } from "./door-helpers";

export interface RetiringEntry {
  args: string[];
  issue: number;
  max: number;
}

export interface GrepResult {
  error?: string;
  matches: string[];
}

export function parseRetiringList(raw: string, src = "scripts/retiring.json") {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`${src}: expected a JSON array`);
  }
  return parsed.map((item, i): RetiringEntry => {
    const { args, issue, max } = (item ?? {}) as Record<string, unknown>;
    if (!(typeof issue === "number" && Number.isInteger(issue) && issue > 0)) {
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
    return { args, issue, max };
  });
}

export const readRetiringList = (
  path = join(LIFE_CODE_DIR, "scripts/retiring.json")
) => parseRetiringList(readFileSync(path, "utf8"), path);

export const patternOf = (args: string[]) =>
  args.find((a) => !a.startsWith("-")) ?? args.join(" ");

export function checkRetiringDiff(
  baseRaw: string | null,
  headRaw: string | null,
  isOpenIssue: (id: string) => boolean = () => true
): string[] {
  if (headRaw === null) {
    return baseRaw === null ? [] : ["scripts/retiring.json was deleted"];
  }
  let head: RetiringEntry[];
  let base: RetiringEntry[];
  try {
    head = parseRetiringList(headRaw, "PR scripts/retiring.json");
    if (baseRaw === null) {
      return [];
    }
    base = parseRetiringList(baseRaw, "origin/main scripts/retiring.json");
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
  const key = (e: RetiringEntry) => JSON.stringify([e.issue, e.args]);
  const byKey = new Map(head.map((e) => [key(e), e]));
  const errors: string[] = [];
  for (const e of base) {
    const next = byKey.get(key(e));
    const label = `#${e.issue} (${patternOf(e.args)})`;
    if (!next) {
      if (e.max > 0 || isOpenIssue(String(e.issue))) {
        errors.push(`scripts/retiring.json removed entry ${label}`);
      }
    } else if (next.max > e.max) {
      errors.push(
        `scripts/retiring.json raised max for ${label} from ${e.max} to ${next.max}`
      );
    }
  }
  return errors;
}

export function runGitGrep(
  args: string[],
  { cwd = LIFE_CODE_DIR, ref }: { cwd?: string; ref?: string } = {}
): GrepResult {
  const i = args.findIndex((a) => !a.startsWith("-"));
  const pat = i >= 0 ? args[i] : undefined;
  if (!pat) {
    return { error: "retiring entry has no pattern", matches: [] };
  }
  const cmd = [
    "git",
    "grep",
    "-P",
    "-n",
    ...args.slice(0, i),
    "-e",
    pat,
    ...(ref ? [ref] : []),
    "--",
    ...args.slice(i + 1),
    ":!scripts/retiring.json",
  ];
  const proc = Bun.spawnSync(cmd, { ...PIPE, cwd });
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
    const { error, matches } = run(args);
    if (error) {
      errors.push(`#${issue} (${pat}): git grep errored: ${error}`);
    } else if (matches.length > max) {
      errors.push(
        `new use of something #${issue} retires: ${pat} rose to ${matches.length} (max ${max})`
      );
    } else if (matches.length < max) {
      errors.push(
        `#${issue} (${pat}) dropped to ${matches.length}; lower max to ${matches.length} in scripts/retiring.json (was ${max})`
      );
    }
  }
  return errors;
}
