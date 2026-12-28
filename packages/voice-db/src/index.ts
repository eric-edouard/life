// The archive: one SQLite file, one process writing it (docs/architecture.md). Queries run
// synchronously, so a transaction is a plain function: nothing else runs while it does, and its
// body never awaits (apps/server/AGENTS.md).
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { isCheckoutInAppMachineDir } from "@life/server/src/core/helper-environment";
import { backUpDb, copyDb, openReadOnly } from "@life/server/src/core/sqlite";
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

// Beside `archive.sqlite`: pending audio keys collected before the computer-call DB purge committed, so a
// crash before audio cleanup finishes (or a restored archive import) resumes cleanly on the next start.
export const COMPUTER_CALL_AUDIO_PURGE_PENDING =
  "computer-call-audio-purge.pending.json";

const COMPUTER_RANGE = (col: string) =>
  `(${col} >= 'computer:' and ${col} < 'computer;')`;
const COMPUTER_CONV_ID = "id like '00000000-0000-8001-8000-%'";

const existingTablesOf = ($client: Database): Set<string> =>
  new Set(
    $client
      .query<{ name: string }, []>(
        "select name from sqlite_master where type = 'table'"
      )
      .all()
      .map((r) => r.name)
  );

function hasComputerCallRows($client: Database): boolean {
  const tables = existingTablesOf($client);
  const checks: [string, string][] = [
    ["sources", `select 1 from sources where ${COMPUTER_RANGE("id")} limit 1`],
    [
      "raw_pages",
      `select 1 from raw_pages where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "page_pieces",
      `select 1 from page_pieces where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "timeline_spans",
      `select 1 from timeline_spans where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "backup_files",
      `select 1 from backup_files where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "speech_fragments",
      `select 1 from speech_fragments where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "transcription_jobs",
      `select 1 from transcription_jobs where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "conversations",
      `select 1 from conversations where ${COMPUTER_RANGE("source_id")} or ${COMPUTER_CONV_ID} limit 1`,
    ],
    [
      "button_presses",
      `select 1 from button_presses where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
    [
      "hey_life_wake",
      `select 1 from hey_life_wake where ${COMPUTER_RANGE("source_id")} limit 1`,
    ],
  ];
  return checks.some(
    ([table, sqlText]) =>
      tables.has(table) && $client.query(sqlText).get() !== null
  );
}

function computerCallAudioKeysOf($client: Database): string[] {
  const tables = existingTablesOf($client);
  const keys = new Set<string>();
  const add = (table: string, sqlText: string) => {
    if (!tables.has(table)) {
      return;
    }
    for (const row of $client
      .query<{ key: string | null }, []>(sqlText)
      .all()) {
      if (row.key !== null && row.key !== "") {
        keys.add(row.key);
      }
    }
  };
  add(
    "backup_files",
    `select distinct key from backup_files where ${COMPUTER_RANGE("source_id")}`
  );
  add(
    "transcription_jobs",
    `select distinct object_key as key from transcription_jobs where ${COMPUTER_RANGE("source_id")} and object_key is not null`
  );
  add(
    "speech_fragments",
    `select distinct object_key as key from speech_fragments where ${COMPUTER_RANGE("source_id")} and object_key is not null`
  );
  add(
    "raw_pages",
    `select distinct object_key as key from raw_pages where ${COMPUTER_RANGE("source_id")} and object_key is not null`
  );
  return [...keys].toSorted();
}

function writeAtomicJson(path: string, value: unknown) {
  const partial = `${path}.${randomUUID()}.partial`;
  writeFileSync(partial, `${JSON.stringify(value, null, 2)}\n`);
  try {
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
}

function readExistingPendingAudioPurge(
  path: string
): { backupDir?: string | null; keys?: string[] } | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const backupDir: unknown = Reflect.get(parsed, "backupDir");
    const keys: unknown = Reflect.get(parsed, "keys");
    return {
      backupDir:
        typeof backupDir === "string" || backupDir === null
          ? backupDir
          : undefined,
      keys: Array.isArray(keys)
        ? keys.filter((k): k is string => typeof k === "string")
        : undefined,
    };
  } catch {
    return null;
  }
}

// Before Drizzle DDL or DML mutates the archive: refuse live app mutation from a checkout, take a fresh unique
// pre-change snapshot of `archive.sqlite`, and write a durable pending-audio manifest so post-commit audio cleanup
// survives crashes and archive imports.
function prepareComputerCallPurge($client: Database) {
  if (!hasComputerCallRows($client)) {
    return;
  }
  const file = $client.filename;
  if (!file || file === ":memory:") {
    return;
  }
  if (isCheckoutInAppMachineDir(file)) {
    throw new Error(
      `Refusing to purge computer calls from Life.app's archive (${file}) inside a git checkout`
    );
  }
  const dir = dirname(file);
  const stamp = clock().toISOString().replaceAll(":", "-");
  const backupDir = join(
    dir,
    `archive.before-delete-computer-calls.${stamp}.${randomUUID()}`
  );
  mkdirSync(backupDir, { recursive: true });
  const backupDb = join(backupDir, "archive.sqlite");
  const partialDb = `${backupDb}.partial`;
  try {
    copyDb(file, partialDb);
    renameSync(partialDb, backupDb);
  } catch (error) {
    rmSync(partialDb, { force: true });
    rmSync(backupDir, { force: true, recursive: true });
    throw error;
  }
  const pendingPath = join(dir, COMPUTER_CALL_AUDIO_PURGE_PENDING);
  const existing = readExistingPendingAudioPurge(pendingPath);
  const keys = [
    ...new Set([
      ...(existing?.keys ?? []),
      ...computerCallAudioKeysOf($client),
    ]),
  ].toSorted();
  writeAtomicJson(pendingPath, {
    backupDir,
    createdAt: clock().toISOString(),
    keys,
  });
}

// One-time idempotent deletion of archived `computer:*` call recordings after owner approval (28 Dec 2026).
// Preserves `people` and every Pendant, `android-omi-*`, and `import:*` recording; emits `change_log` tombstones
// so paired phones and Life's derived store drop deleted conversations, chapters, jobs, and turns.
function purgeComputerCallData($client: Database) {
  if (!hasComputerCallRows($client)) {
    return;
  }
  const file = $client.filename;
  if (file && file !== ":memory:" && isCheckoutInAppMachineDir(file)) {
    throw new Error(
      `Refusing to purge computer calls from Life.app's archive (${file}) inside a git checkout`
    );
  }
  const nowMs = clock().getTime();
  $client
    .transaction(() => {
      const jobIds = $client
        .query<{ id: string }, []>(
          `select id from transcription_jobs where ${COMPUTER_RANGE("source_id")}`
        )
        .all()
        .map((r) => r.id);
      const conversationIds = $client
        .query<{ id: string }, []>(
          `select id from conversations where ${COMPUTER_RANGE("source_id")} or ${COMPUTER_CONV_ID}`
        )
        .all()
        .map((r) => r.id);
      const jobsJson = JSON.stringify(jobIds);
      const convsJson = JSON.stringify(conversationIds);

      const logStmt = $client.query<void, [string, string, number]>(
        "insert into change_log (kind, ref, at) values (?, ?, ?)"
      );
      for (const id of conversationIds) {
        logStmt.run("conversation", id, nowMs);
      }
      if (conversationIds.length > 0) {
        for (const row of $client
          .query<{ id: string }, [string]>(
            "select id from chapters where conversation_id in (select value from json_each(?))"
          )
          .all(convsJson)) {
          logStmt.run("chapter", row.id, nowMs);
        }
      }
      for (const id of jobIds) {
        logStmt.run("job", id, nowMs);
      }
      if (jobIds.length > 0) {
        for (const row of $client
          .query<{ ref: string }, [string]>(
            "select job_id || ':' || turn_index as ref from turns where job_id in (select value from json_each(?))"
          )
          .all(jobsJson)) {
          logStmt.run("turn", row.ref, nowMs);
        }
      }

      // Strict FK-safe deletion order (PRAGMA foreign_keys = ON). Never deletes `people`.
      if (jobIds.length > 0 || conversationIds.length > 0) {
        $client.run(
          `delete from voice_profiles where sample_id in (
            select id from voice_samples
            where job_id in (select value from json_each(?1))
               or conversation_id in (select value from json_each(?2))
          )`,
          [jobsJson, convsJson]
        );
        $client.run(
          `delete from voice_samples
          where job_id in (select value from json_each(?1))
             or conversation_id in (select value from json_each(?2))`,
          [jobsJson, convsJson]
        );
        $client.run(
          `delete from search_passages
          where job_id in (select value from json_each(?1))
             or conversation_id in (select value from json_each(?2))`,
          [jobsJson, convsJson]
        );
      }
      if (jobIds.length > 0) {
        $client.run(
          "delete from speaker_assignments where job_id in (select value from json_each(?))",
          [jobsJson]
        );
      }
      if (conversationIds.length > 0) {
        $client.run(
          "delete from search_index where conversation_id in (select value from json_each(?))",
          [convsJson]
        );
        $client.run(
          "delete from chapters where conversation_id in (select value from json_each(?))",
          [convsJson]
        );
        $client.run(
          "delete from intelligence_runs where conversation_id in (select value from json_each(?))",
          [convsJson]
        );
      }
      if (jobIds.length > 0) {
        $client.run(
          "delete from turns where job_id in (select value from json_each(?))",
          [jobsJson]
        );
        $client.run(
          "delete from transcripts where job_id in (select value from json_each(?))",
          [jobsJson]
        );
        $client.run(
          `delete from speech_fragments
          where job_id in (select value from json_each(?))
             or ${COMPUTER_RANGE("source_id")}`,
          [jobsJson]
        );
        $client.run(
          "delete from transcription_jobs where id in (select value from json_each(?))",
          [jobsJson]
        );
      } else {
        $client.run(
          `delete from speech_fragments where ${COMPUTER_RANGE("source_id")}`
        );
      }
      if (conversationIds.length > 0) {
        $client.run(
          "delete from conversations where id in (select value from json_each(?))",
          [convsJson]
        );
      }
      $client.run(`delete from raw_pages where ${COMPUTER_RANGE("source_id")}`);
      $client.run(
        `delete from page_pieces where ${COMPUTER_RANGE("source_id")}`
      );
      $client.run(
        `delete from timeline_spans where ${COMPUTER_RANGE("source_id")}`
      );
      $client.run(
        `delete from backup_files where ${COMPUTER_RANGE("source_id")}`
      );
      $client.run(
        `delete from button_presses where ${COMPUTER_RANGE("source_id")}`
      );
      $client.run(
        `delete from hey_life_wake where ${COMPUTER_RANGE("source_id")}`
      );
      $client.run(`delete from sources where ${COMPUTER_RANGE("id")}`);
    })
    .immediate();
}

/** Read-only inspection used before upgrading: whether the archive holds `computer:*` rows and its latest change_log seq. */
export function readArchiveComputerCallState(file: string): {
  hasComputerCalls: boolean;
  maxSeq: number;
} {
  if (!existsSync(file)) {
    return { hasComputerCalls: false, maxSeq: 0 };
  }
  const db = openReadOnly(file);
  try {
    const tables = existingTablesOf(db);
    const maxSeq = tables.has("change_log")
      ? (db
          .query<{ s: number | null }, []>(
            "select max(seq) as s from change_log"
          )
          .get()?.s ?? 0)
      : 0;
    return { hasComputerCalls: hasComputerCallRows(db), maxSeq };
  } finally {
    db.close();
  }
}

// An old transcript that can't be compressed (no room for the snapshot) stops nothing: all wait as they were for the
// next start, and `tell` hears why.
export const migrateDb = (
  db: ReturnType<typeof connect>,
  tell: (step: PlainTranscripts) => void = () => undefined
) => {
  prepareComputerCallPurge(db.$client);
  migrate(db, { migrationsFolder: MIGRATIONS });
  purgeComputerCallData(db.$client);
  migrateSpeakerKinds(db);
  try {
    compressPlainTranscripts(db, tell);
  } catch (error: unknown) {
    tell({ error, state: "skipped" });
  }
};
