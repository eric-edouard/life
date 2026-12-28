// The audio of every transcription job, kept on this machine's disk (AUDIO_DIR). A key names one audio, so storing it twice is a no-op. Services
// inject it like the other outside systems (services.ts): the server needs one to boot
// (index.ts); tests keep it in memory.
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex, sha256Of } from "@life/server/src/core/hash";
import { isCheckoutInAppMachineDir } from "@life/server/src/core/helper-environment";
import { openReadOnly } from "@life/server/src/core/sqlite";
import { COMPUTER_CALL_AUDIO_PURGE_PENDING } from "@voice/db";
import type { BunFile } from "bun";

import { readReferencedAudioKeys } from "./archive";
import { inHolding } from "./held-keys";

export interface AudioStore {
  // Removes the object; none is no error. The backup's retention of old snapshots, a withdrawn
  // job (jobs.ts `withdraw`) and fragments once joined or withdrawn (cutter.ts) call it.
  delete: (key: string) => Promise<void>;
  // The object's bytes, or null when there is none.
  get: (key: string) => Promise<Uint8Array | null>;
  // Verify in the store so backup callers never receive the raw contents.
  matches: (
    key: string,
    sha256: string,
    isInventory?: boolean
  ) => Promise<boolean>;
  // Ordinary puts never overwrite. A verified retry may repair a corrupt object atomically.
  put: (
    key: string,
    bytes: Uint8Array | BunFile,
    verifiedSha?: string
  ) => Promise<void>;
}

// An upload from before blocks, by its hash; a block, by its source and first page.
export const audioKey = (audioSha256: string): string =>
  `jobs/${audioSha256}.ogg`;
const BLOCKS = "blocks/";
export const blockKey = (sourceId: string, firstPage: number, sha: string) =>
  `${BLOCKS}${sourceId}/${firstPage}-${sha}.ogg`;
// A block's audio, checked against the quiet ranges; an old job's may hold dictation from
// before the Mac kept them. The cutter stores each job it joins from fragments as a block.
export const isBlockKey = (key: string): boolean =>
  key.startsWith(BLOCKS) || key.startsWith(inHolding(BLOCKS));
// A speech fragment, by its source, first page and audio, until its block closes (cutter.ts).
export const fragmentKey = (sourceId: string, firstPage: number, sha: string) =>
  `fragments/${sourceId}/${firstPage}-${sha}.ogg`;

// A batch of a thin phone's raw pages, by its source, first page and bytes (pages.ts).
export const pagesKey = (sourceId: string, firstPage: number, sha: string) =>
  `pages/${sourceId}/${firstPage}-${sha}.bin`;

// Durable local audio; hosted-era S3 storage is retired.
export function audioStore(config: { AUDIO_DIR?: string }): AudioStore {
  if (!config.AUDIO_DIR) {
    throw new Error("Set AUDIO_DIR: every job's audio is kept");
  }
  return diskAudioStore(config.AUDIO_DIR);
}

// An audio key's file under `dir`. Refused when absolute or with `..` between either separator (Windows reads `\` as
// one too).
const SEPARATOR = /[\\/]/;
export function keyPath(dir: string, key: string) {
  if (isAbsolute(key) || key.split(SEPARATOR).includes("..")) {
    throw new Error(`not an audio key: ${key}`);
  }
  return join(dir, key);
}

// SQLite FULL and audio use ordinary fsync (not macOS F_FULLFSYNC). Windows flushes file
// contents; its filesystem journals directory changes and Node cannot fsync a directory.
async function flushParents(folder: string) {
  if (process.platform === "win32") {
    return;
  }
  for (let path = folder; ; path = dirname(path)) {
    const handle = await open(path, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (dirname(path) === path) {
      return;
    }
  }
}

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
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) {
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

// One archive owner, before ingest starts: interrupted writes never enter backup/export.
export async function clearAudioParts(dir: string) {
  const files = await readdir(dir, { recursive: true }).catch(
    (error: unknown) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return [];
      }
      throw error;
    }
  );
  for (const file of files) {
    if (file.endsWith(".part")) {
      await rm(join(dir, file), { force: true });
    }
  }
}

// The phone lists the whole library on each backup round. Reuse a digest only for the same
// unchanged file in this process. Receipts, retries and exports always read the actual bytes.
const inventoryStamp = async (path: string): Promise<string> => {
  const file = await stat(path, { bigint: true });
  return [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join("/");
};
const isVerifiedInventoryFile = async (
  verified: Map<string, string>,
  file: string,
  sha: string
): Promise<boolean> => {
  const stamp = await inventoryStamp(file);
  const entry = `${stamp}/${sha}`;
  if (verified.get(file) === entry) {
    return true;
  }
  if (
    (await sha256Of(file)) !== sha ||
    (await inventoryStamp(file)) !== stamp
  ) {
    return false;
  }
  verified.set(file, entry);
  return true;
};
// Publish only flushed contents, then flush every ancestor, including newly-created folders.
// A retry flushes an existing publication too: its first writer may have stopped after rename.
export function diskAudioStore(dir: string): AudioStore {
  const path = (key: string) => keyPath(dir, key);
  const verified = new Map<string, string>();
  return {
    delete: (key) => {
      verified.delete(path(key));
      return rm(path(key), { force: true });
    },
    get: async (key) => {
      const file = Bun.file(path(key));
      return (await file.exists()) ? await file.bytes() : null;
    },
    matches: async (key, sha, isInventory): Promise<boolean> => {
      const file = path(key);
      if (!(await Bun.file(file).exists())) {
        return false;
      }
      if (!isInventory) {
        return (await sha256Of(file)) === sha;
      }
      return await isVerifiedInventoryFile(verified, file, sha);
    },
    put: async (key, bytes, verifiedSha) => {
      const to = path(key);
      await mkdir(dirname(to), { recursive: true });
      if (
        (await Bun.file(to).exists()) &&
        (verifiedSha === undefined || (await sha256Of(to)) === verifiedSha)
      ) {
        const kept = await open(to, "r+");
        try {
          await kept.sync();
        } finally {
          await kept.close();
        }
        await flushParents(dirname(to));
        return;
      }
      const part = `${to}.${randomUUID()}.part`;
      try {
        const file = await open(part, "wx");
        try {
          await file.writeFile(
            bytes instanceof Uint8Array ? bytes : bytes.stream()
          );
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(part, to);
        await flushParents(dirname(to));
      } finally {
        await rm(part, { force: true });
      }
    },
  };
}

const BYTE_RANGE = /^bytes=(\d+)-(\d*)$/;

// The bytes of an HTTP `Range: bytes=a-b` or `bytes=a-` header (inclusive), or null to send the whole.
export function byteRange(header: string | undefined, length: number) {
  const asked = BYTE_RANGE.exec(header ?? "");
  const start = Number(asked?.[1]);
  const end = Math.min(asked?.[2] ? Number(asked[2]) : length, length - 1);
  return asked && start <= end ? { end, start } : null;
}

// Stores an upload under `key`; false when the audio store failed, and the caller admits nothing.
export async function storeAudio(
  store: AudioStore,
  key: string,
  bytes: Uint8Array | BunFile,
  verifiedSha?: string
) {
  try {
    await store.put(key, bytes, verifiedSha);
    return verifiedSha === undefined || (await store.matches(key, verifiedSha));
  } catch (error) {
    console.error(`storing audio ${key}: ${String(error)}`);
    return false;
  }
}

// The audio store in memory, for tests and the OpenAPI script. `down` makes every
// call throw, as an unreachable audio store does; `writes` counts the objects actually written.
export function memoryAudioStore() {
  const objects = new Map<string, Uint8Array>();
  const reach = () => {
    if (audio.down) {
      throw new Error("audio store unreachable");
    }
  };
  const audio: AudioStore & {
    down: boolean;
    objects: typeof objects;
    writes: number;
  } = {
    delete: (key) => {
      reach();
      objects.delete(key);
      return Promise.resolve();
    },
    down: false,
    get: (key) => {
      reach();
      return Promise.resolve(objects.get(key) ?? null);
    },
    matches: (key, sha): Promise<boolean> => {
      reach();
      const kept = objects.get(key);
      return Promise.resolve(kept !== undefined && sha256Hex(kept) === sha);
    },
    objects,
    put: async (key, bytes, verifiedSha) => {
      reach();
      const kept = objects.get(key);
      if (
        !kept ||
        (verifiedSha !== undefined && sha256Hex(kept) !== verifiedSha)
      ) {
        objects.set(
          key,
          bytes instanceof Uint8Array ? bytes : await bytes.bytes()
        );
        audio.writes += 1;
      }
    },
    writes: 0,
  };
  return audio;
}
