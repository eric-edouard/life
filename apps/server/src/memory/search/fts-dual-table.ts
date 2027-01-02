import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { openWritable } from "../../core/sqlite";
import {
  isRebuildable,
  readUserVersion,
  removeProjection,
} from "../store/projection";

// Shared SQLite FTS5 dual-table primitives (primary unicode61+prefix table + secondary trigram table for
// non-space-delimited scripts) used by derived search indexes (`chat-search-index.ts`, `screen-words-store.ts`).

/** Thai Unicode block for routing Thai text to a trigram FTS5 table. */
export const THAI_SCRIPT = /[\u0E00-\u0E7F]/;

/** Non-space-delimited scripts (Thai, Japanese Kana, CJK Ideographs, Hangul) routed to trigram + short-gram indexes. */
export const CJK_OR_THAI =
  /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;
export const CJK_OR_THAI_RUNS =
  /[\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]+/g;

/** Configuration for a paired primary (unicode61) + trigram FTS5 virtual table pair. */
export interface DualFtsSpec {
  columns: readonly string[];
  primary: string;
  routePattern: RegExp;
  trigram: string;
}

/** DDL creating both the primary unicode61+prefix FTS5 table and its paired trigram FTS5 table. */
export function dualFtsSchemaOf(spec: DualFtsSpec): string {
  const cols = spec.columns.join(", ");
  return [
    `create virtual table if not exists ${spec.primary} using fts5(${cols}, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');`,
    `create virtual table if not exists ${spec.trigram} using fts5(${cols}, tokenize = 'trigram');`,
  ].join("\n");
}

/** Drops every table in `tables` and recreates `schema`. */
export function resetFtsTables(
  db: Database,
  tables: readonly string[],
  schema: string
) {
  for (const table of tables) {
    db.run(`drop table if exists ${table}`);
  }
  db.run(schema);
}

export interface VersionedFtsDbConfig {
  dropTables: readonly string[];
  rebuildOnCorrupt?: boolean;
  schema: string;
  version: number;
}

function initVersionedFtsDb(path: string, config: VersionedFtsDbConfig) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 30_000);
  try {
    db.run("pragma secure_delete = on");
    const needsVacuum = db
      .transaction(() => {
        if (readUserVersion(db) !== config.version) {
          resetFtsTables(db, config.dropTables, config.schema);
          db.run(`pragma user_version = ${config.version}`);
          return true;
        }
        db.run(config.schema);
        return false;
      })
      .immediate();
    if (needsVacuum) {
      db.run("vacuum");
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Opens a versioned derived FTS5 SQLite store with `secure_delete = on`, resetting and vacuuming on version mismatch.
 * When `rebuildOnCorrupt` is set, rebuildable corruption removes and recreates the projection.
 */
export function openVersionedFtsDb(
  path: string,
  config: VersionedFtsDbConfig
): Database {
  try {
    return initVersionedFtsDb(path, config);
  } catch (error) {
    if (!(config.rebuildOnCorrupt === true && isRebuildable(error))) {
      throw error;
    }
    removeProjection(path);
    return initVersionedFtsDb(path, config);
  }
}

/**
 * Inserts/replaces a row in the primary FTS5 table and, when any column value matches `spec.routePattern`, also in
 * the trigram table. Returns true when routed to the trigram table.
 */
export function insertDualFtsRow(
  db: Database,
  spec: DualFtsSpec,
  rowid: number,
  values: readonly string[]
): boolean {
  const cols = ["rowid", ...spec.columns].join(", ");
  const placeholders = ["?", ...spec.columns.map(() => "?")].join(", ");
  db.query<unknown, (number | string)[]>(
    `insert or replace into ${spec.primary} (${cols}) values (${placeholders})`
  ).run(rowid, ...values);
  const routed = values.some((v) => spec.routePattern.test(v));
  if (routed) {
    db.query<unknown, (number | string)[]>(
      `insert or replace into ${spec.trigram} (${cols}) values (${placeholders})`
    ).run(rowid, ...values);
  }
  return routed;
}

/** Deletes `rowid` from both FTS5 tables. */
export function deleteDualFtsRow(
  db: Database,
  spec: DualFtsSpec,
  rowid: number
) {
  db.query(`delete from ${spec.primary} where rowid = ?`).run(rowid);
  db.query(`delete from ${spec.trigram} where rowid = ?`).run(rowid);
}

/** Moves `fromRowid` to `toRowid` in both FTS5 tables. */
export function shiftDualFtsRowid(
  db: Database,
  spec: DualFtsSpec,
  fromRowid: number,
  toRowid: number
) {
  db.query(`update ${spec.primary} set rowid = ? where rowid = ?`).run(
    toRowid,
    fromRowid
  );
  db.query(`update ${spec.trigram} set rowid = ? where rowid = ?`).run(
    toRowid,
    fromRowid
  );
}

/**
 * Scrubs FTS5 tombstone segments in both tables. Runs full `optimize` by default, or a bounded incremental negative
 * `merge` when `docCount` exceeds `fullOptimizeLimit`.
 */
export function optimizeDualFts(
  db: Database,
  spec: DualFtsSpec,
  options?: {
    docCount?: number;
    fullOptimizeLimit?: number;
    mergePages?: number;
  }
) {
  const bounded =
    options?.docCount !== undefined &&
    options.fullOptimizeLimit !== undefined &&
    options.mergePages !== undefined &&
    options.docCount > options.fullOptimizeLimit;
  for (const table of [spec.primary, spec.trigram]) {
    if (bounded) {
      // Negative N forces SQLite FTS5 to start a bounded merge even with < 4 segments so tombstones scrub on disk.
      db.run(
        `insert into ${table}(${table}, rank) values ('merge', -${options.mergePages})`
      );
    } else {
      db.run(`insert into ${table}(${table}) values ('optimize')`);
    }
  }
}

const ftsQuote = (token: string) => `"${token.replaceAll('"', '""')}"`;

/**
 * Formats query tokens as safe FTS5 match terms (quotes doubled, never FTS5 syntax like `NEAR`, `-`, `*`, `:`),
 * joined by spaces (all must match). `prefix` adds `*` to `"none"`, `"last"` token, or `"all"` tokens.
 */
export function ftsMatchQueryOf(
  tokens: readonly string[],
  prefix: "none" | "last" | "all" = "none"
): string {
  return tokens
    .map((t, i) => {
      const wildcard =
        prefix === "all" || (prefix === "last" && i === tokens.length - 1);
      return `${ftsQuote(t)}${wildcard ? "*" : ""}`;
    })
    .join(" ");
}

/** Distinct 1-char and 2-char CJK/Thai codepoint grams for fast indexed short-query lookup without full table scans. */
export function cjkGramsOf(text: string): string[] {
  const grams = new Set<string>();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(CJK_OR_THAI_RUNS)) {
    const chars = Array.from(match[0]);
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i];
      if (ch !== undefined) {
        grams.add(ch);
      }
      const next = chars[i + 1];
      if (ch !== undefined && next !== undefined) {
        grams.add(`${ch}${next}`);
      }
    }
  }
  return [...grams];
}
