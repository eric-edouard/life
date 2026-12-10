import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { openReadOnly } from "@life/server/src/core/sqlite";
import type { Db } from "@voice/db";
import { connect, migrateDb } from "@voice/db";
import { events } from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { desc, eq, sql } from "drizzle-orm";
import { clearCopiedSearch } from "./passages";

export function archiveFile(db: Db) {
  return db.all<{ file: string }>(sql`pragma database_list`)[0]?.file;
}

export function closeArchive(db: ReturnType<typeof connect> | undefined) {
  db?.$client.close(true);
}

export function copyArchiveFile(file: string, to: string) {
  const source = openReadOnly(file);
  try {
    source.run("vacuum into ?", [to]);
  } finally {
    source.close(true);
  }
  const copy = new Database(to);
  try {
    clearCopiedSearch(copy);
  } finally {
    copy.close(true);
  }
}

export function rowsIn(file: string) {
  const db = openReadOnly(file);
  try {
    const tables = db
      .query<{ name: string }, []>(
        `select name from sqlite_master where type = 'table'
          and name not like 'sqlite_%' and name not like 'search_text%'`
      )
      .all();
    return Object.fromEntries(
      tables.map(({ name }) => [
        name,
        (
          db.query(`select count(*) as n from "${name}"`).get() as {
            n: number;
          }
        ).n,
      ])
    );
  } finally {
    db.close();
  }
}

export const METADATA_TABLES = new Set([
  "__drizzle_migrations",
  "search_text",
  "search_text_config",
  "search_text_content",
  "search_text_data",
  "search_text_docsize",
  "search_text_idx",
]);

export const isMetadataTable = (name: string) =>
  name.startsWith("sqlite_") || METADATA_TABLES.has(name);

export let cachedOwnerTables: ReadonlySet<string> | undefined;

export function knownOwnerTables(): ReadonlySet<string> {
  if (!cachedOwnerTables) {
    const db = connect(":memory:");
    try {
      migrateDb(db);
      cachedOwnerTables = new Set(
        db.$client
          .query<{ name: string }, []>(
            "select name from sqlite_master where type = 'table'"
          )
          .all()
          .map((t) => t.name)
          .filter((name) => !isMetadataTable(name))
      );
    } finally {
      db.$client.close(true);
    }
  }
  return cachedOwnerTables;
}

export function assertEmptyArchive(file: string) {
  if (!existsSync(file)) {
    return;
  }
  const mainSize = statSync(file).size;
  const walSize = statSync(`${file}-wal`, { throwIfNoEntry: false })?.size ?? 0;
  if (mainSize === 0 && walSize === 0) {
    return;
  }
  // Not read-only: a WAL file left without its `-shm` opens and recovers only so (no server runs).
  const db = new Database(file, { readwrite: true });
  try {
    const tables = db
      .query<{ name: string }, []>(
        "select name from sqlite_master where type = 'table' order by name"
      )
      .all()
      .map((t) => t.name);
    const known = knownOwnerTables();
    const unexpected = tables.filter(
      (name) => !(isMetadataTable(name) || known.has(name))
    );
    if (unexpected.length > 0) {
      throw new Error(
        `${file} (unexpected tables: ${unexpected.join(", ")}) holds an archive already`
      );
    }
    const occupied: string[] = [];
    for (const name of tables) {
      if (isMetadataTable(name)) {
        continue;
      }
      const quoted = name.replaceAll('"', '""');
      if (db.query(`select 1 from "${quoted}" limit 1`).get() !== null) {
        occupied.push(name);
      }
    }
    if (occupied.length > 0) {
      throw new Error(
        `${file} (${occupied.join(", ")}) holds an archive already`
      );
    }
  } finally {
    db.close();
  }
}

export function settleArchive(
  file: string,
  m: { counts: Record<string, number> }
) {
  const counts = rowsIn(file);
  const off = Object.keys(m.counts).filter((t) => counts[t] !== m.counts[t]);
  if (off.length > 0) {
    throw new Error(`archive.sqlite is not as counted (${off.join(", ")})`);
  }
  const db = connect(file);
  migrateDb(db);
  db.$client.run("insert into search_text(search_text) values ('rebuild')");
  db.$client.run("pragma journal_mode = delete");
  db.$client.close(true);
}

export function readLiveRanges(db: Db) {
  return db.all<{ end: number; start: number }>(
    sql`select capture_started_at as start, capture_ended_at as end
      from conversations where retired_at is null`
  );
}

export function lastArchiveCheck(db: Db) {
  return db
    .select({ fields: events.fields })
    .from(events)
    .where(eq(events.name, "archive.checked"))
    .orderBy(desc(events.at), desc(sql`rowid`))
    .get();
}

// The page ranges of `rows` (a source's, as `source_id, pages`) starting at or before the end of an
// earlier one of the same source: each overlap counted once. Ranges in one row are disjoint.
const twice = (rows: SQL) => sql`(select count(*) from (
    select r.value ->> 0 as first, max(r.value ->> 1) over (partition by x.source_id
      order by r.value ->> 0, r.value ->> 1 rows between unbounded preceding and 1 preceding) as before
    from (${rows}) x, json_each(x.pages) r)
  where first <= before)`;

/** Counts owner speaker assignments whose job is held by no live conversation, using a non-correlated list subquery. */
export const STRANDED_NAMES_SQL = sql`select count(*) from speaker_assignments a where a.source = 'owner'
  and a.job_id not in (select job_id from conversation_jobs)`;

export function readArchiveCounts(db: Db) {
  // `get` on raw SQL gives the values alone; `all` names them.
  const [counts] = db.all<{
    deadPassages: number;
    pagesTwice: number;
    strandedNames: number;
    strayTurns: number;
  }>(sql`
    with live as (select * from conversations where retired_at is null)
    select
      (select count(*) from (
        select kind, at, max(ends) over (order by at, kind rows unbounded preceding) as held_until
        from (select 0 as kind, capture_started_at as at, capture_ended_at as ends from live
          union all select 1, start_at, null from turns))
        where kind = 1 and (held_until is null or held_until <= at)) as "strayTurns",
      (select count(*) from search_passages s where not exists (
        select 1 from live where live.id = s.conversation_id)) as "deadPassages",
      (${STRANDED_NAMES_SQL}) as "strandedNames",
      ${twice(sql`select source_id, pages from transcription_jobs
        where state <> 'failed' and pages is not null`)}
        + ${twice(sql`select source_id, pages from speech_fragments`)} as "pagesTwice"`);
  if (!counts) {
    throw new Error("the archive check returned nothing");
  }
  return counts;
}
