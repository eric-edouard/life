import { readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

export interface RetiringEntry {
  args: string[];
  issue: number;
  max: number;
}

export interface RgResult {
  error?: string;
  matches: string[];
}

export const PIPE = { stderr: "pipe", stdout: "pipe" } as const;
const LEADING_DOT_SLASH = /^\.\//;
const FENCE_OPEN = /^\s*(`{3,})[^`]*$/;
const FENCE_CLOSE = /^\s*(`{3,})\s*$/;

export function runOrExit(cmd: string[]): string {
  const proc = Bun.spawnSync(cmd, PIPE);
  if (proc.exitCode !== 0) {
    console.error(proc.stderr.toString().trim() || `${cmd.join(" ")} failed`);
    process.exit(proc.exitCode || 1);
  }
  return proc.stdout.toString();
}

export function unfencedLines(body: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  let fenceLen = 0;
  for (const [i, text] of body.replaceAll("\r\n", "\n").split("\n").entries()) {
    if (fenceLen > 0) {
      const close = FENCE_CLOSE.exec(text);
      if (close && (close[1]?.length ?? 0) >= fenceLen) {
        fenceLen = 0;
      }
      continue;
    }
    const open = FENCE_OPEN.exec(text);
    if (open) {
      fenceLen = open[1]?.length ?? 3;
      continue;
    }
    out.push({ line: i + 1, text });
  }
  return out;
}

export function parseRetiringList(
  raw: string,
  source = "scripts/retiring.json"
): RetiringEntry[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`${source}: expected a JSON array`);
  }
  return parsed.map((item, i) => {
    if (typeof item !== "object" || item === null) {
      throw new Error(`${source}[${i}]: expected an object`);
    }
    const { args, issue, max } = item as Record<string, unknown>;
    if (!(typeof issue === "number" && Number.isInteger(issue) && issue > 0)) {
      throw new Error(`${source}[${i}]: issue must be a positive integer`);
    }
    if (
      !(
        Array.isArray(args) &&
        args.length > 0 &&
        args.every((a): a is string => typeof a === "string")
      )
    ) {
      throw new Error(`${source}[${i}]: args must be a non-empty string array`);
    }
    if (!(typeof max === "number" && Number.isInteger(max) && max >= 0)) {
      throw new Error(`${source}[${i}]: max must be a non-negative integer`);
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
  try {
    head = parseRetiringList(headRaw, "PR scripts/retiring.json");
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
  if (baseRaw === null) {
    return [];
  }
  let base: RetiringEntry[];
  try {
    base = parseRetiringList(baseRaw, "origin/main scripts/retiring.json");
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
  const keyOf = (e: RetiringEntry) => JSON.stringify([e.issue, e.args]);
  const headByKey = new Map(head.map((e) => [keyOf(e), e]));
  const errors: string[] = [];
  for (const entry of base) {
    const next = headByKey.get(keyOf(entry));
    const label = `#${entry.issue} (${patternOf(entry.args)})`;
    if (!next) {
      if (entry.max > 0 || isOpenIssue(String(entry.issue))) {
        errors.push(`scripts/retiring.json removed entry ${label}`);
      }
    } else if (next.max > entry.max) {
      errors.push(
        `scripts/retiring.json raised max for ${label} from ${entry.max} to ${next.max}`
      );
    }
  }
  return errors;
}

export function trackedFilesOf(cwd = LIFE_CODE_DIR): Set<string> | null {
  const ls = Bun.spawnSync(["git", "ls-files", "-z"], { ...PIPE, cwd });
  return ls.exitCode === 0
    ? new Set(ls.stdout.toString().split("\0").filter(Boolean))
    : null;
}

export function runRg(
  args: string[],
  cwd = LIFE_CODE_DIR,
  tracked: Set<string> | null = trackedFilesOf(cwd)
): RgResult {
  const proc = Bun.spawnSync(
    ["rg", "--with-filename", "-g", "!scripts/retiring.json", ...args],
    { ...PIPE, cwd }
  );
  if (proc.exitCode === 1) {
    return { matches: [] };
  }
  if (proc.exitCode !== 0) {
    return {
      error:
        proc.stderr.toString().trim() || `rg failed (exit ${proc.exitCode})`,
      matches: [],
    };
  }
  const lines = proc.stdout.toString().split("\n").filter(Boolean);
  if (!tracked) {
    return { matches: lines };
  }
  return {
    matches: lines.filter((line) => {
      const sep = line.indexOf(":");
      const file = sep === -1 ? line : line.slice(0, sep);
      return tracked.has(file.replace(LEADING_DOT_SLASH, ""));
    }),
  };
}

export function checkRetiring(
  entries: RetiringEntry[],
  run?: (args: string[]) => RgResult,
  hint: (msg: string) => void = console.log
): string[] {
  const tracked = run ? null : trackedFilesOf(LIFE_CODE_DIR);
  const runEntry = run ?? ((args) => runRg(args, LIFE_CODE_DIR, tracked));
  const errors: string[] = [];
  for (const { args, issue, max } of entries) {
    const pattern = patternOf(args);
    const { error, matches } = runEntry(args);
    if (error) {
      errors.push(`#${issue} (${pattern}): rg errored: ${error}`);
    } else if (matches.length > max) {
      errors.push(
        `new use of something #${issue} retires: ${pattern} rose to ${matches.length} (max ${max})`
      );
    } else if (matches.length < max) {
      hint(
        `retiring hint: #${issue} (${pattern}) is down to ${matches.length}; lower max to ${matches.length} in scripts/retiring.json (was ${max})`
      );
    }
  }
  return errors;
}
