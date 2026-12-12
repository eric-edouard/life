// The trees `bun run check` passed on, kept under the git common dir so every worktree shares them: a push whose clean
// tree already passed runs only the steps that read data outside the tree (the pre-push hook).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, gitOut } from "@life/server/src/core/git";
import { withSyncLock } from "@life/server/src/core/lock";
import { isSwiftFile } from "./check-scope";

/** HEAD's tree when the working tree is clean (untracked files count as changes); null otherwise. */
export const readCleanTree = (cwd: string): string | null =>
  gitOut(cwd, ["status", "--porcelain", "--untracked-files=normal"]) === ""
    ? gitOut(cwd, ["rev-parse", "HEAD^{tree}"])
    : null;

// One git call per checkout, not per read (a loaded Mac made each one slow).
const files = new Map<string, string>();
const passedFile = (cwd: string): string => {
  const file =
    files.get(cwd) ??
    join(
      gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      "life-check-passed"
    );
  files.set(cwd, file);
  return file;
};

const readPassed = (cwd: string): string[] => {
  try {
    return readFileSync(passedFile(cwd), "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

// An entry records a clean tree, whether it was a full check, the platform it ran on, and whether Swift ran:
// `<tree> full=<0|1> platform=<platform> swift=<0|1>`. Every tree is kept: the merge door reads a head's whole pass
// however many trees passed since (`hasPassedWhole`).
export interface CheckRun {
  full: boolean;
  platform?: NodeJS.Platform;
  swift?: boolean;
}

interface PassedEntry {
  full: boolean;
  platform: NodeJS.Platform;
  swift: boolean;
  tree: string;
}

const WHITESPACE = /\s+/u;

const ENTRY_KEYS = new Set(["full", "platform", "swift"]);

const parseMeta = (
  parts: string[]
): { full: boolean; platform: NodeJS.Platform; swift: boolean } | undefined => {
  const kv = new Map<string, string>();
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq === -1) {
      return undefined;
    }
    const key = part.slice(0, eq);
    if (!ENTRY_KEYS.has(key)) {
      return undefined;
    }
    kv.set(key, part.slice(eq + 1));
  }
  const full = kv.get("full");
  const platform = kv.get("platform");
  const swift = kv.get("swift");
  if (
    !platform ||
    (full !== "0" && full !== "1") ||
    (swift !== "0" && swift !== "1")
  ) {
    return undefined;
  }
  return {
    full: full === "1",
    platform: platform as NodeJS.Platform,
    swift: swift === "1",
  };
};

const parseEntry = (line: string): PassedEntry | undefined => {
  const [tree, ...rest] = line.trim().split(WHITESPACE);
  if (!tree) {
    return undefined;
  }
  const meta = parseMeta(rest);
  return meta ? { ...meta, tree } : undefined;
};

const formatEntry = (entry: PassedEntry): string =>
  `${entry.tree} full=${entry.full ? 1 : 0} platform=${entry.platform} swift=${entry.swift ? 1 : 0}`;

const normalizeRun = (
  run: boolean | CheckRun
): { full: boolean; platform: NodeJS.Platform; swift: boolean } => {
  if (typeof run === "boolean") {
    const { platform } = process;
    return { full: run, platform, swift: run && platform === "darwin" };
  }
  const platform = run.platform ?? process.platform;
  return {
    full: run.full,
    platform,
    swift: run.swift ?? (run.full && platform === "darwin"),
  };
};

/** Why the macOS Swift steps are skipped for this run, or null when they must run. */
export const swiftSkipReason = ({
  changed,
  full,
  isSwiftRead,
  landing = false,
  platform = process.platform,
}: {
  changed: string[] | null;
  full: boolean;
  isSwiftRead: (file: string) => boolean;
  landing?: boolean;
  platform?: NodeJS.Platform;
}): string | null => {
  if (platform !== "darwin") {
    return "needs macOS";
  }
  if (full) {
    return null;
  }
  if (changed && !changed.some(isSwiftRead)) {
    return "no change to the phone, the helper or what they read";
  }
  if (landing) {
    return null;
  }
  // A branch's pushes before it lands (owner's yes of 21 Nov): the Swift builds run once, on the landing push.
  return "runs on the landing push (or --full)";
};

/** The Mac's Swift targets (Life.app and the voice's Mac helper): a branch push builds and tests those its diff touches,
 * as a push touching the phone compiles it; the rest of Swift waits for the landing push. */
const MAC_TARGETS = ["swift test life", "swift test mac"] as const;

/** The Mac Swift targets a push runs although Swift is skipped: those `changedFiles` touch, on macOS. Pure. */
export const macPushTargetsOf = (
  changedFiles: string[],
  targets: Record<(typeof MAC_TARGETS)[number], (file: string) => boolean>,
  platform: NodeJS.Platform = process.platform
): ("swift test mac" | "swift test life")[] =>
  platform === "darwin"
    ? MAC_TARGETS.filter(
        (name: "swift test mac" | "swift test life"): boolean =>
          changedFiles.some(targets[name])
      )
    : [];

/** Whether `tree` passed with at least the requested scope, platform, and Swift coverage. */
export const hasPassed = (
  cwd: string,
  tree: string,
  run: boolean | CheckRun
): boolean => {
  const need = normalizeRun(run);
  const kept = readPassed(cwd)
    .map(parseEntry)
    .filter((e: PassedEntry | undefined): e is PassedEntry => e !== undefined);
  return kept.some((entry: PassedEntry): boolean => {
    if (entry.tree !== tree) {
      return false;
    }
    if (need.full && !entry.full) {
      return false;
    }
    if (need.swift && !entry.swift) {
      return false;
    }
    // An entry from another platform never satisfies this one's check.
    return entry.platform === need.platform;
  });
};

/**
 * Whether `tree` passed the whole check: the merge door's evidence (`scripts/doors/merge-pr.ts`). Any platform, unless
 * the PR touches Swift or what its tests read (`swift`): then only a macOS whole pass that ran Swift counts.
 */
export const hasPassedWhole = (
  cwd: string,
  tree: string,
  { swift = false }: { swift?: boolean | undefined } = {}
): boolean =>
  readPassed(cwd).some((line: string): boolean => {
    const entry = parseEntry(line);
    return (
      entry !== undefined &&
      entry.tree === tree &&
      entry.full &&
      (!swift || (entry.swift && entry.platform === "darwin"))
    );
  });

/** Records a passed tree, one entry per tree, serialized across concurrent checks. */
export const recordPassed = (
  cwd: string,
  tree: string,
  run: boolean | CheckRun
): void => {
  const file = passedFile(cwd);
  withSyncLock(`${file}.lock`, (): void => {
    const recorded = normalizeRun(run);
    const before = readPassed(cwd)
      .map(parseEntry)
      .filter(
        (e: PassedEntry | undefined): e is PassedEntry => e !== undefined
      );
    const existing = before.find((e: PassedEntry): boolean => e.tree === tree);
    // One entry per tree; merge stronger flags when the platform matches, otherwise keep the new platform's record.
    const entry: PassedEntry =
      existing && existing.platform === recorded.platform
        ? {
            full: existing.full || recorded.full,
            platform: recorded.platform,
            swift: existing.swift || recorded.swift,
            tree,
          }
        : { ...recorded, tree };
    const kept = [
      ...before
        .filter((e: PassedEntry): boolean => e.tree !== tree)
        .map(formatEntry),
      formatEntry(entry),
    ];
    writeFileSync(file, `${kept.join("\n")}\n`);
  });
};

/** The branch diff and untracked files the check and its queue coverage both use; null without a comparison base. */
export const readCheckChanges = (
  cwd: string
): {
  baseRef: string;
  changed: string[] | null;
} => {
  const base = git(cwd, ["merge-base", "origin/main", "HEAD"]);
  const baseRef = base.exitCode === 0 ? base.stdout.toString().trim() : "";
  const changed = baseRef
    ? [
        ...new Set(
          [
            ...gitOut(cwd, [
              "diff",
              "--no-renames",
              "--name-only",
              baseRef,
            ]).split("\n"),
            ...gitOut(cwd, [
              "ls-files",
              "--others",
              "--exclude-standard",
            ]).split("\n"),
          ].filter(Boolean)
        ),
      ]
    : null;
  return { baseRef, changed };
};

/** Queue only after asking for the exact coverage this invocation needs. Detailed scoped setup runs inside the lane. */
export const checkLaneOf = (
  cwd: string,
  opts: {
    full: boolean;
    landing: boolean;
    unlessPassed: boolean;
    platform?: NodeJS.Platform;
  }
): "" | "light" | "land" => {
  const platform = opts.platform ?? process.platform;
  const tree = opts.unlessPassed ? readCleanTree(cwd) : null;
  let changed: string[] | null = null;
  if (
    tree !== null &&
    tree.length > 0 &&
    platform === "darwin" &&
    opts.landing &&
    !opts.full
  ) {
    ({ changed } = readCheckChanges(cwd));
  }
  const isSwiftRead = isSwiftFile;
  const swift =
    swiftSkipReason({
      changed,
      full: opts.full,
      isSwiftRead,
      landing: opts.landing,
      platform,
    }) === null;
  if (
    tree !== null &&
    tree.length > 0 &&
    hasPassed(cwd, tree, { full: opts.full || opts.landing, platform, swift })
  ) {
    return "light";
  }
  return opts.landing ? "land" : "";
};

/** Only identical clean trees can reuse the exact preflight commands that passed before queueing. */
export const reusablePreflightOf = (
  tree: string | null,
  preflightTree: string | undefined,
  checked: string | undefined
): string[] =>
  tree !== undefined && tree === preflightTree
    ? (checked ?? "").split(",").filter(Boolean)
    : [];
