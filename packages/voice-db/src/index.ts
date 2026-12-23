// The archive: one SQLite file, one process writing it (docs/architecture.md). Queries run
// synchronously, so a transaction is a plain function: nothing else runs while it does, and its
// body never awaits (apps/server/AGENTS.md).
import { Database } from "bun:sqlite";
import { join } from "node:path";

import { backUpDb } from "@life/server/src/core/sqlite";
import type { SQL } from "drizzle-orm";
import { count } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { BaseSQLiteDatabase, SQLiteTable } from "drizzle-orm/sqlite-core";

import {
  conversations,
  diagnostics,
  heartbeats,
  intelligenceRuns,
  macWatch,
  people,
  quietRanges,
  searchIndex,
  searchPassages,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
  voiceProfiles,
  voiceSamples,
} from "./schema";
import { compressJsonText } from "./schema/columns";

export const schema = {
  conversations,
  diagnostics,
  heartbeats,
  intelligenceRuns,
  macWatch,
  people,
  quietRanges,
  searchIndex,
  searchPassages,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
  voiceProfiles,
  voiceSamples,
};

// Satisfied by both the database and a transaction.
export type Db = BaseSQLiteDatabase<"sync", void, typeof schema>;

// The rows of `table` matching `where`, read synchronously (`db.$count` answers only through a
// promise).
export const countRows = (db: Db, table: SQLiteTable, where?: SQL) =>
  db.select({ n: count() }).from(table).where(where).get()?.n ?? 0;

// The server's own connection, or a script's read-only one (`readonly`: the live archive). Close it with
// `$client.close(true)`: a plain `close()` keeps the file open until Drizzle's statements are collected, and Windows
// can't remove or rename an open file.
export function connect(file: string, { readonly = false } = {}) {
  const client = new Database(file, readonly ? { readonly } : { create: true });
  client.run("pragma busy_timeout = 5000");
  if (!readonly) {
    client.run("pragma journal_mode = wal");
    client.run("pragma synchronous = full");
    client.run("pragma foreign_keys = on");
  }
  return drizzle({ client, schema });
}

// One server per archive: an exclusive lock on `<file>.lock`, held until the process ends (the OS
// drops it on a crash too). A second server throws here, before it migrates or ticks.
export function holdArchive(file: string) {
  const lock = new Database(`${file}.lock`, { create: true });
  try {
    lock.run("pragma locking_mode = exclusive");
    lock.run("begin exclusive");
  } catch (cause) {
    lock.close();
    throw new Error(`another server holds ${file}`, { cause });
  }
  return lock;
}

// Beside this file, or inside a compiled server's binary: `bun build --compile --asset` embeds the folder under its
// own name beside every module (apps/server/scripts/build-server.ts).
export const MIGRATIONS = join(import.meta.dir, "migrations");

const CONVERT_BATCH = 50;

// v0.10 and older stored a transcript as plain JSON text, which `compressedJson` can't read. By storage type, so rows an
// update already left behind are found too; one snapshot beside the archive first, then all of them or none.
function compressPlainTranscripts({ $client }: ReturnType<typeof connect>) {
  const plain = $client.query<
    { parsed: string | Uint8Array; raw: string | Uint8Array; rowid: number },
    [number]
  >(
    "select rowid, raw, parsed from transcripts where typeof(raw) = 'text' or typeof(parsed) = 'text' limit ?"
  );
  if (plain.all(1).length === 0) {
    return;
  }
  if ($client.filename !== ":memory:") {
    backUpDb($client.filename, "archive.before-zstd-transcripts.");
  }
  const update = $client.query(
    "update transcripts set raw = ?, parsed = ? where rowid = ?"
  );
  const compressed = (value: string | Uint8Array) =>
    typeof value === "string" ? compressJsonText(value) : value;
  $client
    .transaction(() => {
      let rows = plain.all(CONVERT_BATCH);
      while (rows.length > 0) {
        for (const { parsed, raw, rowid } of rows) {
          update.run(compressed(raw), compressed(parsed), rowid);
        }
        rows = plain.all(CONVERT_BATCH);
      }
    })
    .immediate();
}

export const migrateDb = (db: ReturnType<typeof connect>) => {
  migrate(db, { migrationsFolder: MIGRATIONS });
  compressPlainTranscripts(db);
};
