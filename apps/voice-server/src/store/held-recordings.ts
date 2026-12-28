// The holding store's file and what waits in it (holding.ts puts recordings in and takes them out): `holding.sqlite` and
// `holding/` beside the archive.
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { existsSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import type { JobMap } from "@voice/db/schema";
import { heldPages } from "@voice/db/schema";
import { isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { captureRange } from "../shared/index";
import type { AudioStore } from "./audio-store";
import { diskAudioStore } from "./audio-store";
import { reportError } from "./error-reporting";
import { HELD } from "./held-keys";
import { everKeptOnlySomeVoices } from "./recording-choices";
import type { Sample } from "./samples";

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

/** What one turn of a block sounds like and when: enough to say whose voice it is, and none of its words. */
export type HeldVoice = { at: number } & Pick<
  Sample,
  | "durationSeconds"
  | "embedding"
  | "modelId"
  | "modelRevision"
  | "speakerLabel"
  | "turnIndex"
>;
/** Recordings heard together, as the cutter would close them. `voices` is null until the speech service heard any. */
export interface HeldBlock {
  /** When all its voices could first be told from the owner's. */
  checkedAt: Date | null;
  id: string;
  /** When the speech service last refused its audio or some of its voices: null once all are read. */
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

export const besideArchive = (db: Db, name: string) => {
  const [main] = db.all<{ file: string }>(
    sql`select file from pragma_database_list where name = 'main'`
  );
  if (main === undefined || main.file === "") {
    throw new Error("an archive in memory holds no recordings back");
  }
  return join(dirname(main.file), name);
};
export const fileOf = (db: Db) => besideArchive(db, "holding.sqlite");
export const folderOf = (db: Db) => besideArchive(db, HELD);
export const keyOf = (id: string) => `${HELD}/${id}.ogg`;
const ARCHIVE_ID = "pragma application_id";
export const archiveIdOf = (db: Db) =>
  db.all<{ application_id: number }>(sql.raw(ARCHIVE_ID))[0]?.application_id ??
  0;
export const heldFor = (client: Database) =>
  client.query<{ application_id: number }, []>(ARCHIVE_ID).get()
    ?.application_id ?? 0;

// One connection while something is done, so a deleted word never waits in an open log.
export function withHolding<T>(db: Db, read: (client: Database) => T): T {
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
        client.run(`create table owner_heard (
          source_id text not null, at integer not null, primary key (source_id, at)) without rowid`);
      })();
    }
    const out = read(client);
    client.run("pragma wal_checkpoint(truncate)");
    return out;
  } finally {
    client.close(true);
  }
}

/** The store's own file comes before any audio in its folder: it is what says at a start that the folder is Life's. */
export const makeHolding = (db: Db) => {
  if (!existsSync(fileOf(db))) {
    withHolding(db, () => undefined);
  }
};

export const audioOf = (db: Db): AudioStore =>
  diskAudioStore(besideArchive(db, ""));

// The audio store as a thin phone's pages see it: a key under `holding/` is a file of the holding store, any other `audio`'s.
export function withHeldPages(db: Db, audio: AudioStore): AudioStore {
  const storeOf = (key: string) =>
    key.startsWith(`${HELD}/`) ? audioOf(db) : audio;
  return {
    delete: (key) => storeOf(key).delete(key),
    get: (key) => storeOf(key).get(key),
    matches: (key, ...rest) => storeOf(key).matches(key, ...rest),
    put: (key, ...rest) => {
      if (key.startsWith(`${HELD}/`)) {
        makeHolding(db);
        // One already there was written long ago, and counts as just written for the sweep.
        const path = besideArchive(db, key);
        if (existsSync(path)) {
          utimesSync(path, clock(), clock());
        }
      }
      return storeOf(key).put(key, ...rest);
    },
  };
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

/** The recordings the ledger still waits for. Any other in the store is only to be deleted. */
export const waitingRecordings = (db: Db) => {
  const recordings = heldRecordings(db);
  if (recordings.length === 0) {
    return [];
  }
  const since = heldSince(db);
  return recordings.filter(({ id }) => since.has(id));
};

/** A recording's audio. Null when it can't be read as it came: only its own block waits for a read that works. */
export async function heldAudio(
  db: Db,
  { audioSha256, id }: Pick<HeldRecording, "audioSha256" | "id">
) {
  const audio = await audioOf(db)
    .get(keyOf(id))
    .catch((error: unknown) => {
      reportError(db, "held audio read", error);
      return null;
    });
  return audio && sha256Hex(audio) === audioSha256 ? audio : null;
}

/** When what still waits was captured. */
export const waitingSpans = (db: Db) =>
  everKeptOnlySomeVoices()
    ? waitingRecordings(db).flatMap(({ map, sourceId }) => {
        const range = captureRange(map);
        return range ? [{ ...range, sourceId }] : [];
      })
    : [];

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

/**
 * What the speech service said of a block: its voices, all of them or those it could read, or null when it refused the
 * audio. What was read before stays then.
 */
export const saveHeldVoices = (
  db: Db,
  blockId: string,
  voices: HeldVoice[] | null,
  isComplete: boolean
) =>
  withHolding(db, (client) =>
    client
      .query(
        "update blocks set refused_at = ?, voices = coalesce(?, voices) where id = ?"
      )
      .run(
        isComplete ? null : clock().getTime(),
        voices && JSON.stringify(voices),
        blockId
      )
  );

/** Remembers when the owner was heard, past the recordings that showed it: what comes later of that conversation follows. */
export const saveOwnerHeard = (db: Db, sourceId: string, at: number[]) =>
  withHolding(db, (client) =>
    client
      .query(
        "insert or ignore into owner_heard select ?, value from json_each(?)"
      )
      .run(sourceId, JSON.stringify(at.map(Math.round)))
  );

/** When the owner was heard in that time. */
export const ownerHeardAt = (
  db: Db,
  sourceId: string,
  { end, start }: { end: number; start: number }
) =>
  withHolding(db, (client) =>
    client
      .query<{ at: number }, [string, number, number]>(
        "select at from owner_heard where source_id = ? and at between ? and ?"
      )
      .all(sourceId, start, end)
      .map(({ at }) => at)
  );

/** The first time a block's voices could be told from the owner's. */
export const markHeldChecked = (db: Db, blockId: string) =>
  withHolding(db, (client) =>
    client
      .query("update blocks set checked_at = ? where id = ?")
      .run(clock().getTime(), blockId)
  );
