import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { openReadOnly, openWritable } from "../core/sqlite";
import type { Unit } from "../records/unit";
import { messageRefOf } from "./deletions";
import { INDEX, readUnits } from "./memory-files";

export const UNIT_QUOTES = join(dirname(INDEX), "unit-quotes.sqlite");
const SCHEMA = `create table if not exists quotes (
  ref text, unit text, date text, primary key(ref, unit));
create index if not exists quotes_date on quotes(date);`;

function insertUnitQuotes(db: Database, units: Unit[]) {
  const insert = db.prepare("insert or replace into quotes values (?, ?, ?)");
  for (const u of units) {
    for (const ref of u.quotes ?? []) {
      insert.run(messageRefOf(u.source, ref), u.id, u.date);
    }
  }
}

/** A missing derived index is rebuilt once from units; subsequent reads seek only the asked refs. */
async function openQuoteIndex() {
  const missing = !existsSync(UNIT_QUOTES);
  const units = missing ? await readUnits() : [];
  mkdirSync(dirname(UNIT_QUOTES), { recursive: true });
  const db = openWritable(UNIT_QUOTES);
  try {
    db.run(SCHEMA);
    if (missing) {
      db.transaction(() => insertUnitQuotes(db, units))();
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

/** Refresh the quoted-id index for exactly the days written by writeUnits, including removed quotes. */
export async function indexUnitQuotes(dates: string[], units: Unit[]) {
  const db = await openQuoteIndex();
  try {
    db.transaction(() => {
      db.query(
        "delete from quotes where date in (select value from json_each(?))"
      ).run(JSON.stringify(dates));
      insertUnitQuotes(db, units);
    })();
  } finally {
    db.close();
  }
}

/** Only the days whose units quote one of these source-qualified message refs. */
export async function readUnitQuoteDays(refs: string[]): Promise<string[]> {
  if (!refs.some((r) => r.startsWith("msg:"))) {
    return [];
  }
  if (!existsSync(UNIT_QUOTES)) {
    const built = await openQuoteIndex();
    built.close();
  }
  const db = openReadOnly(UNIT_QUOTES);
  try {
    return db
      .query<{ date: string }, [string]>(
        "select distinct date from quotes where ref in (select value from json_each(?)) order by date"
      )
      .all(JSON.stringify(refs))
      .map((r) => r.date);
  } finally {
    db.close();
  }
}
