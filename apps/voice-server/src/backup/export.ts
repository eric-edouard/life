// The archive as a folder, and back: `voice-server export|import <folder>` (index.ts), the Mac
// host's Export… and Import…, and what the daily restic backup snapshots (restic.ts). The folder
// holds `archive.sqlite`, the audio under `audio/` (AUDIO_DIR's files, keys as paths), and
// `manifest.json`: each file's size and sha256, and each table's rows. Shaped like Life's.

import { randomInt } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  opendir,
  readdir,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { stageBeside } from "@life/server/src/core/files";
import { sha256Of } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { connect, holdArchive } from "@voice/db";
import { z } from "zod";

import {
  archivedAudioDigests,
  assertEmptyArchive,
  clearImportAudioStaged,
  keyPath,
  markImportAudioStaged,
  OccupiedError,
  persistPendingPurgeManifest,
  readReferencedAudioKeys,
  removeComputerCallAudio,
  rowsIn,
  settleArchive,
  stampImportId,
} from "../store/index";
import { copyArchive } from "./archive-copy";
import { exportHashes } from "./export-hashes";

const FORMAT = 1;
const EXPORT_APP = "life";
const ARCHIVE = "archive.sqlite";
const AUDIO = "audio/";

interface Manifest {
  app: string;
  counts: Record<string, number>;
  createdAt: string;
  files: Record<string, { sha256: string; size: number }>;
  format: number;
}

const ManifestSchema = z.object({
  app: z.string(),
  counts: z.record(z.string(), z.number()),
  createdAt: z.string().default(""),
  files: z.record(
    z.string(),
    z.object({ sha256: z.string(), size: z.number() })
  ),
  format: z.number(),
});

const missing = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT";

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

// Every file under `dir` (none when it doesn't exist), as paths relative to it with `/`, as audio keys and the
// manifest write them on every OS.
async function* filesUnder(dir: string, prefix = ""): AsyncGenerator<string> {
  const entries = await opendir(dir).catch((error: unknown) =>
    missing(error) ? undefined : Promise.reject(asError(error))
  );
  if (!entries) {
    return;
  }
  for await (const entry of entries) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) {
      yield* filesUnder(join(dir, entry.name), `${path}/`);
    } else if (entry.isFile() && !path.endsWith(".part")) {
      yield path;
    }
  }
}

// A clone where the disk can (APFS), its mtime kept, so restic reads again only what changed.
async function copyKept(from: string, to: string) {
  await mkdir(dirname(to), { recursive: true });
  const source = await lstat(from);
  const previous = await lstat(to).catch(() => null);
  if (
    previous?.size === source.size &&
    Math.trunc(previous.mtimeMs) === Math.trunc(source.mtimeMs)
  ) {
    return;
  }
  const part = `${to}.part`;
  try {
    await copyFile(from, part, constants.COPYFILE_FICLONE);
    await utimes(part, source.atime, source.mtime);
    await rename(part, to);
  } finally {
    await rm(part, { force: true });
  }
}

// A manifest can faithfully describe a corrupt copy. Check the actual bytes against the original receipt too.
const verifyAudio = async (
  archive: string,
  folder: string,
  files: Manifest["files"]
): Promise<void> => {
  for (const { key, sha } of archivedAudioDigests(archive)) {
    const record = files[AUDIO + key];
    if (
      record?.sha256 !== sha ||
      !(await matches(keyPath(folder, key), record))
    ) {
      throw new Error("audio integrity check failed");
    }
  }
};

const verifyResumedExport = async (
  folder: string,
  prior: Manifest,
  archiveReceipt: Manifest["files"][string]
): Promise<void> => {
  if (!(await matches(join(folder, ARCHIVE), archiveReceipt))) {
    throw new Error("Staged archive differs from the export manifest");
  }
  await verifyAudio(join(folder, ARCHIVE), join(folder, AUDIO), prior.files);
};

// At most this many snapshots of the archive per export (see `exportArchive`).
const SNAPSHOTS = 3;

// How many audio keys the copied archive refers to that the export doesn't hold.
const missingAudioOf = async (folder: string): Promise<number> => {
  const keys = [...readReferencedAudioKeys(join(folder, ARCHIVE))];
  const absent: string[] = [];
  for (const key of keys) {
    if (!(await Bun.file(keyPath(join(folder, AUDIO), key)).exists())) {
      absent.push(key);
    }
  }
  return absent.length;
};

// Takes a fresh snapshot and copy (`retake`) while the export still misses audio its archive
// refers to, up to SNAPSHOTS in all and only while each finds fewer missing (see `exportArchive`).
// Returns how many are still missing.
const retakeWhileMissing = async (
  folder: string,
  retake: () => Promise<void>,
  missingFirst: number
): Promise<number> => {
  let missingAudio = missingFirst;
  for (let taken = 1; missingAudio > 0 && taken < SNAPSHOTS; taken += 1) {
    await retake();
    const after = await missingAudioOf(folder);
    const isProgress = after < missingAudio;
    missingAudio = after;
    if (!isProgress) {
      break;
    }
  }
  return missingAudio;
};

// Writes the export into `folder` (made if missing, refused unless empty), safe while the server
// runs. The archive is snapshotted first, then every file under AUDIO_DIR copied (none is ever left
// out: a block whose job came after the snapshot still holds its speech). A file the snapshot refers
// to that is gone meanwhile (a fragment its block replaced) makes a fresh snapshot, which refers to
// the block instead, and the new files are copied; up to SNAPSHOTS, and only while each one finds
// fewer missing. What is still missing then (lost from AUDIO_DIR itself) is counted in the answer.
// Left out: `.part` files being written, and `archive/`, the daily snapshots (backup.ts), which
// archive.sqlite supersedes. Daily restic exports reuse hashes only while the source file size and
// mtime are unchanged. `afterSnapshot` runs between a snapshot and its copy (tests).
export async function exportArchive(
  db: Db,
  audioDir: string | undefined,
  folder: string,
  archiveWorkerUrl: string,
  hashCachePath?: string,
  resume = false,
  afterSnapshot: () => Promise<void> | void = () => undefined
) {
  if (!resume && (await readdir(folder).catch(() => [])).length > 0) {
    throw new OccupiedError(`${folder} is not empty`);
  }
  await mkdir(folder, { recursive: true });
  try {
    if (resume) {
      const parsedPrior = await readFile(join(folder, "manifest.json"), "utf-8")
        .then((text) => ManifestSchema.safeParse(JSON.parse(text)))
        .catch(() => null);
      const prior = parsedPrior?.success === true ? parsedPrior.data : null;
      const archiveReceipt = prior?.files[ARCHIVE];
      if (prior?.format === FORMAT && archiveReceipt) {
        await verifyResumedExport(folder, prior, archiveReceipt);
        return {
          ...totals(prior),
          missingAudio: await missingAudioOf(folder),
        };
      }
      await rm(join(folder, "manifest.json"), { force: true });
    }
    // Consistent while the server writes; its keyword index is rebuilt where it is restored.
    const archive = join(folder, ARCHIVE);
    const snapshot = async (): Promise<void> => {
      const part = `${archive}.part`;
      await rm(part, { force: true });
      await copyArchive(db, part, archiveWorkerUrl);
      await rename(part, archive);
      await afterSnapshot();
    };
    const copyAudio = async (): Promise<void> => {
      if (audioDir === undefined) {
        return;
      }
      const keys = filesUnder(audioDir);
      for await (const key of keys) {
        if (key.startsWith("archive/")) {
          continue;
        }
        await copyKept(join(audioDir, key), join(folder, AUDIO, key)).catch(
          (error: unknown) =>
            missing(error) ? undefined : Promise.reject(asError(error))
        );
      }
    };
    if (!(resume && (await Bun.file(archive).exists()))) {
      await snapshot();
    }
    await copyAudio();
    const missingFirst = await missingAudioOf(folder);
    // Without an audio folder a fresh snapshot can't find what's missing.
    const missingAudio =
      audioDir === undefined
        ? missingFirst
        : await retakeWhileMissing(
            folder,
            async () => {
              await snapshot();
              await copyAudio();
            },
            missingFirst
          );
    const hashes = await exportHashes(hashCachePath);
    const files: Manifest["files"] = {};
    for await (const path of filesUnder(folder)) {
      files[path] = await hashes.hash(
        join(folder, path),
        path,
        path.startsWith(AUDIO) && audioDir !== undefined && audioDir !== ""
          ? join(audioDir, path.slice(AUDIO.length))
          : undefined
      );
    }
    await verifyAudio(archive, join(folder, AUDIO), files);
    const manifest: Manifest = {
      app: EXPORT_APP,
      counts: rowsIn(join(folder, ARCHIVE)),
      createdAt: clock().toISOString(),
      files,
      format: FORMAT,
    };
    await writeFile(
      join(folder, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`
    );
    await hashes.commit();
    return { ...totals(manifest), missingAudio };
  } catch (error) {
    if (!resume) {
      await emptied(folder);
    }
    throw error;
  }
}

const totals = (m: Pick<Manifest, "files">) => ({
  bytes: Object.values(m.files).reduce((sum, f) => sum + f.size, 0),
  files: Object.keys(m.files).length,
});

async function emptied(folder: string) {
  for (const entry of await readdir(folder).catch(() => [])) {
    await rm(join(folder, entry), { force: true, recursive: true });
  }
}

// Where a manifest's path goes: the archive, or an audio key (never `..`, never absolute).
function destination(path: string, side: { audio: string; db: string }) {
  if (path === ARCHIVE) {
    return side.db;
  }
  if (!path.startsWith(AUDIO)) {
    throw new Error(`${path} is no file of an export`);
  }
  return keyPath(side.audio, path.slice(AUDIO.length));
}

const matches = async (file: string, want: { sha256: string; size: number }) =>
  (await lstat(file).catch(() => null))?.size === want.size &&
  (await sha256Of(file)) === want.sha256;

// Whether AUDIO_DIR holds the export's audio already: none (false), or exactly it (true: a
// re-run after an import that crashed between its two renames). With `replaceBootstrap`, an
// audio folder holding only daily archive snapshots under `archive/` (zero real audio/recordings)
// may be replaced cleanly. Anything else is refused.
async function audioThere(
  audioDir: string,
  m: Manifest,
  options: { replaceBootstrap?: boolean } = {}
) {
  const existing: string[] = [];
  for await (const key of filesUnder(audioDir)) {
    existing.push(key);
  }
  const relevant =
    options.replaceBootstrap === true
      ? existing.filter((key) => !key.startsWith("archive/"))
      : existing;
  if (relevant.length === 0) {
    return false;
  }
  const wanted = Object.keys(m.files).filter((p) => p.startsWith(AUDIO));
  for (const key of relevant) {
    const want = m.files[AUDIO + key];
    if (!(want && (await matches(join(audioDir, key), want)))) {
      throw new OccupiedError(`${audioDir} holds audio already`);
    }
  }
  if (relevant.length !== wanted.length) {
    throw new OccupiedError(`${audioDir} holds audio already`);
  }
  return true;
}

// Puts an export back into a new install, all or nothing, with the server stopped (its lock is
// taken). Refused over an archive holding conversations or jobs, or audio other than the export's.
// Every file is checked against the manifest before anything is written, copied beside its place
// in a fresh directory, the archive counted and migrated, then both moved in, the archive last.
export async function importArchive(
  folder: string,
  databasePath: string,
  audioDir: string,
  options: {
    cleanupAudio?: typeof removeComputerCallAudio;
    replaceBootstrap?: boolean;
  } = {}
) {
  await mkdir(dirname(databasePath), { recursive: true });
  const lock = holdArchive(databasePath);
  let committed = false;
  let result: { bytes: number; files: number };
  try {
    const parsedManifest = ManifestSchema.safeParse(
      JSON.parse(await readFile(join(folder, "manifest.json"), "utf-8"))
    );
    if (
      !parsedManifest.success ||
      parsedManifest.data.format !== FORMAT ||
      !(ARCHIVE in parsedManifest.data.files)
    ) {
      throw new Error(`not a voice export of format ${FORMAT}`);
    }
    const m = parsedManifest.data;
    assertEmptyArchive(databasePath, options);
    const kept = await audioThere(audioDir, m, options);
    await using db = await stageBeside(databasePath);
    await using audio = kept ? undefined : await stageBeside(audioDir);
    const side = { audio: audio?.path ?? audioDir, db: join(db.path, ARCHIVE) };
    const files = Object.entries(m.files)
      .map(([path, want]) => ({
        from: join(folder, path),
        path,
        to: destination(path, side),
        want,
      }))
      .filter((f) => !(kept && f.path.startsWith(AUDIO)));
    for (const f of files) {
      if (!(await matches(f.from, f.want))) {
        throw new Error(`${f.path} is not as exported`);
      }
    }
    for (const f of files) {
      await copyKept(f.from, f.to);
    }
    settleArchive(side.db, m);
    await verifyAudio(side.db, side.audio, m.files);
    // Stamp `side.db` and record its unique `importId` beside `databasePath` before moving audio so an intervening
    // boot against a missing, empty, or populated bootstrap DB leaves staged audio untouched for retry (`audioThere`).
    const importId = randomInt(1, 0x7fffffff);
    stampImportId(side.db, importId);
    await markImportAudioStaged(dirname(databasePath), importId);
    if (!kept) {
      // Empty but for folders (checked above).
      await rm(audioDir, { force: true, recursive: true });
      await rename(side.audio, audioDir);
    }
    // Persist any staged computer-call audio cleanup manifest beside `databasePath` before committing `side.db`
    // so both `kept` branches (and post-commit crash recovery) clean every purged key, including non-prefix keys.
    await persistPendingPurgeManifest(db.path, dirname(databasePath));
    // The empty archive's journal goes with it.
    await Promise.all(
      ["-wal", "-shm"].map((end) =>
        rm(`${databasePath}${end}`, { force: true })
      )
    );
    // Commit point: once `databasePath` is renamed into place, the import has succeeded.
    await rename(side.db, databasePath);
    committed = true;
    result = totals(m);
  } catch (error) {
    if (!committed) {
      throw new Error(`${asError(error).message}: nothing was changed`, {
        cause: error,
      });
    }
    throw error;
  } finally {
    lock.close();
  }
  // Best-effort post-commit audio cleanup: clear the staged-import guard, then clean purged audio. Failures
  // never roll back or fail the committed import; the persisted manifest stays intact for next-boot recovery.
  const cleanup = options.cleanupAudio ?? removeComputerCallAudio;
  try {
    await clearImportAudioStaged(dirname(databasePath));
    await cleanup(databasePath, audioDir, { preserveBackup: false });
  } catch (error) {
    process.stderr.write(
      `post-import computer call audio cleanup deferred to next boot: ${String(error)}\n`
    );
  }
  return result;
}

// `voice-server export|import <folder> [--replace-bootstrap]` with DATABASE_PATH and AUDIO_DIR: one JSON line,
// `{ ok, files, bytes }`, or `{ ok: false, error }` and exit code 1 (`occupied` when its place already holds something).
export async function runCommand(
  args: string[],
  env: Record<string, string | undefined>,
  archiveWorkerUrl: string
) {
  const [command, ...rest] = args;
  const replaceBootstrap = rest.includes("--replace-bootstrap");
  const folder = rest.find((arg) => !arg.startsWith("--"));
  const { AUDIO_DIR: audioDir, DATABASE_PATH: databasePath } = env;
  try {
    if (
      folder === undefined ||
      folder === "" ||
      databasePath === undefined ||
      databasePath === ""
    ) {
      throw new Error(
        "usage: voice-server export|import <folder>, with DATABASE_PATH and AUDIO_DIR set"
      );
    }
    let result: { bytes: number; files: number; missingAudio?: number };
    if (command === "export") {
      result = await exportArchive(
        connect(databasePath, { readonly: true }),
        audioDir,
        folder,
        archiveWorkerUrl
      );
    } else {
      if (audioDir === undefined || audioDir === "") {
        throw new Error(
          "usage: voice-server export|import <folder>, with DATABASE_PATH and AUDIO_DIR set"
        );
      }
      result = await importArchive(folder, databasePath, audioDir, {
        replaceBootstrap,
      });
    }
    process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
    return 0;
  } catch (error) {
    const cause = error instanceof Error ? error.cause : undefined;
    const { message } = asError(error);
    const isOccupied = [error, cause].some((e) => e instanceof OccupiedError);
    process.stdout.write(
      `${JSON.stringify({
        error: message,
        ...(isOccupied && { occupied: true }),
        ok: false,
      })}\n`
    );
    return 1;
  }
}
