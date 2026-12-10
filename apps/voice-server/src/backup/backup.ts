// The raw side of the archive (docs/sync.md, "Who owns what"): everything the Pendant heard, kept in the audio store so
// the archive survives losing the phone. Raw packs hold dictation to the Mac too, so they are
// stored and never processed: they sit under `raw/`, nothing here reads an object back, and
// nothing else in the server knows these keys (backup.test.ts checks). Only speech blocks with
// quiet ranges removed (`blocks/`, `jobs/`) go to ElevenLabs, `apps/identity` or a model. The
// server's own archive is copied beside them once a day (`archive/`): the file on its disk is
// otherwise the only copy. With restic set up, restic.ts snapshots it instead.

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clock } from "@life/server/src/core/clock";
import { sha256Of } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import type { BunFile } from "bun";
import type { AudioStore, Job } from "../store/index";
import {
  archiveKeptOn,
  audioKey,
  backupHeld,
  backupsForSource,
  commitRawBackup,
  deleteBackupRows,
  insertBackup,
  jobAudioCounts,
  latestSourceSnapshot,
  packCounts,
  reportError,
  sameSourceBackups,
  storeAudio,
  storeOldJobAudio,
} from "../store/index";
import { copyArchive } from "./archive-copy";

export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
// Snapshots kept per source (the phone's source.sqlite, the server's archive), one per UTC date.
const SNAPSHOTS_KEPT = 7;

export interface RawFile {
  key: string;
  kind: "pack" | "source_db" | "archive";
  name: string;
  sha256: string;
  sourceId: string;
}

export const rawPack = (
  sourceId: string,
  name: string,
  sha256: string
): RawFile => ({
  key: `raw/${sourceId}/${name}-${sha256}.pack`,
  kind: "pack",
  name,
  sha256,
  sourceId,
});

// A snapshot is named by the UTC date it arrived; a later one that day replaces it.
export const rawSnapshot = (
  sourceId: string,
  sha256: string,
  now = clock()
): RawFile => {
  const date = now.toISOString().slice(0, 10);
  return {
    key: `raw/${sourceId}/source-db/${date}-${sha256}.sqlite`,
    kind: "source_db",
    name: date,
    sha256,
    sourceId,
  };
};

// A consistent off-thread archive copy without rebuildable search data, streamed to the same
// audio store once per UTC date. With restic configured, its incremental snapshots run instead.
// False when today's is kept or the store failed (index.ts retries within the hour).
export async function snapshotArchive(
  db: Db,
  audio: AudioStore,
  archiveWorkerUrl: string,
  now = clock()
) {
  const date = now.toISOString().slice(0, 10);
  const kept = archiveKeptOn(db, date);
  if (kept) {
    return false;
  }
  const file = join(tmpdir(), `voice-archive-${randomUUID()}.sqlite`);
  try {
    await copyArchive(db, file, archiveWorkerUrl);
    const bytes = Bun.file(file);
    const sha256 = await sha256Of(file);
    return await keepRaw(
      db,
      audio,
      {
        key: `archive/${date}-${sha256}.sqlite`,
        kind: "archive",
        name: date,
        sha256,
        sourceId: "server",
      },
      bytes
    );
  } finally {
    await rm(file, { force: true });
  }
}

export function isKept(db: Db, key: string) {
  const row = backupHeld(db, key);
  return Boolean(row);
}

// Stores a verified file and records it, then drops the snapshots past the last 7 dates: their rows
// in the transaction, their objects after it. A failed object delete is logged and leaks that
// object (no row names it, nothing retries it); the file itself is kept. False when the audio store
// failed: nothing is recorded, and the phone sends it again.
export async function keepRaw(
  db: Db,
  audio: AudioStore,
  file: RawFile,
  bytes: Uint8Array | BunFile
) {
  if (!(await storeAudio(audio, file.key, bytes))) {
    return false;
  }
  const dropped = commitRawBackup(db, (tx) => {
    insertBackup(tx, {
      ...file,
      bytes: bytes instanceof Uint8Array ? bytes.length : bytes.size,
    });
    if (file.kind === "pack") {
      return [];
    }
    const rows = sameSourceBackups(tx, file.sourceId, file.kind);
    const dates = new Set<string>();
    const drop = rows.filter((row) => {
      const first = !dates.has(row.name) && dates.size < SNAPSHOTS_KEPT;
      dates.add(row.name);
      return !first;
    });
    const keys = drop.map((row) => row.key);
    if (keys.length > 0) {
      deleteBackupRows(tx, keys);
    }
    return keys;
  });
  await Promise.all(
    dropped.map((key) =>
      audio
        .delete(key)
        .catch((error: unknown) => reportError(db, "snapshot delete", error))
    )
  );
  return true;
}

// What the server holds of a source, so the phone sends only what is missing.
export function backupOf(db: Db, sourceId: string) {
  const rows = backupsForSource(db, sourceId);
  // The newest date: retention keeps one snapshot per date.
  const latest = rows.findLast((row) => row.kind === "source_db");
  return {
    latestSnapshot: latest && {
      bytes: latest.bytes,
      date: latest.name,
      sha256: latest.sha256,
      uploadedAt: latest.createdAt.toISOString(),
    },
    packs: rows
      .filter((row) => row.kind === "pack")
      .map(({ bytes, name, sha256 }) => ({ bytes, name, sha256 })),
  };
}

// The prepared Ogg of a completed job, re-rendered by the phone. It goes under the job's own key,
// or `jobs/<sha>.ogg`; the job itself is untouched: nothing is admitted, sent or billed. Null
// when the audio store failed.
export async function backfillAudio(
  db: Db,
  audio: AudioStore,
  job: Job,
  bytes: Uint8Array
) {
  const key = job.objectKey ?? audioKey(job.audioSha256);
  if (!(await storeAudio(audio, key, bytes))) {
    return null;
  }
  storeOldJobAudio(db, job.id, key);
  return key;
}

// `GET /status`: the packs held, the newest snapshot, and how many completed jobs still lack
// their audio in the audio store (the P7 backfill's progress).
export function backupStatus(db: Db) {
  const [packs] = packCounts(db);
  const [snapshot] = latestSourceSnapshot(db);
  const jobs = jobAudioCounts(db);
  return {
    jobsWithAudio: jobs?.with ?? 0,
    jobsWithoutAudio: jobs?.without ?? 0,
    latestSnapshotAt: snapshot?.at ? new Date(snapshot.at).toISOString() : null,
    packBytes: packs?.bytes ?? 0,
    packs: packs?.count ?? 0,
  };
}
