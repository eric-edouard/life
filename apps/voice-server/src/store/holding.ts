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
import { and, eq, isNull, sql } from "drizzle-orm";

import type { AudioStore } from "./audio-store";
import { diskAudioStore, storeAudio } from "./audio-store";
import { heldAlready } from "./held-pages";
import { HELD, heldRawKeys, forgetLostRawPages } from "./held-raw-pages";
import type { BlockIdentity } from "./jobs";
import { holderOf, withdrawRows } from "./jobs";

type Outcome = "deleted" | "released";

export interface HeldRecording {
  audioSha256: string;
  id: string;
  map: JobMap;
  pages: [number, number][];
  sourceId: string;
}
interface HeldRow {
  audio_sha256: string;
  id: string;
  map: string;
  pages: string;
  source_id: string;
}

const besideArchive = (db: Db, name: string) => {
  const [main] = db.all<{ file: string }>(
    sql`select file from pragma_database_list where name = 'main'`
  );
  if (!main?.file) {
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
    if (!client.query("select 1 from sqlite_master").get()) {
      client.transaction(() => {
        client.run(`pragma application_id = ${archiveIdOf(db)}`);
        client.run(`create table recordings (
          id text primary key not null, source_id text not null, pages text not null, map text not null,
          audio_sha256 text not null)`);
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
      .query("insert into recordings values (?, ?, ?, ?, ?)")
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
    if (!holder) {
      tx.insert(heldPages).values({ id, pages, sourceId }).run();
    }
    return holder;
  });
  if (known) {
    await erase(db, id);
    return known;
  }
  return { id, jobId: null, pages };
}

async function erase(db: Db, id: string) {
  await audioOf(db).delete(keyOf(id));
  withHolding(db, (client) =>
    client.query("delete from recordings where id = ?").run(id)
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
            id: row.id,
            map: JSON.parse(row.map),
            pages: JSON.parse(row.pages),
            sourceId: row.source_id,
          }))
      )
    : [];

export const heldAudio = (db: Db, id: string) => audioOf(db).get(keyOf(id));

// The ledger first, then the audio: cut off between the two, it reads as settled and `recoverHolding` ends it.
export async function settleHeld(db: Db, id: string, outcome: Outcome) {
  db.update(heldPages)
    .set({ outcome, settledAt: clock() })
    .where(and(eq(heldPages.id, id), isNull(heldPages.settledAt)))
    .run();
  await erase(db, id);
}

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
    await withdrawRows(db, audioOf(db), (tx) => {
      tx.update(heldPages)
        .set({ outcome: "lost", settledAt: clock() })
        .where(eq(heldPages.id, row.id))
        .run();
      return {
        ids: [row.id],
        key: null,
        pages: row.pages,
        sourceId: row.sourceId,
      };
    });
  }
  for (const id of rows) {
    if (!kept.has(id)) {
      await erase(db, id);
    }
  }
  const named = new Set([...[...kept].map(keyOf), ...rawKeys]);
  for (const file of files) {
    if (!named.has(file)) {
      rmSync(besideArchive(db, file), { force: true });
    }
  }
}
