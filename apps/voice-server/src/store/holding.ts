// The holding store: recordings the owner's choice doesn't let into the archive yet (docs/plans/2026-12-28-recording-privacy.md).
// Its own database (`holding.sqlite`) and folder (`holding/`) beside the archive and outside AUDIO_DIR, so no export,
// backup or reader of the archive ever has them. Made by the first recording that needs it. The archive's `held_pages` says
// for good which pages came here. Two databases can't share a transaction, so the order is the guard: audio, its row
// here, then the ledger when it comes in; the ledger, then audio and row when it goes. `recoverHolding` finishes either.
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { JobMap } from "@voice/db/schema";
import { heldPages } from "@voice/db/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { captureRange } from "../shared/index";
import type { AudioStore } from "./audio-store";
import { diskAudioStore, storeAudio } from "./audio-store";
import { logChange } from "./change-log";
import { conversationsOver } from "./grouping";
import { heldAlready } from "./held-pages";
import { HELD, heldRawKeys, forgetLostRawPages } from "./held-raw-pages";
import type { BlockIdentity } from "./jobs";
import { holderOf, withdrawRows } from "./jobs";
import { everKeptOnlySomeVoices } from "./recording-choices";
import type { Sample } from "./samples";

type Outcome = "deleted" | "released";

export interface HeldRecording {
  audioSha256: string;
  blockId: string | null;
  id: string;
  map: JobMap;
  pages: [number, number][];
  sourceId: string;
}
interface HeldRow {
  audio_sha256: string;
  block_id: string | null;
  id: string;
  map: string;
  pages: string;
  source_id: string;
}

/** What one turn of a block sounds like: enough to say whose voice it is, and none of its words. */
export type HeldVoice = Pick<
  Sample,
  | "durationSeconds"
  | "embedding"
  | "modelId"
  | "modelRevision"
  | "speakerLabel"
  | "turnIndex"
>;
/** Recordings heard together, as the cutter would close them. `voices` is null until the speech service heard it. */
export interface HeldBlock {
  checkedAt: Date | null;
  id: string;
  /** When the speech service last refused its audio. */
  refusedAt: Date | null;
  voices: HeldVoice[] | null;
}
interface BlockRow {
  checked_at: number | null;
  id: string;
  refused_at: number | null;
  voices: string | null;
}

// This file's own JSON, read back as it was written.
const stored = <T>(json: string) => z.custom<T>().parse(JSON.parse(json));

const besideArchive = (db: Db, name: string) => {
  const [main] = db.all<{ file: string }>(
    sql`select file from pragma_database_list where name = 'main'`
  );
  if (main === undefined || main.file === "") {
    throw new Error("an archive in memory holds no recordings back");
  }
  return join(dirname(main.file), name);
};
const fileOf = (db: Db) => besideArchive(db, "holding.sqlite");
const folderOf = (db: Db) => besideArchive(db, HELD);
const keyOf = (id: string) => `${HELD}/${id}.ogg`;
const ARCHIVE_ID = "pragma application_id";
const archiveIdOf = (db: Db) =>
  db.all<{ application_id: number }>(sql.raw(ARCHIVE_ID))[0]?.application_id ??
  0;
const heldFor = (client: Database) =>
  client.query<{ application_id: number }, []>(ARCHIVE_ID).get()
    ?.application_id ?? 0;

// One connection while something is done, so a deleted word never waits in an open log.
function withHolding<T>(db: Db, read: (client: Database) => T): T {
  const client = new Database(fileOf(db), { create: true });
  try {
    client.run("pragma busy_timeout = 5000");
    client.run("pragma secure_delete = on");
    client.run("pragma journal_mode = wal");
    client.run("pragma synchronous = full");
    if (client.query("select 1 from sqlite_master").all().length === 0) {
      client.transaction(() => {
        client.run(`pragma application_id = ${archiveIdOf(db)}`);
        client.run(`create table recordings (
          id text primary key not null, source_id text not null, pages text not null, map text not null,
          audio_sha256 text not null, block_id text)`);
        client.run(`create table blocks (
          id text primary key not null, checked_at integer, refused_at integer, voices text)`);
      })();
    }
    const out = read(client);
    client.run("pragma wal_checkpoint(truncate)");
    return out;
  } finally {
    client.close(true);
  }
}

const removeHolding = (db: Db) => {
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${fileOf(db)}${suffix}`, { force: true });
  }
  rmSync(folderOf(db), { force: true, recursive: true });
};

const audioOf = (db: Db): AudioStore => diskAudioStore(besideArchive(db, ""));

// The audio store as a thin phone's pages see it: a key under `holding/` is a file of the holding store, any other `audio`'s.
export function withHeldPages(db: Db, audio: AudioStore): AudioStore {
  const storeOf = (key: string) =>
    key.startsWith(`${HELD}/`) ? audioOf(db) : audio;
  return {
    delete: (key) => storeOf(key).delete(key),
    get: (key) => storeOf(key).get(key),
    matches: (key, ...rest) => storeOf(key).matches(key, ...rest),
    put: (key, ...rest) => storeOf(key).put(key, ...rest),
  };
}

// Takes a recording in, or says what holds its pages. Answered only once all three are written.
export async function hold(
  db: Db,
  { audioSha256, map, pages, sourceId }: BlockIdentity,
  bytes: Uint8Array
) {
  const id = randomUUID();
  if (!(await storeAudio(audioOf(db), keyOf(id), bytes))) {
    return "unavailable" as const;
  }
  withHolding(db, (client) =>
    client
      .query("insert into recordings values (?, ?, ?, ?, ?, null)")
      .run(
        id,
        sourceId,
        JSON.stringify(pages),
        JSON.stringify(map),
        audioSha256
      )
  );
  // The same upload may have come twice at once: the first in the ledger is the one kept.
  const known = db.transaction((tx) => {
    const holder =
      heldAlready(tx, { pages, sourceId }) ??
      (holderOf(tx, { audioSha256, pages, sourceId })
        ? ("held" as const)
        : null);
    if (holder === null) {
      tx.insert(heldPages).values({ id, pages, sourceId }).run();
      logConversationsOf(tx, [{ map, sourceId }]);
    }
    return holder;
  });
  if (known !== null) {
    await erase(db, [id]);
    return known;
  }
  return { id, jobId: null, pages };
}

// Its block goes with it: what it sounded like was heard from all its recordings together. Any left are blocked again.
async function erase(db: Db, ids: string[]) {
  for (const id of ids) {
    await audioOf(db).delete(keyOf(id));
  }
  withHolding(db, (client) =>
    client.transaction(() => {
      const gone = JSON.stringify(ids);
      client
        .query(
          `delete from blocks where id in (select block_id from recordings
            where id in (select value from json_each(?)))`
        )
        .run(gone);
      client
        .query(
          "delete from recordings where id in (select value from json_each(?))"
        )
        .run(gone);
      client.run(
        "update recordings set block_id = null where block_id not in (select id from blocks)"
      );
    })()
  );
}

export const heldRecordings = (db: Db): HeldRecording[] =>
  existsSync(fileOf(db))
    ? withHolding(db, (client) =>
        client
          .query<HeldRow, []>("select * from recordings order by id")
          .all()
          .map((row) => ({
            audioSha256: row.audio_sha256,
            blockId: row.block_id,
            id: row.id,
            map: stored<JobMap>(row.map),
            pages: stored<[number, number][]>(row.pages),
            sourceId: row.source_id,
          }))
      )
    : [];

export const heldAudio = (db: Db, id: string) => audioOf(db).get(keyOf(id));

/** When what still waits was captured. */
export const waitingSpans = (db: Db) =>
  everKeptOnlySomeVoices()
    ? heldRecordings(db).flatMap(({ map, sourceId }) => {
        const range = captureRange(map);
        return range ? [{ ...range, sourceId }] : [];
      })
    : [];

// Where their conversations stand is read again (conversation-state.ts).
const logConversationsOf = (
  tx: Db,
  recordings: Pick<HeldRecording, "map" | "sourceId">[]
) => {
  const ids = recordings.flatMap(({ map, sourceId }) => {
    const range = captureRange(map);
    return range ? conversationsOver(tx, sourceId, range) : [];
  });
  logChange(tx, "conversation", [...new Set(ids)]);
};

export const heldBlocks = (db: Db): HeldBlock[] =>
  existsSync(fileOf(db))
    ? withHolding(db, (client) =>
        client
          .query<BlockRow, []>("select * from blocks order by id")
          .all()
          .map((row) => ({
            checkedAt:
              row.checked_at === null ? null : new Date(row.checked_at),
            id: row.id,
            refusedAt:
              row.refused_at === null ? null : new Date(row.refused_at),
            voices:
              row.voices === null ? null : stored<HeldVoice[]>(row.voices),
          }))
      )
    : [];

export const closeHeldBlock = (db: Db, recordingIds: string[]) =>
  withHolding(db, (client) =>
    client.transaction(() => {
      const id = randomUUID();
      client.query("insert into blocks (id) values (?)").run(id);
      client
        .query(
          "update recordings set block_id = ? where id in (select value from json_each(?))"
        )
        .run(id, JSON.stringify(recordingIds));
    })()
  );

/** What the speech service said of a block: its voices, or null when it refused the audio. */
export const saveHeldVoices = (
  db: Db,
  blockId: string,
  voices: HeldVoice[] | null
) =>
  withHolding(db, (client) =>
    client
      .query(
        voices
          ? "update blocks set checked_at = ?, voices = ? where id = ?"
          : "update blocks set refused_at = ?, voices = ? where id = ?"
      )
      .run(clock().getTime(), voices && JSON.stringify(voices), blockId)
  );

// The ledger first, all of them at once, then the audio: cut off between the two, they read as settled and
// `recoverHolding` ends it.
export async function settleHeld(db: Db, ids: string[], outcome: Outcome) {
  const recordings = heldRecordings(db).filter((r) => ids.includes(r.id));
  db.transaction((tx) => {
    tx.update(heldPages)
      .set({ outcome, settledAt: clock() })
      .where(and(inArray(heldPages.id, ids), isNull(heldPages.settledAt)))
      .run();
    logConversationsOf(tx, recordings);
  });
  await erase(db, ids);
}

// The ledger lets a recording's pages go, so whoever still has them sends them again.
const loseHeld = (
  db: Db,
  { id, pages, sourceId }: Pick<HeldRecording, "id" | "pages" | "sourceId">
) =>
  withdrawRows(db, audioOf(db), (tx) => {
    tx.update(heldPages)
      .set({ outcome: "lost", settledAt: clock() })
      .where(eq(heldPages.id, id))
      .run();
    return { ids: [id], key: null, pages, sourceId };
  });

/** A recording that must not be heard as it is (a quiet range came over it): its pages may come again without the range. */
export async function withdrawHeld(db: Db, recording: HeldRecording) {
  await loseHeld(db, recording);
  await erase(db, [recording.id]);
}

/** When each recording still waiting came in, by its id. */
export const heldSince = (db: Db) =>
  new Map(
    db
      .select({ at: heldPages.receivedAt, id: heldPages.id })
      .from(heldPages)
      .where(isNull(heldPages.settledAt))
      .all()
      .map(({ at, id }) => [id, at])
  );

// At start, before any upload: a recording the ledger settled or never named goes, and so does audio no row names. One the ledger still
// waits for with nothing behind it is lost, and its phone is asked for the pages again.
export async function recoverHolding(db: Db) {
  if (existsSync(fileOf(db)) && withHolding(db, heldFor) !== archiveIdOf(db)) {
    removeHolding(db);
  }
  const waiting = db
    .select()
    .from(heldPages)
    .where(isNull(heldPages.settledAt))
    .all();
  const rawKeys = heldRawKeys(db);
  if (
    !(
      existsSync(fileOf(db)) ||
      existsSync(folderOf(db)) ||
      waiting.length > 0 ||
      rawKeys.length > 0
    )
  ) {
    return;
  }
  mkdirSync(folderOf(db), { recursive: true });
  const files = new Set(
    readdirSync(folderOf(db), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(besideArchive(db, ""), join(entry.parentPath, entry.name))
          .split(sep)
          .join("/")
      )
  );
  forgetLostRawPages(
    db,
    rawKeys.filter((key) => !files.has(key))
  );
  const rows = new Set(heldRecordings(db).map(({ id }) => id));
  const kept = new Set(
    waiting.flatMap(({ id }) =>
      rows.has(id) && files.has(keyOf(id)) ? [id] : []
    )
  );
  for (const row of waiting.filter(({ id }) => !kept.has(id))) {
    await loseHeld(db, row);
  }
  await erase(
    db,
    [...rows].filter((id) => !kept.has(id))
  );
  const named = new Set([...[...kept].map(keyOf), ...rawKeys]);
  for (const file of files) {
    if (!named.has(file)) {
      rmSync(besideArchive(db, file), { force: true });
    }
  }
}
