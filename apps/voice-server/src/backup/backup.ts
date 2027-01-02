// The raw side of the archive (docs/sync.md, "Who owns what"): everything the Pendant heard, kept in the audio store so
// the archive survives losing the phone. Raw packs hold skipped audio too, so they are
// stored and never processed: they sit under `raw/`, the store verifies the digest without returning the bytes, and
// nothing else in the server knows these keys (backup.test.ts checks). Only speech blocks with
// quiet ranges removed (`blocks/`) go to MAI via OpenRouter, `apps/identity` or a model. The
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

import type { AudioStore } from "../store/index";
import {
  archiveKeptOn,
  backupHeld,
  backupsForSource,
  deleteBackupRows,
  insertBackup,
  inTransaction,
  latestSourceSnapshot,
  packCounts,
  reportError,
  sameSourceBackups,
  storeAudio,
  stretchesKeptLess,
} from "../store/index";
import { copyArchive } from "./archive-copy";

export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
/** The phone's source.sqlite grows with every recording: one owner's passed 128 MiB within months. */
export const MAX_SNAPSHOT_BYTES = 1024 * 1024 * 1024;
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

export async function readBackupState(
  db: Db,
  audio: AudioStore,
  file: RawFile
) {
  const held = backupHeld(db, file.key);
  if (!held) {
    return false;
  }
  if (held.prunedAt !== null && held.coldSnapshotId !== null) {
    return true;
  }
  try {
    return await audio.matches(file.key, file.sha256);
  } catch (error) {
    reportError(db, "backup verification", error);
    return "unavailable";
  }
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
  if (
    !(await storeAudio(
      audio,
      file.key,
      bytes,
      file.kind === "archive" ? undefined : file.sha256
    ))
  ) {
    return false;
  }
  const dropped = inTransaction(db, (tx) => {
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
export async function readBackup(db: Db, audio: AudioStore, sourceId: string) {
  const candidates = backupsForSource(db, sourceId).filter(
    (row) => row.kind === "pack" || row.kind === "source_db"
  );
  // Sequential reads bound disk pressure independently of library size.
  // Packs already verified in a permanent cold restic snapshot stay reported as held.
  const verified = await Array.fromAsync(candidates, (row) =>
    row.kind === "pack" && row.prunedAt !== null && row.coldSnapshotId !== null
      ? Promise.resolve(true)
      : audio.matches(row.key, row.sha256, true)
  );
  const rows = candidates.filter((_, index) => verified[index] === true);
  // The newest date: retention keeps one snapshot per date.
  const latest = rows.findLast((row) => row.kind === "source_db");
  const keptLess = stretchesKeptLess();
  return {
    // Absent while everything is kept, so the phone's backup is as it always was.
    keptLess: keptLess.length > 0 ? keptLess : undefined,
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

// `GET /status`: the packs held and the newest snapshot.
export function backupStatus(db: Db) {
  const [packs] = packCounts(db);
  const [snapshot] = latestSourceSnapshot(db);
  const snapshotAt = snapshot?.at ?? 0;
  return {
    latestSnapshotAt:
      snapshotAt !== 0 ? new Date(snapshotAt).toISOString() : null,
    packBytes: packs?.bytes ?? 0,
    packs: packs?.count ?? 0,
  };
}
