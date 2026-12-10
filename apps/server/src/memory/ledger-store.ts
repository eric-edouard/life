import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { daysBefore } from "../core/clock";
import { OWNER_DATA_DIR } from "../core/paths";
import { LedgerEntry } from "../records/ledger-entry";
import {
  INDEX_PATH,
  readStateStamp,
  syncLogInDb,
  withMemoryStore,
} from "./memory-store";

// Incremental ledger store inside `derived/memory/index.sqlite` (`ledger_lines`): one read path for whole-set
// `readLedger` (in-process fold fed by `seq > lastSeq`, 1 append parses 1 row) and required-bound ledger queries.

const LEDGER_FILE = join(OWNER_DATA_DIR, "memory", "ledger.jsonl");

function todoKeyOf(e: LedgerEntry): string | null {
  if ("key" in e && typeof e.key === "string") {
    return e.key;
  }
  if (
    "item" in e &&
    e.item &&
    typeof e.item === "object" &&
    "key" in e.item &&
    typeof e.item.key === "string"
  ) {
    return e.item.key;
  }
  return null;
}

function insertLedgerRows(db: Database, rows: readonly LedgerEntry[]) {
  const ins = db.prepare(
    "insert into ledger_lines (kind, id, target, at, todo_key, has_instruction, raw_json) values (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const e of rows) {
    ins.run(
      e.kind,
      "id" in e && typeof e.id === "string" ? e.id : null,
      "target" in e && typeof e.target === "string" ? e.target : null,
      e.at,
      todoKeyOf(e),
      e.kind === "ask" && "instruction" in e && e.instruction ? 1 : 0,
      JSON.stringify(e)
    );
  }
}

/** Syncs `memory/ledger.jsonl` into `ledger_lines`. */
export function syncLedgerInDb(db: Database, file = LEDGER_FILE): boolean {
  return syncLogInDb(db, file, LedgerEntry, {
    epochKey: "ledger_epoch",
    onReset: () => {
      db.run("delete from ledger_lines");
    },
    onRows: (rows) => insertLedgerRows(db, rows),
  });
}

/** In-process `ledger.jsonl` fold fed incrementally by `seq > lastSeq` from `index.sqlite` (1 append parses 1 row). */
let ledgerFoldCache:
  | {
      asks: Map<string, number>;
      entries: LedgerEntry[];
      epoch: string;
      lastSeq: number;
      path: string;
    }
  | undefined;

export function readLedgerIncremental(
  file = LEDGER_FILE,
  indexPath = INDEX_PATH
): { asks: ReadonlyMap<string, number>; entries: readonly LedgerEntry[] } {
  return withMemoryStore((db) => {
    syncLedgerInDb(db, file);
    const epoch = `${readStateStamp(db, "db_id") ?? "0"}:${readStateStamp(db, "ledger_epoch") ?? "0"}`;
    if (
      !ledgerFoldCache ||
      ledgerFoldCache.epoch !== epoch ||
      ledgerFoldCache.path !== `${indexPath}|${file}`
    ) {
      ledgerFoldCache = {
        asks: new Map(),
        entries: [],
        epoch,
        lastSeq: 0,
        path: `${indexPath}|${file}`,
      };
    }
    const rows = db
      .query<{ raw_json: string; seq: number }, [number]>(
        "select seq, raw_json from ledger_lines where seq > ? order by seq"
      )
      .all(ledgerFoldCache.lastSeq);
    for (const r of rows) {
      const e = JSON.parse(r.raw_json) as LedgerEntry;
      if (e.kind === "ask") {
        ledgerFoldCache.asks.set(e.id, ledgerFoldCache.entries.length);
      }
      ledgerFoldCache.entries.push(e);
      ledgerFoldCache.lastSeq = r.seq;
    }
    return { asks: ledgerFoldCache.asks, entries: ledgerFoldCache.entries };
  }, indexPath);
}

/** Narrow ledger query for entries within ±1 UTC day of `date` (caller filters `localDate(a.at) === date`). */
export function readLedgerNearDay(
  date: string,
  file = LEDGER_FILE,
  indexPath = INDEX_PATH
): LedgerEntry[] {
  const from = `${daysBefore(date, 1)}T00:00:00.000Z`;
  const to = `${daysBefore(date, -1)}T23:59:59.999Z`;
  return withMemoryStore((db) => {
    syncLedgerInDb(db, file);
    return db
      .query<{ raw_json: string; seq: number }, [string, string]>(
        "select seq, raw_json from ledger_lines where at >= ? and at <= ?"
      )
      .all(from, to)
      .toSorted((a, b) => a.seq - b.seq)
      .map((r) => JSON.parse(r.raw_json) as LedgerEntry);
  }, indexPath);
}

/** Narrow ledger query for to-do lines matching `prefix` (`target >= prefix and target < prefix\uffff`). */
export function readLedgerForTodoPrefix(
  prefix: string,
  file = LEDGER_FILE,
  indexPath = INDEX_PATH
): LedgerEntry[] {
  return withMemoryStore((db) => {
    syncLedgerInDb(db, file);
    return db
      .query<{ raw_json: string; seq: number }, [string, string]>(
        "select seq, raw_json from ledger_lines where target >= ? and target < ?"
      )
      .all(prefix, `${prefix}\uffff`)
      .toSorted((a, b) => a.seq - b.seq)
      .map((r) => JSON.parse(r.raw_json) as LedgerEntry);
  }, indexPath);
}

/** Narrow ledger query for a single ask by `id`. */
export function readLedgerAskById(
  id: string,
  file = LEDGER_FILE,
  indexPath = INDEX_PATH
): LedgerEntry | undefined {
  return withMemoryStore((db) => {
    syncLedgerInDb(db, file);
    const row = db
      .query<{ raw_json: string }, [string]>(
        "select raw_json from ledger_lines where id = ? and kind = 'ask' order by seq desc limit 1"
      )
      .get(id);
    return row ? (JSON.parse(row.raw_json) as LedgerEntry) : undefined;
  }, indexPath);
}

/** Narrow ledger query for legacy asks carrying an `instruction` and their target update/reply lines. */
export function readLedgerByKind(
  kind: "ask",
  file = LEDGER_FILE,
  indexPath = INDEX_PATH
): LedgerEntry[] {
  return withMemoryStore((db) => {
    syncLedgerInDb(db, file);
    const asks = db
      .query<{ id: string; raw_json: string; seq: number }, [string]>(
        "select seq, id, raw_json from ledger_lines where kind = ? and has_instruction = 1 order by seq"
      )
      .all(kind);
    if (asks.length === 0) {
      return [];
    }
    const ids = JSON.stringify(asks.map((a) => a.id));
    const replies = db
      .query<{ raw_json: string; seq: number }, [string]>(
        "select seq, raw_json from ledger_lines where target in (select value from json_each(?)) order by seq"
      )
      .all(ids);
    return [...asks, ...replies]
      .sort((a, b) => a.seq - b.seq)
      .map((r) => JSON.parse(r.raw_json) as LedgerEntry);
  }, indexPath);
}
