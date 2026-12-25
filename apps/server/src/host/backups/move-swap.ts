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
import type { Install } from "./restore";

// Parked-return swap & atomic rollback helpers for moving Life back onto a previously configured computer.
// Keeps machine-local SECRETS, SECRET_DIRS, and EMBEDDED_T3_BASE untouched in place while parking data/,
// non-preserved state/, archive/, and voice entries into per-target sibling directories (same filesystem -> zero EXDEV).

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

function moveVoiceEntries(fromDir: string, toDir: string): string[] {
  const moved: string[] = [];
  for (const name of VOICE_FILES_TO_SWAP) {
    const src = join(fromDir, name);
    if (!existsSync(src)) {
      continue;
    }
    mkdirSync(toDir, { recursive: true });
    whileBusy(() => renameSync(src, join(toDir, name)));
    moved.push(name);
  }
  return moved;
}

function cleanVoiceEntries(dir: string): void {
  for (const name of VOICE_FILES_TO_SWAP) {
    const target = join(dir, name);
    if (existsSync(target)) {
      whileBusy(() => rmSync(target, { force: true, recursive: true }));
    }
  }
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

export interface ParkedSwapHandle {
  dispose: () => Promise<void>;
  parkVoice: (voiceSupportDir: string) => Promise<void>;
  rollback: () => void;
}

/**
 * Parks existing `data/`, non-preserved `state/`, `archive/` (and optionally Voice) into per-target sibling
 * directories on the same filesystem, returning rollback + dispose handles.
 */
export async function beginParkedSwap(
  install: Install
): Promise<ParkedSwapHandle> {
  const preserved = preservedStatePathsOf(install.state);
  const dataAside = await stageBeside(install.data);
  const stateAside = await stageBeside(install.state);
  const archiveAside = await stageBeside(install.archive);
  let voiceAside: Awaited<ReturnType<typeof stageBeside>> | undefined;
  let voiceSupportDir: string | undefined;
  let swappedVoice = false;

  if (existsSync(install.data)) {
    whileBusy(() => renameSync(install.data, join(dataAside.path, "data")));
  }
  if (existsSync(install.archive)) {
    whileBusy(() =>
      renameSync(install.archive, join(archiveAside.path, "archive"))
    );
  }
  parkNonPreservedState(install.state, stateAside.path, preserved);

  return {
    dispose: async () => {
      await dataAside[Symbol.asyncDispose]();
      await stateAside[Symbol.asyncDispose]();
      await archiveAside[Symbol.asyncDispose]();
      await voiceAside?.[Symbol.asyncDispose]();
    },
    parkVoice: async (supportDir: string) => {
      if (!existsSync(supportDir)) {
        return;
      }
      voiceSupportDir = supportDir;
      voiceAside = await stageBeside(supportDir);
      swappedVoice = moveVoiceEntries(supportDir, voiceAside.path).length > 0;
    },
    rollback: () => {
      if (swappedVoice && voiceAside && voiceSupportDir !== undefined) {
        cleanVoiceEntries(voiceSupportDir);
        moveVoiceEntries(voiceAside.path, voiceSupportDir);
      }
      cleanNonPreservedState(install.state, preserved);
      restoreParkedStateDir(stateAside.path, install.state);
      restoreSingleTarget(dataAside.path, "data", install.data);
      restoreSingleTarget(archiveAside.path, "archive", install.archive);
    },
  };
}
