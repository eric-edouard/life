import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { untracedOf } from "./merge-trace";
import type { Io } from "./promotion-io";
import type { PromotionState, RepairCause } from "./promotion-state";
import { SHORT_SHA, save } from "./promotion-state";
import { nextVersionsOf, promotionTitleOf } from "./promotion-version";

/** The trailer a picked fix carries: the main commit it was picked from (publication.py and outgoing.ts read it). */
const PICK_TRAILER = "Picked-from-main";
/** Optional trailer when a pick is scoped to specific repo-relative file paths of the main commit. */
const PICK_PATHS_TRAILER = "Picked-paths";
/** Optional trailer when a pick is scoped to specific 1-indexed `--unified=0` hunks of modified text files. */
const PICK_HUNKS_TRAILER = "Picked-hunks";

const INVALID_PICK_PATH = /^(?:\/)|(?:\/$)|(?:\/\/)|[,\r\n\t\0\\]/u;
const POSITIVE_INT_TOKEN = /^[1-9][0-9]*$/u;
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
const MAX_RAW_GIT_BYTES = 64 * 1024 * 1024;
const NEWLINE_BYTE = 0x0a;
const MAX_ASCII_CONTROL = 0x1f;
const ASCII_DEL = 0x7f;
const UTF_BOM = 0xfeff;

const hasInvalidTrailerChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= MAX_ASCII_CONTROL || code === ASCII_DEL || code === UTF_BOM) {
      return true;
    }
  }
  return false;
};

const stripAsciiSpaces = (value: string): string =>
  value.replaceAll(/^ +| +$/gu, "");

/** Pinned diff flags so hunk numbering is identical across TS/Python regardless of local `.gitconfig` or `.gitattributes`. */
const HUNK_DIFF_ARGS = [
  "-c",
  "diff.algorithm=myers",
  "-c",
  "diff.interHunkContext=0",
  "-c",
  "diff.indentHeuristic=true",
  "-c",
  "diff.noprefix=false",
  "-c",
  "core.quotePath=false",
  "--literal-pathspecs",
  "diff",
  "--text",
  "--diff-algorithm=myers",
  "--inter-hunk-context=0",
  "--indent-heuristic",
  "--unified=0",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--no-color",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

const compareUtf8 = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

const isValidPickPath = (path: string): boolean =>
  path.length > 0 &&
  !INVALID_PICK_PATH.test(path) &&
  !path
    .split("/")
    .some((seg: string): boolean => seg === "" || seg === "." || seg === "..");

const isValidHunkPickPath = (path: string): boolean =>
  isValidPickPath(path) && !path.includes("#");

const canonicalPickPaths = (paths: string[]): string[] =>
  [...new Set(paths)].toSorted(compareUtf8);

const canonicalPickHunks = (
  hunks: Record<string, number[]>
): [string, number[]][] =>
  Object.entries(hunks)
    .map(([path, nums]): [string, number[]] => [
      path,
      [...new Set(nums)].toSorted((a: number, b: number): number => a - b),
    ])
    .toSorted(([a], [b]): number => compareUtf8(a, b));

const formatPickHunks = (hunks: [string, number[]][]): string =>
  hunks.map(([path, nums]): string => `${path}#${nums.join("+")}`).join(", ");

const parsePickPaths = (rawTrailer: string): string[] | false | undefined => {
  if (rawTrailer === "") {
    return undefined;
  }
  if (hasInvalidTrailerChar(rawTrailer)) {
    return false;
  }
  const prefix = `${PICK_PATHS_TRAILER.toLowerCase()}:`;
  if (!rawTrailer.toLowerCase().startsWith(prefix)) {
    return false;
  }
  const value = stripAsciiSpaces(rawTrailer.slice(prefix.length));
  if (value === "") {
    return false;
  }
  const paths = value.split(",").map(stripAsciiSpaces);
  if (
    paths.length === 0 ||
    paths.some((p: string): boolean => !isValidPickPath(p))
  ) {
    return false;
  }
  const canonical = canonicalPickPaths(paths);
  if (
    canonical.length !== paths.length ||
    canonical.some((p: string, i: number): boolean => p !== paths[i])
  ) {
    return false;
  }
  return paths;
};

const parsePickHunks = (
  rawTrailer: string
): [string, number[]][] | false | undefined => {
  if (rawTrailer === "") {
    return undefined;
  }
  if (hasInvalidTrailerChar(rawTrailer)) {
    return false;
  }
  const prefix = `${PICK_HUNKS_TRAILER.toLowerCase()}:`;
  if (!rawTrailer.toLowerCase().startsWith(prefix)) {
    return false;
  }
  const value = stripAsciiSpaces(rawTrailer.slice(prefix.length));
  if (value === "") {
    return false;
  }
  const entries: [string, number[]][] = [];
  for (const part of value.split(",")) {
    const trimmed = stripAsciiSpaces(part);
    const hash = trimmed.lastIndexOf("#");
    if (hash <= 0 || hash === trimmed.length - 1) {
      return false;
    }
    const path = trimmed.slice(0, hash);
    if (!isValidHunkPickPath(path)) {
      return false;
    }
    const nums: number[] = [];
    for (const token of trimmed.slice(hash + 1).split("+")) {
      if (!POSITIVE_INT_TOKEN.test(token)) {
        return false;
      }
      const n = Number(token);
      if (
        !Number.isSafeInteger(n) ||
        (nums.length > 0 && n <= (nums.at(-1) ?? 0))
      ) {
        return false;
      }
      nums.push(n);
    }
    entries.push([path, nums]);
  }
  if (entries.length === 0) {
    return false;
  }
  const paths = entries.map(([p]): string => p);
  const canonicalPaths = canonicalPickPaths(paths);
  if (
    canonicalPaths.length !== paths.length ||
    canonicalPaths.some((p: string, i: number): boolean => p !== paths[i])
  ) {
    return false;
  }
  return entries;
};

/** Splits raw bytes on `\n` (0x0a) only, matching Git's line definition (preserving `\r\n`, bare `\r`, and missing final LF). */
const splitLinesKeepEnds = (buf: Buffer): Buffer[] => {
  const lines: Buffer[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(NEWLINE_BYTE, pos);
    if (nl === -1) {
      lines.push(buf.subarray(pos));
      break;
    }
    lines.push(buf.subarray(pos, nl + 1));
    pos = nl + 1;
  }
  return lines;
};

interface DiffHunk {
  newCount: number;
  newStart: number;
  oldCount: number;
  oldStart: number;
}

const parseDiffHunks = (diffBuf: Buffer): DiffHunk[] | undefined => {
  const lines = splitLinesKeepEnds(diffBuf).map((line: Buffer): string =>
    line.toString("latin1")
  );
  let sawMinus = false;
  let sawPlus = false;
  const hunks: DiffHunk[] = [];
  for (const line of lines) {
    if (!sawPlus) {
      if (line.startsWith("--- a/")) {
        sawMinus = true;
      } else if (sawMinus && line.startsWith("+++ b/")) {
        sawPlus = true;
      }
      continue;
    }
    const match = HUNK_HEADER.exec(line);
    if (match === null) {
      continue;
    }
    hunks.push({
      newCount: match[4] === undefined ? 1 : Number(match[4]),
      newStart: Number(match[3]),
      oldCount: match[2] === undefined ? 1 : Number(match[2]),
      oldStart: Number(match[1]),
    });
  }
  return sawPlus && hunks.length > 0 ? hunks : undefined;
};

/** Splices exact 1-indexed `--unified=0` hunks from `fixBuf` into `parentBuf` with zero line-shift ambiguity. */
const spliceSelectedHunks = (
  parentBuf: Buffer,
  fixBuf: Buffer,
  diffBuf: Buffer,
  selected: number[]
): Buffer | undefined => {
  if (parentBuf.includes(0) || fixBuf.includes(0) || selected.length === 0) {
    return undefined;
  }
  const hunks = parseDiffHunks(diffBuf);
  if (hunks === undefined) {
    return undefined;
  }
  const parentLines = splitLinesKeepEnds(parentBuf);
  const fixLines = splitLinesKeepEnds(fixBuf);
  const out: Buffer[] = [];
  let cursor = 0;
  let prevIdx = 0;
  for (const idx of selected) {
    if (!Number.isSafeInteger(idx) || idx <= prevIdx || idx > hunks.length) {
      return undefined;
    }
    prevIdx = idx;
    const hunk = hunks[idx - 1];
    if (hunk === undefined) {
      return undefined;
    }
    const oldFrom = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const oldTo = oldFrom + hunk.oldCount;
    const newFrom = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1;
    const newTo = newFrom + hunk.newCount;
    if (
      oldFrom < cursor ||
      oldTo > parentLines.length ||
      newFrom < 0 ||
      newTo > fixLines.length
    ) {
      return undefined;
    }
    for (let i = cursor; i < oldFrom; i += 1) {
      const line = parentLines[i];
      if (line !== undefined) {
        out.push(line);
      }
    }
    for (let i = newFrom; i < newTo; i += 1) {
      const line = fixLines[i];
      if (line !== undefined) {
        out.push(line);
      }
    }
    cursor = oldTo;
  }
  for (let i = cursor; i < parentLines.length; i += 1) {
    const line = parentLines[i];
    if (line !== undefined) {
      out.push(line);
    }
  }
  return Buffer.concat(out);
};

const diffEnvOf = (): Record<string, string | undefined> => {
  const {
    GIT_DIFF_OPTS: _diffOpts,
    GIT_EXTERNAL_DIFF: _extDiff,
    ...rest
  } = Bun.env;
  return rest;
};

const gitRaw = (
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
const PICKED_REF = "refs/life-promotion/picked";

/** Drops the picked candidate's local ref: its batch ended or fell back to main. Absent is fine. */
const dropPickedRef = (io: Io): void => {
  io.gitOk(["update-ref", "-d", PICKED_REF]);
};

interface Tips {
  main: string;
  production: string;
}

const fixesOf = (causes: RepairCause[]): string[] =>
  causes.flatMap((cause: RepairCause): string[] =>
    cause.status === "fixed" ? (cause.landed ?? []) : []
  );

const firstParentLineOf = (io: Io, from: string, to: string): string[] =>
  io
    .git(["rev-list", "--first-parent", "--reverse", `${from}..${to}`])
    .split("\n")
    .filter(Boolean);

/** The earliest first-parent main snapshot after `pin` holding every fix; a side branch counts at its merge. */
const firstFixedSnapshot = (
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

const HELD_CASE =
  /\.json: .*; main already names it there since ([0-9a-f]{40}): this checkout lacks that commit$/u;

/**
 * The main commits a failed local check names, when the cases gate is its only failure and every problem it prints is
 * a case main already holds (`heldOnMainOf`, scripts/gates/cases-check.ts). Anything else names none.
 */
const heldCaseFixesOf = (log: string): string[] => {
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

/**
 * A batch whose only failure is cases main already holds takes those commits as its fixes and rechecks, without a
 * coordinator: the pinned snapshot plus its fixes, as after a repair round. The log is the candidate's own output, so a
 * named commit counts only on main. Each commit is taken once: a case still failing after its pick, or nothing to
 * recheck, is undefined and a coordinator looks.
 */
const heldCasesRecheckOf = (
  io: Io,
  state: PromotionState,
  named: string[],
  evidence: string
): PromotionState | undefined => {
  const main = io.git(["rev-parse", "refs/remotes/origin/main"]);
  const earlier = state.repair?.causes ?? [];
  // A coordinator may have reported a fix by a short sha: a prefix match errs towards the coordinator.
  const isTaken = (sha: string): boolean =>
    fixesOf(earlier).some((fix: string): boolean =>
      sha.startsWith(fix.toLowerCase())
    );
  if (
    named.length === 0 ||
    named.some(
      (sha: string): boolean =>
        isTaken(sha) || !io.gitOk(["merge-base", "--is-ancestor", sha, main])
    )
  ) {
    return undefined;
  }
  const causes = [
    ...earlier,
    ...named.map((sha: string): RepairCause => ({
      attempts: 0,
      failed: 0,
      id: `case-held-on-main-${sha.slice(0, SHORT_SHA)}`,
      landed: [sha],
      status: "fixed",
    })),
  ];
  const pinned = state.pinned ?? state.candidate;
  const recheck = firstFixedSnapshot(io, causes, pinned, main);
  if (recheck === undefined) {
    return undefined;
  }
  return {
    ...state,
    infra: 0,
    note: "cases main already holds picked; combined recheck due",
    phase: "idle",
    pinned,
    recheck,
    repair: {
      ...(state.repair ?? {
        batch: state.candidate ?? "",
        evidence,
        launchedAt: 0,
        launches: 0,
        rounds: 0,
      }),
      causes,
    },
  };
};

/** A hotfix may arrive even after the repair was pinned. Keep that pin as a lower
 * bound and take the first fold containing production, leaving later landings out. */
const recheckWithProduction = (
  io: Io,
  pin: string | undefined,
  tips: Tips
): string | undefined => {
  if (pin === undefined) {
    return tips.main;
  }
  if (!io.gitOk(["merge-base", "--is-ancestor", pin, tips.main])) {
    return undefined;
  }
  const hasProduction = (sha: string): boolean =>
    io.gitOk(["merge-base", "--is-ancestor", tips.production, sha]);
  return hasProduction(pin)
    ? pin
    : firstParentLineOf(io, pin, tips.main).find(hasProduction);
};

interface PickFailure {
  detail: string;
  kind: "conflict" | "infra";
  sha: string;
}

type PickResult =
  | { kind: "conflict" | "infra"; detail: string; sha: string }
  | { kind: "picked"; sha: string };

class PickConflictError extends Error {
  constructor(detail: string) {
    super(detail);
    this.name = "PickConflictError";
  }
}

interface TreeEntry {
  mode: string;
  oid: string;
  type: string;
}

const treeEntryOf = (
  io: Io,
  commit: string,
  path: string
): TreeEntry | undefined => {
  const out = io.git([
    "--literal-pathspecs",
    "ls-tree",
    "-z",
    `${commit}^{tree}`,
    "--",
    path,
  ]);
  const entries = out.split("\0").filter(Boolean);
  if (entries.length !== 1) {
    return undefined;
  }
  const [meta = "", entryPath = ""] = (entries[0] ?? "").split("\t");
  if (entryPath !== path) {
    return undefined;
  }
  const [mode = "", type = "", oid = ""] = meta.split(" ");
  return mode !== "" && type !== "" && oid !== ""
    ? { mode, oid, type }
    : undefined;
};

/** Builds a synthetic tree equal to `parent^{tree}` except at whole-file `paths` and hunk-spliced `hunks`. */
const scopedTreeOf = (
  io: Io,
  parent: string,
  fix: string,
  paths: string[],
  hunks: [string, number[]][] = []
): string => {
  const pathSet = new Set(paths);
  for (const [hunkPath] of hunks) {
    if (pathSet.has(hunkPath)) {
      throw new PickConflictError(
        `path ${hunkPath} cannot be in both paths and hunks`
      );
    }
  }
  const indexFile = join(
    tmpdir(),
    `life-pick-${process.pid}-${randomUUID()}.idx`
  );
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    io.git(["read-tree", `${parent}^{tree}`], undefined, undefined, env);
    for (const path of paths) {
      if (!isValidPickPath(path)) {
        throw new PickConflictError(`invalid pick path: ${path}`);
      }
      const inFix = treeEntryOf(io, fix, path);
      const inParent = treeEntryOf(io, parent, path);
      if (inFix === undefined && inParent === undefined) {
        throw new PickConflictError(
          `path ${path} not found in ${fix} or its parent`
        );
      }
      if (
        (inFix !== undefined && inFix.type !== "blob") ||
        (inParent !== undefined && inParent.type !== "blob")
      ) {
        throw new PickConflictError(
          `path ${path} must be a file, not a ${inFix?.type ?? inParent?.type}`
        );
      }
      try {
        if (inFix !== undefined) {
          io.git(
            [
              "update-index",
              "--add",
              "--cacheinfo",
              `${inFix.mode},${inFix.oid},${path}`,
            ],
            undefined,
            undefined,
            env
          );
        } else {
          io.git(
            ["update-index", "--force-remove", "--", path],
            undefined,
            undefined,
            env
          );
        }
      } catch (error) {
        throw new PickConflictError(String(error));
      }
    }
    for (const [path, selected] of hunks) {
      if (!isValidHunkPickPath(path) || selected.length === 0) {
        throw new PickConflictError(`invalid hunk pick target: ${path}`);
      }
      const inFix = treeEntryOf(io, fix, path);
      const inParent = treeEntryOf(io, parent, path);
      if (inFix === undefined || inParent === undefined) {
        throw new PickConflictError(
          `hunk pick requires ${path} to exist in both ${fix} and its parent`
        );
      }
      if (
        inFix.type !== "blob" ||
        inParent.type !== "blob" ||
        inFix.mode !== inParent.mode ||
        !REGULAR_FILE_MODES.has(inParent.mode)
      ) {
        throw new PickConflictError(
          `hunk pick requires unchanged regular file mode for ${path}`
        );
      }
      const parentBlob = gitRaw(io.common, ["cat-file", "blob", inParent.oid]);
      if (parentBlob.code !== 0) {
        throw new Error(
          `git cat-file blob ${inParent.oid}: ${parentBlob.stderr}`
        );
      }
      const fixBlob = gitRaw(io.common, ["cat-file", "blob", inFix.oid]);
      if (fixBlob.code !== 0) {
        throw new Error(`git cat-file blob ${inFix.oid}: ${fixBlob.stderr}`);
      }
      const diff = gitRaw(io.common, [
        ...HUNK_DIFF_ARGS,
        parent,
        fix,
        "--",
        path,
      ]);
      if (diff.code !== 0) {
        throw new Error(`git diff ${parent} ${fix} -- ${path}: ${diff.stderr}`);
      }
      const spliced = spliceSelectedHunks(
        parentBlob.stdout,
        fixBlob.stdout,
        diff.stdout,
        selected
      );
      if (spliced === undefined) {
        throw new PickConflictError(
          `invalid or non-textual hunk selection ${path}#${selected.join("+")} in ${fix}`
        );
      }
      const hashed = gitRaw(
        io.common,
        ["hash-object", "-w", "--stdin"],
        spliced
      );
      if (hashed.code !== 0) {
        throw new Error(`git hash-object: ${hashed.stderr}`);
      }
      const blobOid = hashed.stdout.toString("utf8").trim();
      io.git(
        [
          "update-index",
          "--add",
          "--cacheinfo",
          `${inParent.mode},${blobOid},${path}`,
        ],
        undefined,
        undefined,
        env
      );
    }
    return io.git(["write-tree"], undefined, undefined, env);
  } finally {
    rmSync(indexFile, { force: true });
  }
};

/** One fix picked onto `onto` by plumbing; a whole-commit fix whose parent is `onto` is taken as is. Throws PickConflictError on merge conflict. */
const pickOnto = (
  io: Io,
  onto: string,
  fix: string,
  paths?: string[],
  hunks?: Record<string, number[]>
): string => {
  const parent = io.git(["rev-parse", `${fix}^`]);
  const scopedPaths =
    paths !== undefined && paths.length > 0
      ? canonicalPickPaths(paths)
      : undefined;
  const scopedHunks =
    hunks !== undefined && Object.keys(hunks).length > 0
      ? canonicalPickHunks(hunks)
      : undefined;
  if (
    parent === onto &&
    scopedPaths === undefined &&
    scopedHunks === undefined
  ) {
    return fix;
  }
  const source =
    scopedPaths === undefined && scopedHunks === undefined
      ? fix
      : scopedTreeOf(io, parent, fix, scopedPaths ?? [], scopedHunks ?? []);
  let treeOut: string;
  try {
    treeOut = io.git([
      "merge-tree",
      "--write-tree",
      "--merge-base",
      parent,
      onto,
      source,
    ]);
  } catch (error) {
    const detail = String(error);
    if (detail.includes("CONFLICT")) {
      throw new PickConflictError(detail);
    }
    throw error;
  }
  const tree = treeOut.split("\n")[0] ?? "";
  const message = io.git(["log", "-1", "--format=%B", fix]);
  // Preserve fix identity and timestamps so re-picking the same prefix yields the same SHA across rounds.
  const [an = "", ae = "", ad = "", cn = "", ce = "", cd = ""] = io
    .git(["log", "-1", "--format=%an%x1f%ae%x1f%aI%x1f%cn%x1f%ce%x1f%cI", fix])
    .split("\x1f");
  const trailerLines = [`${PICK_TRAILER}: ${fix}`];
  if (scopedPaths !== undefined) {
    trailerLines.push(`${PICK_PATHS_TRAILER}: ${scopedPaths.join(", ")}`);
  }
  if (scopedHunks !== undefined) {
    trailerLines.push(`${PICK_HUNKS_TRAILER}: ${formatPickHunks(scopedHunks)}`);
  }
  return io.git(
    [
      "commit-tree",
      tree,
      "-p",
      onto,
      "-m",
      `${message}\n\n${trailerLines.join("\n")}`,
    ],
    undefined,
    undefined,
    {
      GIT_AUTHOR_DATE: ad,
      GIT_AUTHOR_EMAIL: ae,
      GIT_AUTHOR_NAME: an,
      GIT_COMMITTER_DATE: cd,
      GIT_COMMITTER_EMAIL: ce,
      GIT_COMMITTER_NAME: cn,
    }
  );
};

interface FixScope {
  hunks: Map<string, Set<number>>;
  paths: Set<string>;
}

/**
 * The repaired batch's own candidate: its pin plus only its fixes, picked in main's first-parent order (a fix already in
 * the pin is skipped). Returns `conflict` for genuine merge conflicts / merge commits / off-first-parent fixes, and
 * `infra` for transient Git failures so infrastructure errors never consume the repair budget.
 */
const pickedCandidateOf = (
  io: Io,
  pin: string,
  causes: RepairCause[],
  main: string
): PickResult => {
  // null = whole commit; FixScope = union of whole-file paths and per-file hunks (whole-file subsumes hunks on same path).
  const scopeBySha = new Map<string, FixScope | null>();
  for (const cause of causes) {
    if (cause.status !== "fixed") {
      continue;
    }
    const causePaths =
      cause.paths !== undefined && cause.paths.length > 0
        ? cause.paths
        : undefined;
    const causeHunks =
      cause.hunks !== undefined && Object.keys(cause.hunks).length > 0
        ? cause.hunks
        : undefined;
    for (const raw of cause.landed ?? []) {
      let sha: string;
      try {
        sha = io.git(["rev-parse", "--verify", `${raw}^{commit}`]);
      } catch (error) {
        return {
          detail: `could not resolve commit: ${String(error)}`,
          kind: "infra",
          sha: raw,
        };
      }
      if (io.gitOk(["merge-base", "--is-ancestor", sha, pin])) {
        continue;
      }
      if (causePaths === undefined && causeHunks === undefined) {
        scopeBySha.set(sha, null);
        continue;
      }
      const existing = scopeBySha.get(sha);
      if (existing === null) {
        continue;
      }
      const scope: FixScope = existing ?? {
        hunks: new Map<string, Set<number>>(),
        paths: new Set<string>(),
      };
      for (const path of causePaths ?? []) {
        scope.paths.add(path);
        scope.hunks.delete(path);
      }
      for (const [path, nums] of Object.entries(causeHunks ?? {})) {
        if (scope.paths.has(path)) {
          continue;
        }
        const bucket = scope.hunks.get(path) ?? new Set<number>();
        for (const n of nums) {
          bucket.add(n);
        }
        scope.hunks.set(path, bucket);
      }
      scopeBySha.set(sha, scope);
    }
  }
  const uniqueFixes = [...scopeBySha.keys()];
  let line: string[];
  try {
    line = firstParentLineOf(io, pin, main);
  } catch (error) {
    return {
      detail: `could not read first-parent line: ${String(error)}`,
      kind: "infra",
      sha: pin,
    };
  }
  const firstParentSet = new Set(line);
  const offLine = uniqueFixes.find(
    (sha: string): boolean => !firstParentSet.has(sha)
  );
  if (offLine !== undefined) {
    return {
      detail: "not on main's first-parent line after the pinned snapshot",
      kind: "conflict",
      sha: offLine,
    };
  }
  const ordered = line.filter((sha: string) => uniqueFixes.includes(sha));
  for (const fix of ordered) {
    let parents: string[];
    try {
      parents = io.git(["rev-list", "--parents", "-n", "1", fix]).split(" ");
    } catch (error) {
      return {
        detail: `could not inspect commit parents: ${String(error)}`,
        kind: "infra",
        sha: fix,
      };
    }
    if (parents.length !== 2) {
      return {
        detail: "merge commit cannot be cherry-picked onto the pinned snapshot",
        kind: "conflict",
        sha: fix,
      };
    }
  }
  let candidate = pin;
  for (const fix of ordered) {
    const scope = scopeBySha.get(fix);
    const paths =
      scope === null || scope === undefined || scope.paths.size === 0
        ? undefined
        : [...scope.paths];
    const hunks =
      scope === null || scope === undefined || scope.hunks.size === 0
        ? undefined
        : Object.fromEntries(
            [...scope.hunks.entries()].map(([p, nums]): [string, number[]] => [
              p,
              [...nums],
            ])
          );
    try {
      candidate = pickOnto(io, candidate, fix, paths, hunks);
    } catch (error) {
      return {
        detail: String(error),
        kind: error instanceof PickConflictError ? "conflict" : "infra",
        sha: fix,
      };
    }
  }
  return { kind: "picked", sha: candidate };
};

/**
 * What a due batch pins. A repaired batch whose production stayed put stays frozen on its pin plus its own picked
 * fixes, so main's newer landings never enter it; a pick failure returns `pickFailure` instead of expanding to wider
 * main. Only when production moved (an emergency hotfix) does it fall back to the first fold holding production.
 */
const promotionRecheckOf = (
  io: Io,
  state: PromotionState,
  tips: Tips
): { main?: string; pickFailure?: PickFailure; pinned?: string } => {
  const { pinned, repair } = state;
  if (
    state.recheck !== undefined &&
    pinned !== undefined &&
    repair !== undefined
  ) {
    if (tips.production === state.base) {
      const picked = pickedCandidateOf(io, pinned, repair.causes, tips.main);
      if (picked.kind === "picked") {
        // The picked candidate exists only in this checkout until pushed: a local ref keeps gc from pruning it.
        io.git(["update-ref", PICKED_REF, picked.sha]);
        return { main: picked.sha, pinned };
      }
      dropPickedRef(io);
      return {
        pickFailure: {
          detail: picked.detail,
          kind: picked.kind,
          sha: picked.sha,
        },
        pinned,
      };
    }
    dropPickedRef(io);
    const snapshot =
      firstFixedSnapshot(io, repair.causes, pinned, tips.main) ?? pinned;
    return { main: recheckWithProduction(io, snapshot, tips) };
  }
  return { main: recheckWithProduction(io, state.recheck, tips) };
};

/** A picked candidate's push runs the pre-push hook's privacy scan: bounded, then infrastructure. */
const PUSH_TIMEOUT_MINUTES = 5;
const MINUTE = 60_000;
const PUSH_TIMEOUT_MS: number = PUSH_TIMEOUT_MINUTES * MINUTE;

/** Pushes a picked candidate, which exists only in the promoter's checkout, to its branch. "" when pushed, else why not. */
const pushCandidate = (io: Io, candidate: string, branch: string): string => {
  try {
    io.git(
      ["push", "--quiet", "origin", `${candidate}:refs/heads/${branch}`],
      undefined,
      PUSH_TIMEOUT_MS
    );
    return "";
  } catch (error) {
    return `could not push the picked candidate: ${String(error)}`;
  }
};

const rangeCommits = (
  io: Io,
  base: string,
  head: string
): { body: string; parents: number; sha: string; subject: string }[] =>
  io
    .git(["log", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", `${base}..${head}`])
    .split("\x1e")
    .map((r: string): string => r.trim())
    .filter(Boolean)
    .map((r: string) => {
      const [sha = "", parents = "", subject = "", body = ""] = r.split("\x1f");
      return {
        body,
        parents: parents.split(" ").filter(Boolean).length,
        sha,
        subject,
      };
    });

/** Pins main as the candidate, listing (never blocking on) commits no door traced. */
const pinCandidate = async (
  io: Io,
  state: PromotionState,
  tips: { main: string; production: string }
): Promise<PromotionState> => {
  const commits = rangeCommits(io, tips.production, tips.main);
  const pushed = io.pushed();
  const untraced = untracedOf(commits, (sha: string): boolean =>
    pushed.has(sha)
  );
  // Listed, never blocking (as merge-trace.ts): a GitHub merge-button merge can't be repaired, and the full
  // verification and the verifier approval below cover the whole range either way.
  if (untraced.length > 0) {
    await io.log(
      `untraced on main: ${untraced.map((c: { sha: string }): string => c.sha.slice(0, SHORT_SHA)).join(", ")}`
    );
  }
  const { fromVersion, version } = nextVersionsOf(io);
  return save(io, {
    ...state,
    approval: undefined,
    recheck: undefined,
    base: tips.production,
    branch: `promote/v${version}`,
    candidate: tips.main,
    fromVersion,
    title: promotionTitleOf(version, commits.length),
    version,
    lastStart: io.now(),
    phase: "approval",
    localRetried: undefined,
    run: undefined,
  });
};

export type { PickFailure };
export {
  canonicalPickHunks,
  canonicalPickPaths,
  compareUtf8,
  dropPickedRef,
  firstFixedSnapshot,
  formatPickHunks,
  heldCaseFixesOf,
  heldCasesRecheckOf,
  HUNK_DIFF_ARGS,
  isValidHunkPickPath,
  isValidPickPath,
  parsePickHunks,
  parsePickPaths,
  PICK_HUNKS_TRAILER,
  PICK_PATHS_TRAILER,
  PICK_TRAILER,
  PICKED_REF,
  pinCandidate,
  promotionRecheckOf,
  pushCandidate,
  REGULAR_FILE_MODES,
  spliceSelectedHunks,
};
