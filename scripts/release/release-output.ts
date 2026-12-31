// Non-personal release output (`ota`, `dsyms`, `mac-build`, `install-build`) lives in one folder beside Life's own
// folder (`~/Library/Application Support/Life Release`) so Life's encrypted volume holds only the owner's life.
// Existing output moves once on the first run via one same-volume rename; if that fails, the old folder stays untouched.

import type { Stats } from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  renameSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const RELEASE_OUTPUT_DIR_NAME = "Life Release";

export type ReleaseOutputKind = "ota" | "dsyms" | "mac-build" | "install-build";

export interface ReleaseOutputMoveOptions {
  home?: string;
  /** Old path for repo-relative build trees (e.g. `<repo>/derived/install-build`). */
  legacyPath?: string;
  /** Leave a symlink at the old path so a running OTA server still finds its build until restarted. */
  linkLegacy?: boolean;
  log?: (message: string) => void;
  rename?: (from: string, to: string) => void;
  symlink?: (target: string, path: string) => void;
}

/** Root folder for non-personal release output, outside Life's folder. */
export const releaseOutputRoot = (home: string = homedir()): string =>
  join(home, "Library/Application Support", RELEASE_OUTPUT_DIR_NAME);

/** Path for one kind of release output without moving anything. */
export const releaseOutputPath = (
  kind: ReleaseOutputKind,
  home: string = homedir()
): string => join(releaseOutputRoot(home), kind);

const legacyVoiceOutputPath = (
  kind: "ota" | "dsyms",
  home: string = homedir()
): string => join(home, "Library/Application Support/Life/voice", kind);

/**
 * Returns the folder for `kind`, moving existing output once from its legacy path if the new folder does not exist.
 * For `ota`, a temporary symlink at the old path keeps an already-running `serve.ts` serving downloads until
 * `install-phone-ota.ts` restarts launchd from the new path and calls `removeLegacyOtaLink`.
 */
export function releaseOutputDir(
  kind: ReleaseOutputKind,
  opts: ReleaseOutputMoveOptions = {}
): string {
  const home = opts.home ?? homedir();
  const target = releaseOutputPath(kind, home);
  const legacy =
    opts.legacyPath ??
    (kind === "ota" || kind === "dsyms"
      ? legacyVoiceOutputPath(kind, home)
      : undefined);
  if (legacy === undefined || existsSync(target)) {
    return target;
  }
  let legacyStat: Stats;
  try {
    legacyStat = lstatSync(legacy);
  } catch {
    return target;
  }
  if (legacyStat.isSymbolicLink()) {
    return target;
  }
  const log = opts.log ?? ((msg: string) => process.stderr.write(`${msg}\n`));
  const doRename = opts.rename ?? renameSync;
  const doSymlink = opts.symlink ?? symlinkSync;
  try {
    mkdirSync(dirname(target), { recursive: true });
    doRename(legacy, target);
  } catch (error) {
    if (existsSync(target)) {
      return target;
    }
    const detail = error instanceof Error ? error.message : String(error);
    log(
      `release-output: could not move ${legacy} to ${target} (${detail}); keeping old folder untouched`
    );
    return legacy;
  }
  if (opts.linkLegacy ?? kind === "ota") {
    try {
      doSymlink(target, legacy);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      log(
        `release-output: moved ${legacy} to ${target}, but could not link old path for running server (${detail})`
      );
    }
  }
  return target;
}

/** Removes the transition symlink at `~/Library/Application Support/Life/voice/ota` once launchd serves the new path. */
export function removeLegacyOtaLink(home: string = homedir()): void {
  const legacy = legacyVoiceOutputPath("ota", home);
  try {
    if (lstatSync(legacy).isSymbolicLink()) {
      unlinkSync(legacy);
    }
  } catch {
    // Already absent or unreadable: nothing to clean up.
  }
}
