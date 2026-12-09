import { readFileSync } from "node:fs";
import { join } from "node:path";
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

const PIPE = { stderr: "pipe", stdout: "pipe" } as const;
const LEADING_DOT_SLASH = /^\.\//;

export const readRetiringList = (
  path = join(LIFE_CODE_DIR, "scripts/retiring.json")
) => JSON.parse(readFileSync(path, "utf8")) as RetiringEntry[];

export const patternOf = (args: string[]) =>
  args.find((a) => !a.startsWith("-")) ?? args.join(" ");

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
  run?: (args: string[]) => RgResult
): string[] {
  const tracked = run ? null : trackedFilesOf(LIFE_CODE_DIR);
  const runEntry = run ?? ((args) => runRg(args, LIFE_CODE_DIR, tracked));
  const errors: string[] = [];
  for (const { args, issue, max } of entries) {
    const pattern = patternOf(args);
    const { error, matches } = runEntry(args);
    if (error) {
      errors.push(`#${issue} (${pattern}): rg errored: ${error}`);
    } else if (matches.length === 0) {
      errors.push(`remove this entry (#${issue} is done here): ${pattern}`);
    } else if (matches.length > max) {
      errors.push(
        `new use of something #${issue} retires: ${pattern} rose to ${matches.length} (max ${max})`
      );
    } else if (matches.length < max) {
      errors.push(
        `#${issue} (${pattern}): lower max to ${matches.length} in scripts/retiring.json (was ${max})`
      );
    }
  }
  return errors;
}
