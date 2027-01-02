// Raw git execution and promotion-candidate snapshot helpers.
// Pick-trailer parsing and diff hunk splicing live in `scripts/shared/diff-hunks.ts` and are re-exported here.
import { spawnSync } from "node:child_process";

import type { Io } from "./promotion-io";
import type { RepairCause } from "./promotion-state";

export type { DiffHunk } from "../shared/diff-hunks";
export {
  ASCII_DEL,
  canonicalPickHunks,
  canonicalPickPaths,
  compareUtf8,
  formatPickHunks,
  hasInvalidTrailerChar,
  HUNK_DIFF_ARGS,
  HUNK_HEADER,
  INVALID_PICK_PATH,
  isValidHunkPickPath,
  isValidPickPath,
  MAX_ASCII_CONTROL,
  NEWLINE_BYTE,
  parseDiffHunks,
  parsePickHunks,
  parsePickPaths,
  PICK_HUNKS_TRAILER,
  PICK_PATHS_TRAILER,
  PICK_TRAILER,
  POSITIVE_INT_TOKEN,
  REGULAR_FILE_MODES,
  spliceSelectedHunks,
  splitLinesKeepEnds,
  stripAsciiSpaces,
  UTF_BOM,
} from "../shared/diff-hunks";

export const MAX_RAW_GIT_BYTES = 64 * 1024 * 1024;

export const diffEnvOf = (): Record<string, string | undefined> => {
  const {
    GIT_DIFF_OPTS: _diffOpts,
    GIT_EXTERNAL_DIFF: _extDiff,
    ...rest
  } = Bun.env;
  return rest;
};

export const gitRaw = (
  gitDir: string,
  args: string[],
  input?: Buffer
): { code: number; stderr: string; stdout: Buffer } => {
  const res = spawnSync("git", ["--git-dir", gitDir, ...args], {
    env: diffEnvOf(),
    input,
    maxBuffer: MAX_RAW_GIT_BYTES,
  });
  return {
    code: res.status ?? 1,
    stderr: res.stderr.toString("utf8").trim(),
    stdout: res.stdout,
  };
};

/** Keeps the batch's picked candidate reachable in the promoter's checkout until the batch ends. */

export const PICKED_REF = "refs/life-promotion/picked";

/** Drops the picked candidate's local ref: its batch ended or fell back to main. Absent is fine. */
export const dropPickedRef = (io: Io): void => {
  io.gitOk(["update-ref", "-d", PICKED_REF]);
};

export interface Tips {
  main: string;
  production: string;
}

export const fixesOf = (causes: RepairCause[]): string[] =>
  causes.flatMap((cause: RepairCause): string[] =>
    cause.status === "fixed" ? (cause.landed ?? []) : []
  );

export const firstParentLineOf = (io: Io, from: string, to: string): string[] =>
  io
    .git(["rev-list", "--first-parent", "--reverse", `${from}..${to}`])
    .split("\n")
    .filter(Boolean);

/** The earliest first-parent main snapshot after `pin` holding every fix; a side branch counts at its merge. */
export const firstFixedSnapshot = (
  io: Io,
  causes: RepairCause[],
  pin: string | undefined,
  main: string
): string | undefined => {
  if (pin === undefined) {
    return undefined;
  }
  const fixes = fixesOf(causes);
  const hasAllFixes = (head: string): boolean =>
    fixes.every((fix: string): boolean =>
      io.gitOk(["merge-base", "--is-ancestor", fix, head])
    );
  if (hasAllFixes(pin)) {
    return undefined;
  }
  return firstParentLineOf(io, pin, main).find(hasAllFixes);
};

export const HELD_CASE =
  /\.json: .*; main already names it there since ([0-9a-f]{40}): this checkout lacks that commit$/u;

/**
 * The main commits a failed local check names, when the cases gate is its only failure and every problem it prints is
 * a case main already holds (`heldOnMainOf`, scripts/gates/cases-check.ts). Anything else names none.
 */
export const heldCaseFixesOf = (log: string): string[] => {
  const lines = log
    .split("\n")
    .map((line: string): string => line.trimEnd())
    .filter(Boolean);
  const failed = lines.findIndex((line: string): boolean =>
    line.startsWith("✗ ")
  );
  if (lines[failed]?.startsWith("✗ cases (") !== true) {
    return [];
  }
  const named = lines
    .slice(failed + 1)
    .map((line: string): string => HELD_CASE.exec(line)?.[1] ?? "");
  return named.length > 0 && named.every(Boolean) ? [...new Set(named)] : [];
};
