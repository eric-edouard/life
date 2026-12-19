// Shared clean checks. Only ordinary plan prose is outside the expensive input set.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { git, gitOut } from "@life/server/src/core/git";
import { sha256Hex as digest } from "@life/server/src/core/hash";
import { withSyncLock } from "@life/server/src/core/lock";

import { execSyncResult } from "../shared/script-cli";
import {
  isScriptsIsolatedLanding,
  isSwiftFile,
  readChangedPaths,
} from "./check-scope";

const SHORT_SHA_LEN = 8;

/** HEAD's tree when the working tree is clean (untracked files count as changes); null otherwise. */
export const readCleanTree = (cwd: string): string | null =>
  gitOut(cwd, ["status", "--porcelain", "--untracked-files=normal"]) === ""
    ? gitOut(cwd, ["rev-parse", "HEAD^{tree}"])
    : null;

// One git call per checkout, not per read (a loaded Mac made each one slow).
const cachePaths = new Map<string, string>();
const passedFile = (cwd: string): string => {
  const file =
    cachePaths.get(cwd) ??
    join(
      gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
      "life-check-passed"
    );
  cachePaths.set(cwd, file);
  return file;
};

const readPassed = (cwd: string): string[] => {
  try {
    return readFileSync(passedFile(cwd), "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};

export interface CheckRun {
  base?: string | undefined;
  full: boolean;
  platform?: NodeJS.Platform;
  scope?: string;
  swift?: boolean;
}

const SHA = /^[0-9a-f]{40}$/u;
const PLAN = /^100644 blob [a-f0-9]{40}\tplan\/[^/]+\.md$/u;
const material = (cwd: string, ref: string): string => {
  const root = gitOut(cwd, ["ls-tree", "-z", ref]).split("\0");
  const rest = root.filter(
    (entry: string): boolean => !entry.endsWith("\tplan")
  );
  if (rest.length !== root.length) {
    rest.push(
      ...gitOut(cwd, ["ls-tree", "-rz", ref, "--", "plan"])
        .split("\0")
        .filter((entry: string): boolean => Boolean(entry) && !PLAN.test(entry))
    );
  }
  return digest(rest.join("\0"));
};

const toolchain = (needsSwift: boolean): string[] => {
  const versions = [
    process.arch,
    Bun.version,
    process.version,
    Bun.env.NODE_OPTIONS ?? "",
    Bun.env.BUN_OPTIONS ?? "",
    Bun.env.LANG ?? "",
    Bun.env.TZ ?? "",
  ];
  if (needsSwift && process.platform === "darwin") {
    const xcode = execSyncResult(["xcodebuild", "-version"]);
    if (xcode.code !== 0) {
      throw new Error("Cannot identify Xcode");
    }
    versions.push(
      xcode.stdout,
      Bun.env.DEVELOPER_DIR ?? "",
      Bun.env.TOOLCHAINS ?? "",
      Bun.env.SDKROOT ?? ""
    );
  }
  return versions;
};

const normalizeRun = (
  raw: boolean | CheckRun
): CheckRun & { platform: NodeJS.Platform; swift: boolean } => {
  const run = typeof raw === "boolean" ? { full: raw } : raw;
  const platform = run.platform ?? process.platform;
  const swift = run.swift ?? (run.full && platform === "darwin");
  return { ...run, platform, swift };
};

// A single digest identifies one complete execution. Never union partial flags.
export const proofKey = (
  cwd: string,
  tree: string,
  raw: boolean | CheckRun
): string => {
  const { base, platform, full, swift, scope } = normalizeRun(raw);
  return digest(
    JSON.stringify([
      material(cwd, tree),
      base === undefined || base === "" ? "" : material(cwd, base),
      platform,
      toolchain(swift),
      swift,
      full ? "full" : (scope ?? "affected"),
    ])
  );
};

export const affectedRun = (
  base: string,
  files: string[],
  platform = process.platform
): CheckRun => ({
  base,
  full: false,
  platform,
  scope: isScriptsIsolatedLanding(files) ? "ota" : "affected",
  swift: platform === "darwin" && files.some(isSwiftFile),
});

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
  if (landing || changed?.some(isSwiftRead) === true) {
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

export const hasPassed = (
  cwd: string,
  tree: string,
  raw: boolean | CheckRun
): boolean => {
  const need = normalizeRun(raw);
  if (!SHA.test(tree)) {
    return false;
  }
  const keys = new Set(
    readPassed(cwd).flatMap((line: string): string[] => {
      const [original, key, ...rest] = line.split(" ");
      return original !== undefined &&
        SHA.test(original) &&
        key !== undefined &&
        rest.length === 0
        ? [key]
        : [];
    })
  );
  if (keys.size === 0) {
    return false;
  }
  const hasKey = (run: CheckRun): boolean =>
    keys.has(`v2=${proofKey(cwd, tree, run)}`);
  return (
    hasKey(need) ||
    (!need.full &&
      hasKey({ ...need, full: true, swift: need.platform === "darwin" }))
  );
};

export const hasPublicationProof = (
  cwd: string,
  tree: string,
  base: string,
  files: string[]
): boolean =>
  (!files.some(isSwiftFile) || process.platform === "darwin") &&
  hasPassed(cwd, tree, affectedRun(base, files));

export const recordPassed = (
  cwd: string,
  tree: string,
  run: boolean | CheckRun
): void => {
  const file = passedFile(cwd);
  const line = `${tree} v2=${proofKey(cwd, tree, run)}`;
  withSyncLock(`${file}.lock`, (): void => {
    const before = readPassed(cwd);
    if (!before.includes(line)) {
      writeFileSync(file, [...before, line, ""].join("\n"));
    }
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
            ...readChangedPaths(cwd, baseRef),
            ...gitOut(cwd, [
              "ls-files",
              "--others",
              "--exclude-standard",
              "-z",
            ]).split("\0"),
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
  if (!opts.full && opts.unlessPassed) {
    const tree = readCleanTree(cwd);
    const { baseRef, changed } = readCheckChanges(cwd);
    if (
      tree !== null &&
      changed &&
      hasPassed(cwd, tree, affectedRun(baseRef, changed, opts.platform))
    ) {
      return "light";
    }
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

/** Explains why `--unless-passed` could not reuse a cached proof, or empty string when reuse is not requested or hit. */
export const proofMissReasonOf = (opts: {
  baseRef: string;
  full: boolean;
  hasProof: boolean;
  scope?: string;
  swift: boolean;
  tree: string | null | undefined;
  unlessPassed: boolean;
}): string => {
  if (!opts.unlessPassed || opts.full || opts.hasProof) {
    return "";
  }
  if (opts.tree === null || opts.tree === undefined || opts.tree.length === 0) {
    return "dirty working tree (commit edits to reuse check proof)";
  }
  const base = opts.baseRef
    ? `base ${opts.baseRef.slice(0, SHORT_SHA_LEN)}, `
    : "";
  const swift = opts.swift ? ", swift" : "";
  return `no matching pass for ${opts.tree.slice(0, SHORT_SHA_LEN)} (${base}${opts.scope ?? "affected"}${swift})`;
};
