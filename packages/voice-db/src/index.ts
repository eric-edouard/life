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

// What became of the old transcripts at this start: how many, or why they wait.
export type PlainTranscripts =
  | { count: number; state: "done" | "started" }
  | { error: unknown; state: "skipped" };

// v0.10 and older stored a transcript as plain JSON text, which `compressedJson` can't read. By storage type, so rows an
// update already left behind are found too; one snapshot beside the archive first, then all of them or none.
function compressPlainTranscripts(
  { $client }: ReturnType<typeof connect>,
  tell: (step: PlainTranscripts) => void
) {
  const isPlain = "(typeof(raw) = 'text' or typeof(parsed) = 'text')";
  const count =
    $client
      .query<{ n: number }, []>(
        `select count(*) as n from transcripts where ${isPlain}`
      )
      .get()?.n ?? 0;
  if (count === 0) {
    return;
  }
  tell({ count, state: "started" });
  if ($client.filename !== ":memory:") {
    backUpDb($client.filename, "archive.before-zstd-transcripts.");
  }
  const read = $client.query<
    { parsed: string | Uint8Array; raw: string | Uint8Array; rowid: number },
    [number]
  >(
    `select rowid, raw, parsed from transcripts where rowid > ? and ${isPlain} order by rowid limit ${CONVERT_BATCH}`
  );
  const update = $client.query(
    "update transcripts set raw = ?, parsed = ? where rowid = ?"
  );
  const compressed = (value: string | Uint8Array) =>
    typeof value === "string" ? compressJsonText(value) : value;
  $client
    .transaction(() => {
      let rows = read.all(0);
      while (rows.length > 0) {
        for (const { parsed, raw, rowid } of rows) {
          update.run(compressed(raw), compressed(parsed), rowid);
        }
        rows = read.all(rows.at(-1)?.rowid ?? 0);
      }
    })
    .immediate();
  tell({ count, state: "done" });
}

const SPEAKER_KINDS_KEY = "speakerKinds";

// Earlier intelligence runs stored unnamed speaker kinds under a separate key instead of
// `result.speakerIdentities`. Convert them once behind a backup so runtime reads only `speakerIdentities`.
function migrateSpeakerKinds({ $client }: ReturnType<typeof connect>) {
  const hasKey = `json_type(result, '$.${SPEAKER_KINDS_KEY}') is not null`;
  const count =
    $client
      .query<{ n: number }, []>(
        `select count(*) as n from intelligence_runs where ${hasKey}`
      )
      .get()?.n ?? 0;
  if (count === 0) {
    return;
  }
  if ($client.filename !== ":memory:") {
    backUpDb($client.filename, "archive.before-speaker-kinds.");
  }
  const read = $client.query<{ result: string; rowid: number }, [number]>(
    `select rowid, result from intelligence_runs where rowid > ? and ${hasKey} order by rowid limit ${CONVERT_BATCH}`
  );
  const update = $client.query(
    "update intelligence_runs set result = ? where rowid = ?"
  );
  $client
    .transaction(() => {
      let rows = read.all(0);
      while (rows.length > 0) {
        for (const { result, rowid } of rows) {
          const raw: unknown = JSON.parse(result);
          if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
            continue;
          }
          const parsed: Record<string, unknown> = { ...raw };
          const rawField = parsed[SPEAKER_KINDS_KEY];
          const rawKinds: unknown[] = Array.isArray(rawField)
            ? Array.from<unknown>(rawField)
            : [];
          const kinds = rawKinds.flatMap((k) => {
            if (typeof k !== "object" || k === null) {
              return [];
            }
            const jobId: unknown = Reflect.get(k, "jobId");
            const kind: unknown = Reflect.get(k, "kind");
            const speakerLabel: unknown = Reflect.get(k, "speakerLabel");
            return typeof jobId === "string" &&
              typeof kind === "string" &&
              typeof speakerLabel === "string"
              ? [{ jobId, kind, speakerLabel }]
              : [];
          });
          const existing: unknown[] = Array.isArray(parsed.speakerIdentities)
            ? Array.from<unknown>(parsed.speakerIdentities)
            : [];
          const converted = kinds.map((k) => ({
            evidenceTurnIds: [],
            jobId: k.jobId,
            kind: k.kind,
            name: null,
            personId: null,
            speakerLabel: k.speakerLabel,
            withOwner: null,
          }));
          if (converted.length > 0) {
            parsed.speakerIdentities = [...converted, ...existing];
          }
          Reflect.deleteProperty(parsed, SPEAKER_KINDS_KEY);
          update.run(JSON.stringify(parsed), rowid);
        }
        rows = read.all(rows.at(-1)?.rowid ?? 0);
      }
    })
    .immediate();
}

// An old transcript that can't be compressed (no room for the snapshot) stops nothing: all wait as they were for the
// next start, and `tell` hears why.
export const migrateDb = (
  db: ReturnType<typeof connect>,
  tell: (step: PlainTranscripts) => void = () => undefined
) => {
  migrate(db, { migrationsFolder: MIGRATIONS });
  migrateSpeakerKinds(db);
  try {
    compressPlainTranscripts(db, tell);
  } catch (error: unknown) {
    tell({ error, state: "skipped" });
  }
};
