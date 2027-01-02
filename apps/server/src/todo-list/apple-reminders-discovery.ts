import type { Database } from "bun:sqlite";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { fullDiskErrorOf, hasFullDiskAccessFor } from "../core/file-access";
import { HOME } from "../core/platform";
import type { StoreShape } from "../core/sqlite";
import { openNativeStore, openReadOnly } from "../core/sqlite";

// Direct read-only discovery and opening for Apple Reminders' Core Data SQLite store (macOS).
// Life's Full Disk Access reaches it; remindd holds `-wal` open, so callers open read-only and close promptly.

const APPLE_EPOCH = 978_307_200;
const STORE_FILE = /^Data-.*\.sqlite(-wal)?$/;
const DB_FILE = /^Data-.*\.sqlite$/;

export const REMINDERS_STORE = {
  dir: join(
    HOME,
    "Library/Group Containers/group.com.apple.reminders/Container_v1/Stores"
  ),
  named: (f: string) => STORE_FILE.test(f),
};

const REMINDERS_SHAPE: StoreShape = {
  Z_PRIMARYKEY: ["Z_ENT", "Z_NAME"],
  ZREMCDBASELIST: ["Z_PK", "ZNAME", "ZCKIDENTIFIER", "ZMARKEDFORDELETION"],
  ZREMCDBASESECTION: [
    "Z_PK",
    "ZDISPLAYNAME",
    "ZLIST",
    "ZCKIDENTIFIER",
    "ZMARKEDFORDELETION",
  ],
  ZREMCDOBJECT: ["Z_PK", "Z_ENT", "ZMARKEDFORDELETION"],
  ZREMCDREMINDER: [
    "Z_PK",
    "ZTITLE",
    "ZCOMPLETED",
    "ZLIST",
    "ZCKIDENTIFIER",
    "ZMARKEDFORDELETION",
  ],
};

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Formats an Apple Core Data timestamp (seconds since 2001-01-01) as local wall time `YYYY-MM-DDTHH:mm:ss`. */
export function formatAppleTimestamp(
  sec: number | null | undefined
): string | undefined {
  if (typeof sec !== "number" || !Number.isFinite(sec)) {
    return undefined;
  }
  const d = new Date((sec + APPLE_EPOCH) * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function tableExists(db: Database, name: string): boolean {
  return (
    db
      .query<{ n: number }, [string]>(
        "SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get(name) !== null
  );
}

export function tableColumns(db: Database, table: string): Set<string> {
  return new Set(
    db
      .query<{ name: string }, []>(`PRAGMA table_info("${table}")`)
      .all()
      .map((c) => c.name.toUpperCase())
  );
}

function scalar(db: Database, sql: string): number {
  try {
    const row = db.query<{ v: number | null }, []>(sql).get();
    return typeof row?.v === "number" ? row.v : 0;
  } catch {
    return 0;
  }
}

export function entityId(db: Database, name: string): number | undefined {
  const row = db
    .query<{ Z_ENT: number }, [string]>(
      "SELECT Z_ENT FROM Z_PRIMARYKEY WHERE Z_NAME = ?"
    )
    .get(name);
  return row?.Z_ENT;
}

function sidecarSize(dbPath: string): number {
  let total = 0;
  for (const suffix of ["-wal", "-shm"]) {
    try {
      total += statSync(`${dbPath}${suffix}`).size;
    } catch {
      // Sidecar absent.
    }
  }
  return total;
}

function scoreCandidate(dbPath: string): number[] {
  let dbSize = 0;
  try {
    dbSize = statSync(dbPath).size;
  } catch {
    return [0, 0, 0, 0, 0, 0, 0, 0];
  }
  const sidecar = sidecarSize(dbPath);
  let db: Database;
  try {
    db = openReadOnly(dbPath);
  } catch {
    return [0, 0, 0, 0, 0, 0, sidecar, dbSize];
  }
  try {
    const hasRem = tableExists(db, "ZREMCDREMINDER");
    const hasList = tableExists(db, "ZREMCDBASELIST");
    const hasObj = tableExists(db, "ZREMCDOBJECT");
    const remCount = hasRem
      ? scalar(
          db,
          "SELECT COUNT(*) AS v FROM ZREMCDREMINDER WHERE COALESCE(ZMARKEDFORDELETION, 0) = 0"
        )
      : 0;
    const activeCount = hasRem
      ? scalar(
          db,
          "SELECT COUNT(*) AS v FROM ZREMCDREMINDER WHERE COALESCE(ZMARKEDFORDELETION, 0) = 0 AND COALESCE(ZCOMPLETED, 0) = 0"
        )
      : 0;
    const listCount = hasList
      ? scalar(
          db,
          "SELECT COUNT(*) AS v FROM ZREMCDBASELIST WHERE COALESCE(ZMARKEDFORDELETION, 0) = 0 AND ZNAME IS NOT NULL AND ZNAME != ''"
        )
      : 0;
    const objCount = hasObj
      ? scalar(
          db,
          "SELECT COUNT(*) AS v FROM ZREMCDOBJECT WHERE COALESCE(ZMARKEDFORDELETION, 0) = 0"
        )
      : 0;
    const latestMod = hasObj
      ? scalar(
          db,
          "SELECT MAX(COALESCE(ZMODIFIEDDATE, ZLASTMODIFIEDDATE, ZCREATIONDATE, 0)) AS v FROM ZREMCDOBJECT"
        )
      : 0;
    return [
      hasRem ? 1 : 0,
      remCount,
      activeCount,
      listCount,
      objCount,
      latestMod,
      sidecar,
      dbSize,
    ];
  } finally {
    db.close();
  }
}

function compareScores(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) {
      return diff;
    }
  }
  return 0;
}

/** Finds the active Apple Reminders SQLite store in `dir` (picking the richest populated store across accounts). */
export function findRemindersDb(dir = REMINDERS_STORE.dir): string {
  if (!hasFullDiskAccessFor(dir)) {
    throw fullDiskErrorOf("Apple Reminders");
  }
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (error) {
    throw new Error(
      `Reminders store unavailable (${dir}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
  const [first, ...rest] = entries
    .filter((f) => DB_FILE.test(f))
    .map((f) => join(dir, f));
  if (first === undefined) {
    throw new Error(`No Apple Reminders database found in ${dir}`);
  }
  if (rest.length === 0) {
    return first;
  }
  let best = first;
  let bestScore = scoreCandidate(best);
  for (const candidate of rest) {
    const score = scoreCandidate(candidate);
    if (compareScores(score, bestScore) > 0) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

export function withRemindersDb<T>(
  fn: (db: Database) => T,
  dir = REMINDERS_STORE.dir
): T {
  const db = openNativeStore(
    findRemindersDb(dir),
    "reminders",
    REMINDERS_SHAPE
  );
  try {
    return fn(db);
  } finally {
    db.close();
  }
}
