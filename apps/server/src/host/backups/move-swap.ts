import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { stageBeside, whileBusy } from "../../core/files";
import { pathInside } from "../../core/path-inside";
import { EMBEDDED_T3_BASE, LIFE_STATE_DIR } from "../../core/paths";
import { slashed } from "../../core/platform";
import { SECRET_DIRS, SECRETS } from "../../core/secret";
import { isEmpty } from "../setup/init";
import type { Install } from "./restore";

// Move swap & atomic rollback helpers for both parked-return swaps and fresh-install restores:
// - Parked return: moves existing data/, non-preserved state/, archive/, and voice into per-target sibling dirs
//   (same filesystem -> zero EXDEV) while keeping local SECRETS, SECRET_DIRS, and EMBEDDED_T3_BASE untouched in place.
//   Any mid-swap failure rolls back already-moved entries immediately and never deletes staging dirs if rollback fails.
// - Fresh install: cleans up newly written data/, non-preserved state/, archive/, and voice on failure so retries
//   never get stuck on `already_active`.

const VOICE_FILES_TO_SWAP = [
  "archive.sqlite",
  "archive.sqlite-wal",
  "archive.sqlite-shm",
  "archive.sqlite-journal",
  "audio",
] as const;

export interface PreservedStatePaths {
  preservedAncestors: ReadonlySet<string>;
  preservedRel: ReadonlySet<string>;
}

/** Computes relative paths inside `stateDir` that stay untouched during a parked-return swap, plus their ancestor dirs. */
export function preservedStatePathsOf(stateDir: string): PreservedStatePaths {
  const preservedRel = new Set<string>();
  const preservedAncestors = new Set<string>();
  const candidates = [
    ...Object.values(SECRETS),
    ...Object.values(SECRET_DIRS),
    EMBEDDED_T3_BASE,
  ];
  for (const abs of candidates) {
    const rel = pathInside(LIFE_STATE_DIR, abs);
    if (rel === null || rel === "") {
      continue;
    }
    const normalized = slashed(rel);
    preservedRel.add(normalized);
    let parent = slashed(dirname(normalized));
    while (parent !== "." && parent !== "") {
      preservedAncestors.add(parent);
      parent = slashed(dirname(parent));
    }
  }
  mkdirSync(stateDir, { recursive: true });
  return { preservedAncestors, preservedRel };
}

function parkNonPreservedState(
  stateDir: string,
  backupDir: string,
  preserved: PreservedStatePaths,
  relDir = ""
): void {
  const current = relDir ? join(stateDir, relDir) : stateDir;
  if (!existsSync(current)) {
    return;
  }
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (preserved.preservedRel.has(rel)) {
      continue;
    }
    if (preserved.preservedAncestors.has(rel) && entry.isDirectory()) {
      parkNonPreservedState(stateDir, backupDir, preserved, rel);
      continue;
    }
    const src = join(stateDir, rel);
    const dst = join(backupDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    whileBusy(() => renameSync(src, dst));
  }
}

function cleanNonPreservedState(
  stateDir: string,
  preserved: PreservedStatePaths,
  relDir = ""
): void {
  const current = relDir ? join(stateDir, relDir) : stateDir;
  if (!existsSync(current)) {
    return;
  }
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (preserved.preservedRel.has(rel)) {
      continue;
    }
    if (preserved.preservedAncestors.has(rel) && entry.isDirectory()) {
      cleanNonPreservedState(stateDir, preserved, rel);
      continue;
    }
    whileBusy(() =>
      rmSync(join(stateDir, rel), { force: true, recursive: true })
    );
  }
}

function restoreParkedStateDir(
  backupDir: string,
  stateDir: string,
  relDir = ""
): void {
  const current = relDir ? join(backupDir, relDir) : backupDir;
  if (!existsSync(current)) {
    return;
  }
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    const src = join(backupDir, rel);
    const dst = join(stateDir, rel);
    if (entry.isDirectory() && existsSync(dst)) {
      restoreParkedStateDir(backupDir, stateDir, rel);
      continue;
    }
    mkdirSync(dirname(dst), { recursive: true });
    whileBusy(() => renameSync(src, dst));
  }
}

function moveVoiceEntries(
  fromDir: string,
  toDir: string,
  renameFn: typeof renameSync = renameSync
): void {
  for (const name of VOICE_FILES_TO_SWAP) {
    const src = join(fromDir, name);
    if (!existsSync(src)) {
      continue;
    }
    mkdirSync(toDir, { recursive: true });
    whileBusy(() => renameFn(src, join(toDir, name)));
  }
}

function cleanVoiceEntries(dir: string): void {
  for (const name of VOICE_FILES_TO_SWAP) {
    const target = join(dir, name);
    if (existsSync(target)) {
      whileBusy(() => rmSync(target, { force: true, recursive: true }));
    }
  }
}

function hasVoiceEntries(dir: string): boolean {
  return VOICE_FILES_TO_SWAP.some((name) => existsSync(join(dir, name)));
}

function restoreSingleTarget(
  asidePath: string,
  childName: string,
  dest: string
) {
  const parkedCopy = join(asidePath, childName);
  if (!existsSync(parkedCopy)) {
    return;
  }
  if (existsSync(dest)) {
    whileBusy(() => rmSync(dest, { force: true, recursive: true }));
  }
  whileBusy(() => renameSync(parkedCopy, dest));
}

export interface MoveSwapHandle {
  dispose: () => Promise<void>;
  /** Records that `voice-server import` succeeded over a verified empty/bootstrap fresh destination. */
  markVoiceImported: () => void;
  parkVoice: (voiceSupportDir: string) => Promise<void>;
  rollback: () => void;
}

/**
 * Prepares swap/rollback protection for a restore:
 * - When `parked` is true: parks existing `data/`, non-preserved `state/`, `archive/` (and optionally Voice) into
 *   per-target sibling dirs, rolling back immediately if any move fails mid-way.
 * - When `parked` is false (fresh install): tracks newly written targets so rollback cleans up partial installs cleanly.
 */
export async function beginMoveSwap(
  install: Install,
  parked: boolean,
  renameFn: typeof renameSync = renameSync
): Promise<MoveSwapHandle> {
  const preserved = preservedStatePathsOf(install.state);
  let voiceSupportDir: string | undefined;

  if (!parked) {
    const hadArchive = !isEmpty(install.archive);
    const hadData = !isEmpty(install.data);
    let hadPreexistingVoice = false;
    let voiceImportSucceeded = false;
    return {
      dispose: () => Promise.resolve(),
      markVoiceImported: () => {
        voiceImportSucceeded = true;
      },
      parkVoice: (supportDir: string) => {
        // Fresh install: keep preexisting Voice files IN PLACE so `voice-server import --replace-bootstrap`
        // inspects the real destination DB via `assertEmptyArchive` without `apps/server` touching SQLite.
        voiceSupportDir = supportDir;
        hadPreexistingVoice = hasVoiceEntries(supportDir);
        return Promise.resolve();
      },
      rollback: () => {
        // Never delete preexisting Voice files on a failed import; only clean newly written Voice entries
        // when `import` actually succeeded over a verified empty/bootstrap destination (e.g. post-import commit failure)
        // or when no Voice files existed beforehand.
        if (
          voiceSupportDir !== undefined &&
          existsSync(voiceSupportDir) &&
          (voiceImportSucceeded || !hadPreexistingVoice)
        ) {
          cleanVoiceEntries(voiceSupportDir);
        }
        cleanNonPreservedState(install.state, preserved);
        if (!hadData && existsSync(install.data)) {
          whileBusy(() =>
            rmSync(install.data, { force: true, recursive: true })
          );
        }
        if (!hadArchive && existsSync(install.archive)) {
          whileBusy(() =>
            rmSync(install.archive, { force: true, recursive: true })
          );
        }
      },
    };
  }

  const dataAside = await stageBeside(install.data);
  const stateAside = await stageBeside(install.state);
  const archiveAside = await stageBeside(install.archive);
  let voiceAside: Awaited<ReturnType<typeof stageBeside>> | undefined;
  let touchedVoice = false;
  let stateParkDone = false;
  let voiceParkDone = false;

  const dispose = async () => {
    await dataAside[Symbol.asyncDispose]();
    await stateAside[Symbol.asyncDispose]();
    await archiveAside[Symbol.asyncDispose]();
    await voiceAside?.[Symbol.asyncDispose]();
  };

  const rollback = () => {
    if (touchedVoice && voiceAside && voiceSupportDir !== undefined) {
      // Only wipe target voice entries if parkVoice finished (so newly imported files may exist);
      // on a mid-park failure, keep un-parked originals (e.g. audio/) untouched and move parked ones back.
      if (voiceParkDone) {
        cleanVoiceEntries(voiceSupportDir);
      }
      moveVoiceEntries(voiceAside.path, voiceSupportDir);
    }
    if (stateParkDone) {
      cleanNonPreservedState(install.state, preserved);
    }
    restoreParkedStateDir(stateAside.path, install.state);
    restoreSingleTarget(dataAside.path, "data", install.data);
    restoreSingleTarget(archiveAside.path, "archive", install.archive);
  };

  try {
    if (existsSync(install.data)) {
      whileBusy(() => renameSync(install.data, join(dataAside.path, "data")));
    }
    if (existsSync(install.archive)) {
      whileBusy(() =>
        renameSync(install.archive, join(archiveAside.path, "archive"))
      );
    }
    parkNonPreservedState(install.state, stateAside.path, preserved);
    stateParkDone = true;
  } catch (error) {
    // Roll back anything already moved; only dispose staging dirs if rollback succeeded cleanly.
    let rolledBack = false;
    try {
      rollback();
      rolledBack = true;
    } finally {
      if (rolledBack) {
        await dispose();
      }
    }
    throw error;
  }

  return {
    dispose,
    markVoiceImported: () => undefined,
    parkVoice: async (supportDir: string) => {
      if (!existsSync(supportDir)) {
        return;
      }
      voiceSupportDir = supportDir;
      voiceAside = await stageBeside(supportDir);
      // Mark touched BEFORE moving the first entry so a partial EBUSY failure moves parked entries back without deleting un-parked originals.
      touchedVoice = true;
      moveVoiceEntries(supportDir, voiceAside.path, renameFn);
      voiceParkDone = true;
    },
    rollback,
  };
}
