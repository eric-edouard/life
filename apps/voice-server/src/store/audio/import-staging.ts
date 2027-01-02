// SQLite `application_id` import staging and recoverable purge-manifest cleanup for `computer:*` audio.
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { isCheckoutInAppMachineDir } from "@life/server/src/core/helper-environment";
import { openReadOnly } from "@life/server/src/core/sqlite";
import { COMPUTER_CALL_AUDIO_PURGE_PENDING } from "@voice/db";

import { readReferencedAudioKeys } from "../housekeeping/archive";
import { keyPath } from "./audio-store";

const COMPUTER_AUDIO_SUBDIRS = ["blocks", "fragments", "pages"] as const;
/** Beside `archive.sqlite` while `importArchive` has installed audio but has not yet renamed the DB into place. */
const IMPORT_AUDIO_STAGED = "import-audio.staged.json";

/** Stamps `side.db` with a unique nonzero SQLite `application_id` before audio/DB rename so an intervening boot can prove commit. */
export function stampImportId(databasePath: string, importId: number): void {
  if (!Number.isInteger(importId) || importId <= 0 || importId > 0x7fffffff) {
    throw new Error(`Invalid importId: ${String(importId)}`);
  }
  const db = new Database(databasePath, { readwrite: true });
  try {
    db.run(`pragma application_id = ${importId}`);
  } finally {
    db.close(true);
  }
}

export async function markImportAudioStaged(
  dbDir: string,
  importId: number
): Promise<void> {
  const path = join(dbDir, IMPORT_AUDIO_STAGED);
  const partial = `${path}.${randomUUID()}.partial`;
  await writeFile(
    partial,
    `${JSON.stringify({ importId, stagedAt: clock().toISOString() })}\n`
  );
  await rename(partial, path);
}

export async function clearImportAudioStaged(dbDir: string): Promise<void> {
  await rm(join(dbDir, IMPORT_AUDIO_STAGED), { force: true });
}

/**
 * Copies any staged `computer-call-audio-purge.pending.json` from `fromDir` to `toDir` with `backupDir: null`
 * (unlink on archive import). Lives here so `export.ts` stays free of whole-file `readFile` calls.
 */
export async function persistPendingPurgeManifest(
  fromDir: string,
  toDir: string
): Promise<boolean> {
  const staged = await readPendingAudioPurge(
    join(fromDir, COMPUTER_CALL_AUDIO_PURGE_PENDING)
  );
  if (!staged) {
    return false;
  }
  const dest = join(toDir, COMPUTER_CALL_AUDIO_PURGE_PENDING);
  const partial = `${dest}.${randomUUID()}.partial`;
  await writeFile(
    partial,
    `${JSON.stringify(
      {
        backupDir: null,
        createdAt: clock().toISOString(),
        keys: staged.keys ?? [],
      },
      null,
      2
    )}\n`
  );
  await rename(partial, dest);
  return true;
}

/** Reads SQLite's header `application_id` read-only (0 for ordinary/bootstrap DBs, `importId` once staged DB commits). */
function readDatabaseImportId(databasePath: string): number | null {
  let db: ReturnType<typeof openReadOnly>;
  try {
    db = openReadOnly(databasePath);
  } catch {
    return null;
  }
  try {
    const row = db
      .query<{ application_id: number }, []>("pragma application_id")
      .get();
    return row?.application_id ?? null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

async function readStagedImportId(
  stagedMarker: string
): Promise<number | null | "missing"> {
  try {
    const raw: unknown = JSON.parse(await readFile(stagedMarker, "utf-8"));
    if (typeof raw !== "object" || raw === null) {
      return null;
    }
    const id: unknown = Reflect.get(raw, "importId");
    return typeof id === "number" && Number.isInteger(id) && id > 0 ? id : null;
  } catch (error) {
    if (isMissingErr(error)) {
      return "missing";
    }
    return null;
  }
}

async function writePendingAudioPurge(
  path: string,
  manifest: { backupDir: string | null; keys: string[] }
): Promise<void> {
  const partial = `${path}.${randomUUID()}.partial`;
  await writeFile(
    partial,
    `${JSON.stringify(
      {
        backupDir: manifest.backupDir,
        createdAt: clock().toISOString(),
        keys: manifest.keys,
      },
      null,
      2
    )}\n`
  );
  await rename(partial, path);
}

interface PendingAudioPurgeManifest {
  backupDir?: string | null;
  createdAt?: string;
  keys?: string[];
}

const isMissingErr = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT";

const isExdevErr = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "EXDEV";

const isNotEmptyErr = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error.code === "ENOTEMPTY" || error.code === "EEXIST");

async function readPendingAudioPurge(
  path: string
): Promise<PendingAudioPurgeManifest | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf-8"));
    if (typeof raw !== "object" || raw === null) {
      return null;
    }
    const backupDir: unknown = Reflect.get(raw, "backupDir");
    const keys: unknown = Reflect.get(raw, "keys");
    return {
      backupDir:
        typeof backupDir === "string" || backupDir === null
          ? backupDir
          : undefined,
      keys: Array.isArray(keys)
        ? keys.filter((k): k is string => typeof k === "string")
        : [],
    };
  } catch (error) {
    if (isMissingErr(error)) {
      return null;
    }
    throw error;
  }
}

/** Verifies `key` resolves strictly inside `audioDir` without traversing or targeting any symlink. */
async function resolveUnlinkedSafeFile(
  audioDir: string,
  audioReal: string,
  key: string
): Promise<string | null> {
  const target = keyPath(audioDir, key);
  const rel = relative(audioDir, target);
  if (rel === "" || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  const parts = rel.split(sep);
  let cur = audioDir;
  for (const part of parts) {
    cur = join(cur, part);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(cur);
    } catch (error) {
      if (isMissingErr(error)) {
        return null;
      }
      throw error;
    }
    if (info.isSymbolicLink()) {
      return null;
    }
  }
  const finalInfo = await lstat(target).catch((error: unknown) => {
    if (isMissingErr(error)) {
      return null;
    }
    throw error;
  });
  if (!finalInfo || finalInfo.isSymbolicLink() || !finalInfo.isFile()) {
    return null;
  }
  const parentReal = await realpath(dirname(target));
  const inside = relative(audioReal, parentReal);
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    return null;
  }
  return target;
}

/** Scans non-symlinked `AUDIO_DIR/{blocks,fragments,pages}/computer:*` dirs without following symlinks. */
async function scanComputerCallAudioDirs(
  audioDir: string
): Promise<{ dirs: string[]; keys: string[] }> {
  const dirs: string[] = [];
  const keys: string[] = [];
  for (const sub of COMPUTER_AUDIO_SUBDIRS) {
    const subPath = join(audioDir, sub);
    const subInfo = await lstat(subPath).catch((error: unknown) => {
      if (isMissingErr(error)) {
        return null;
      }
      throw error;
    });
    if (!subInfo || subInfo.isSymbolicLink() || !subInfo.isDirectory()) {
      continue;
    }
    const entries = await readdir(subPath);
    for (const name of entries) {
      if (!name.startsWith("computer:")) {
        continue;
      }
      const dirPath = join(subPath, name);
      const dirInfo = await lstat(dirPath).catch((error: unknown) => {
        if (isMissingErr(error)) {
          return null;
        }
        throw error;
      });
      if (!dirInfo || dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
        continue;
      }
      dirs.push(dirPath);
      const stack: { abs: string; rel: string }[] = [
        { abs: dirPath, rel: `${sub}/${name}` },
      ];
      while (stack.length > 0) {
        const current = stack.pop();
        if (!current) {
          break;
        }
        for (const child of await readdir(current.abs)) {
          const childAbs = join(current.abs, child);
          const childRel = `${current.rel}/${child}`;
          const info = await lstat(childAbs).catch((error: unknown) => {
            if (isMissingErr(error)) {
              return null;
            }
            throw error;
          });
          if (!info || info.isSymbolicLink()) {
            continue;
          }
          if (info.isDirectory()) {
            dirs.push(childAbs);
            stack.push({ abs: childAbs, rel: childRel });
          } else if (info.isFile()) {
            keys.push(childRel);
          }
        }
      }
    }
  }
  return { dirs, keys };
}

async function moveFileRecoverably(from: string, to: string) {
  await mkdir(dirname(to), { recursive: true });
  try {
    await rename(from, to);
  } catch (error) {
    if (!isExdevErr(error)) {
      throw error;
    }
    const partial = `${to}.${randomUUID()}.partial`;
    await copyFile(from, partial);
    await rename(partial, to);
    await rm(from, { force: true });
  }
}

/**
 * State-driven, shared-key-safe, symlink-safe, resumable cleanup of purged `computer:*` audio files.
 * - Refuses to mutate paths inside `APP_MACHINE_DIR` from a git checkout.
 * - Checks EVERY candidate (from `computer-call-audio-purge.pending.json` and safe directory scans) against
 *   `readReferencedAudioKeys(databasePath)` across all 4 audio-referencing tables before removing anything.
 * - Never follows symlinks; removes empty non-symlink `computer:*` directories via `rmdir` only.
 * - Moves files into `<backupDir>/audio/<key>` when `preserveBackup` is true (default), or unlinks them on restore.
 */
export async function removeComputerCallAudio(
  databasePath: string,
  audioDir: string,
  options: { preserveBackup?: boolean } = {}
): Promise<{ backupDir: string | null; preserved: number; removed: number }> {
  if (
    isCheckoutInAppMachineDir(audioDir) ||
    isCheckoutInAppMachineDir(databasePath)
  ) {
    throw new Error(
      `Refusing to clean computer call audio inside Life.app's machine dir from a git checkout`
    );
  }
  const dbDir = dirname(databasePath);
  // Protect audio staged by an interrupted `importArchive` until that exact stamped DB commits:
  // an intervening voice-server boot against a missing, empty, or populated bootstrap DB sees
  // `application_id !== importId` and leaves staged audio untouched so retry's `audioThere()` passes.
  const stagedMarker = join(dbDir, IMPORT_AUDIO_STAGED);
  const stagedImportId = await readStagedImportId(stagedMarker);
  if (stagedImportId !== "missing") {
    if (
      stagedImportId === null ||
      readDatabaseImportId(databasePath) !== stagedImportId
    ) {
      return { backupDir: null, preserved: 0, removed: 0 };
    }
    await rm(stagedMarker, { force: true });
  }
  const pendingPath = join(dbDir, COMPUTER_CALL_AUDIO_PURGE_PENDING);
  const pending = await readPendingAudioPurge(pendingPath);
  const audioInfo = await lstat(audioDir).catch((error: unknown) => {
    if (isMissingErr(error)) {
      return null;
    }
    throw error;
  });
  // Keep the pending manifest intact if the audio root is unavailable or symlinked so a later boot can
  // still clean non-prefix keys (e.g. `jobs/*.ogg`) once the real audio directory returns.
  if (!audioInfo || audioInfo.isSymbolicLink() || !audioInfo.isDirectory()) {
    return { backupDir: pending?.backupDir ?? null, preserved: 0, removed: 0 };
  }
  const scanned = await scanComputerCallAudioDirs(audioDir);
  const candidates = [
    ...new Set([...(pending?.keys ?? []), ...scanned.keys]),
  ].toSorted();
  if (candidates.length === 0 && !pending && scanned.dirs.length === 0) {
    return { backupDir: null, preserved: 0, removed: 0 };
  }
  const referenced = readReferencedAudioKeys(databasePath);
  const audioReal = await realpath(audioDir);
  const preserveBackup = options.preserveBackup ?? pending?.backupDir !== null;
  let backupDir: string | null = preserveBackup
    ? (pending?.backupDir ?? null)
    : null;
  let removed = 0;
  let preserved = 0;

  const pendingKeySet = new Set(pending?.keys);
  const unfoundPendingKeys: string[] = [];
  for (const key of candidates) {
    if (referenced.has(key)) {
      preserved += 1;
      continue;
    }
    const target = await resolveUnlinkedSafeFile(audioDir, audioReal, key);
    if (target === null) {
      if (pendingKeySet.has(key)) {
        unfoundPendingKeys.push(key);
      }
      continue;
    }
    if (preserveBackup) {
      if (backupDir === null) {
        const stamp = clock().toISOString().replaceAll(":", "-");
        backupDir = join(
          dbDir,
          `archive.before-delete-computer-calls-audio.${stamp}.${randomUUID()}`
        );
      }
      const dest = keyPath(join(backupDir, "audio"), key);
      await moveFileRecoverably(target, dest);
    } else {
      await rm(target, { force: true });
    }
    removed += 1;
  }

  // Deepest directories first; `rmdir` fails harmlessly if any shared/referenced or symlinked entry remains.
  for (const dirPath of scanned.dirs.toSorted((a, b) => b.length - a.length)) {
    const info = await lstat(dirPath).catch((error: unknown) => {
      if (isMissingErr(error)) {
        return null;
      }
      throw error;
    });
    if (!info || info.isSymbolicLink() || !info.isDirectory()) {
      continue;
    }
    await rmdir(dirPath).catch((error: unknown) => {
      if (!(isMissingErr(error) || isNotEmptyErr(error))) {
        throw error;
      }
    });
  }

  if (pending) {
    // Keep unresolved keys until their disposition is established (either referenced by a surviving
    // DB row or found and removed once the original audio root returns); unrelated recordings arriving
    // in a recreated audio directory never discard pending deletions.
    await (unfoundPendingKeys.length === 0
      ? rm(pendingPath, { force: true })
      : writePendingAudioPurge(pendingPath, {
          backupDir: preserveBackup ? backupDir : null,
          keys: unfoundPendingKeys,
        }));
  }
  return { backupDir, preserved, removed };
}
