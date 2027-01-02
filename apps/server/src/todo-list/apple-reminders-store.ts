import type { Database } from "bun:sqlite";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { fullDiskErrorOf, hasFullDiskAccessFor } from "../core/file-access";
import { HOME } from "../core/platform";
import type { StoreShape } from "../core/sqlite";
import { openNativeStore, openReadOnly } from "../core/sqlite";
import type { TodoItem } from "./contract";

// Direct read-only access to Apple Reminders' Core Data SQLite store (macOS).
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

const PRI_NAME: Record<number, string> = {
  0: "none",
  1: "high",
  5: "medium",
  9: "low",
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

function tableExists(db: Database, name: string): boolean {
  return (
    db
      .query<{ n: number }, [string]>(
        "SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name = ?"
      )
      .get(name) !== null
  );
}

function tableColumns(db: Database, table: string): Set<string> {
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

function entityId(db: Database, name: string): number | undefined {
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

interface ParsedMembership {
  groupID?: string;
  isObsolete: boolean;
  memberID: string;
  modifiedOn?: number;
}

const MembershipSchema = z.object({
  groupID: z.string().optional(),
  isObsolete: z.boolean().optional(),
  memberID: z.string().min(1),
  modifiedOn: z.number().optional(),
});

function parseMembership(entry: unknown): ParsedMembership | undefined {
  const parsed = MembershipSchema.safeParse(entry);
  if (!parsed.success) {
    return undefined;
  }
  return {
    groupID: parsed.data.groupID,
    isObsolete: parsed.data.isObsolete === true,
    memberID: parsed.data.memberID,
    modifiedOn: parsed.data.modifiedOn,
  };
}

/** Resolves each reminder UUID in `REMMemberships` JSON to its active section UUID. */
export function effectiveSectionMemberships(
  raw: unknown
): Record<string, string> {
  if (typeof raw !== "object" || raw === null) {
    return {};
  }
  const list = (raw as { memberships?: unknown }).memberships;
  if (!Array.isArray(list)) {
    return {};
  }
  const byMember = new Map<string, ParsedMembership[]>();
  for (const rawEntry of list) {
    const parsed = parseMembership(rawEntry);
    if (!parsed) {
      continue;
    }
    const key = parsed.memberID.toLowerCase();
    const bucket = byMember.get(key) ?? [];
    bucket.push(parsed);
    byMember.set(key, bucket);
  }
  const groupOf = (e: ParsedMembership) =>
    e.groupID !== undefined && e.groupID.length > 0 && !e.isObsolete
      ? e.groupID
      : undefined;
  const resolved: Record<string, string> = {};
  for (const entries of byMember.values()) {
    const memberId = entries[0]?.memberID ?? "";
    const groups = new Set(
      entries.map((e) => (groupOf(e) ?? "").toLowerCase())
    );
    let picked: ParsedMembership | undefined = entries.at(-1);
    if (groups.size > 1) {
      const dates = entries.map((e) => e.modifiedOn);
      if (dates.every((d): d is number => typeof d === "number")) {
        const maxDate = Math.max(...dates);
        const newest = entries.filter((e) => e.modifiedOn === maxDate);
        picked = newest.at(-1);
      }
    }
    const group = picked ? groupOf(picked) : undefined;
    if (group !== undefined && memberId.length > 0) {
      resolved[memberId.toLowerCase()] = group.toLowerCase();
    }
  }
  return resolved;
}

export interface StoredList {
  id: string;
  title: string;
  uuid: string;
}

export function readLists(db: Database): StoredList[] {
  const listEnt = entityId(db, "REMCDList");
  if (listEnt === undefined) {
    throw new Error("Missing Reminders list metadata");
  }
  const cols = tableColumns(db, "ZREMCDBASELIST");
  const groupFilter = cols.has("ZISGROUP")
    ? "AND COALESCE(ZISGROUP, 0) = 0 "
    : "";
  const rows = db
    .query<
      { Z_PK: number; ZCKIDENTIFIER: string | null; ZNAME: string },
      [number]
    >(
      `SELECT Z_PK, ZNAME, ZCKIDENTIFIER FROM ZREMCDBASELIST ` +
        `WHERE ZMARKEDFORDELETION = 0 AND Z_ENT = ? AND ZNAME IS NOT NULL AND ZNAME != '' ` +
        `${groupFilter}ORDER BY ZNAME`
    )
    .all(listEnt);
  return rows.map((r) => ({
    id: String(r.Z_PK),
    title: r.ZNAME,
    uuid: r.ZCKIDENTIFIER ?? "",
  }));
}

export function readSections(db: Database): Record<string, string[]> {
  const rows = db
    .query<{ list_name: string; ZDISPLAYNAME: string }, []>(
      "SELECT s.ZDISPLAYNAME, l.ZNAME AS list_name FROM ZREMCDBASESECTION s " +
        "JOIN ZREMCDBASELIST l ON s.ZLIST = l.Z_PK " +
        "WHERE s.ZMARKEDFORDELETION = 0 AND l.ZMARKEDFORDELETION = 0 " +
        "ORDER BY l.ZNAME, s.Z_PK"
    )
    .all();
  const out: Record<string, string[]> = {};
  for (const r of rows) {
    const bucket = out[r.list_name] ?? [];
    bucket.push(r.ZDISPLAYNAME);
    out[r.list_name] = bucket;
  }
  return out;
}

export function findSectionUuid(
  db: Database,
  listTitle: string,
  sectionName: string
): string | undefined {
  const row = db
    .query<{ ZCKIDENTIFIER: string | null }, [string, string]>(
      "SELECT s.ZCKIDENTIFIER FROM ZREMCDBASESECTION s " +
        "JOIN ZREMCDBASELIST l ON s.ZLIST = l.Z_PK " +
        "WHERE s.ZMARKEDFORDELETION = 0 AND l.ZMARKEDFORDELETION = 0 " +
        "AND l.ZNAME = ? AND lower(s.ZDISPLAYNAME) = lower(?) LIMIT 1"
    )
    .get(listTitle, sectionName);
  return row?.ZCKIDENTIFIER ?? undefined;
}

/** Returns `{ shared, sharees }` for a list by exact title, or `undefined` when unknown or ambiguous (fails closed). */
export function readListSharing(
  db: Database,
  listTitle: string
): { shared: boolean; sharees: unknown[] } | undefined {
  const listEnt = entityId(db, "REMCDList");
  if (listEnt === undefined) {
    return undefined;
  }
  const cols = tableColumns(db, "ZREMCDBASELIST");
  const groupFilter = cols.has("ZISGROUP")
    ? "AND COALESCE(ZISGROUP, 0) = 0 "
    : "";
  const sharingCol = cols.has("ZSHARINGSTATUS") ? "ZSHARINGSTATUS" : "0";
  const lists = db
    .query<{ Z_PK: number; ZSHARINGSTATUS: number | null }, [number, string]>(
      `SELECT Z_PK, ${sharingCol} AS ZSHARINGSTATUS FROM ZREMCDBASELIST ` +
        `WHERE ZMARKEDFORDELETION = 0 AND Z_ENT = ? ${groupFilter}AND ZNAME = ?`
    )
    .all(listEnt, listTitle);
  if (lists.length !== 1) {
    return undefined;
  }
  const list = lists[0];
  if (!list) {
    return undefined;
  }
  const shareeEnt = entityId(db, "REMCDSharee");
  if (shareeEnt === undefined) {
    return undefined;
  }
  const sharees = db
    .query<{ Z_PK: number }, [number, number]>(
      "SELECT Z_PK FROM ZREMCDOBJECT WHERE +Z_ENT = ? AND +ZMARKEDFORDELETION = 0 AND ZLIST = ?"
    )
    .all(shareeEnt, list.Z_PK);
  const statusShared =
    list.ZSHARINGSTATUS !== null && list.ZSHARINGSTATUS !== 0;
  return { shared: sharees.length > 0 || statusShared, sharees };
}

function readSectionMemberships(
  db: Database,
  listPk: number
): Map<string, string> {
  const cols = tableColumns(db, "ZREMCDBASELIST");
  if (!cols.has("ZMEMBERSHIPSOFREMINDERSINSECTIONSASDATA")) {
    return new Map();
  }
  const row = db
    .query<{ data: Buffer | string | null }, [number]>(
      "SELECT ZMEMBERSHIPSOFREMINDERSINSECTIONSASDATA AS data FROM ZREMCDBASELIST WHERE Z_PK = ?"
    )
    .get(listPk);
  const rawData = row?.data;
  if (rawData === undefined || rawData === null) {
    return new Map();
  }
  let parsed: unknown;
  try {
    const text =
      typeof rawData === "string"
        ? rawData
        : Buffer.from(rawData).toString("utf-8");
    parsed = JSON.parse(text);
  } catch {
    return new Map();
  }
  const sections = db
    .query<{ ZCKIDENTIFIER: string; ZDISPLAYNAME: string }, [number]>(
      "SELECT ZCKIDENTIFIER, ZDISPLAYNAME FROM ZREMCDBASESECTION " +
        "WHERE ZLIST = ? AND ZMARKEDFORDELETION = 0"
    )
    .all(listPk);
  const byGroup = new Map(
    sections.map((s) => [s.ZCKIDENTIFIER.toLowerCase(), s.ZDISPLAYNAME])
  );
  const out = new Map<string, string>();
  for (const [member, group] of Object.entries(
    effectiveSectionMemberships(parsed)
  )) {
    const name = byGroup.get(group);
    if (name !== undefined && name.length > 0) {
      out.set(member, name);
    }
  }
  return out;
}

interface ReminderRow {
  has_recurrence: number | null;
  list_name: string | null;
  Z_PK: number;
  ZALLDAY: number | null;
  ZCKIDENTIFIER: string | null;
  ZCOMPLETED: number | null;
  ZCREATIONDATE: number | null;
  ZDISPLAYDATEDATE: number | null;
  ZDUEDATE: number | null;
  ZFLAGGED: number | null;
  ZISURGENTSTATEENABLEDFORCURRENTUSER: number | null;
  ZLIST: number | null;
  ZNOTES: string | null;
  ZPRIORITY: number | null;
  ZTITLE: string | null;
}

function reminderSelectColumns(db: Database): string {
  const cols = tableColumns(db, "ZREMCDREMINDER");
  const objCols = tableColumns(db, "ZREMCDOBJECT");
  const recEnt = entityId(db, "REMCDRecurrenceRule");
  const urgent = cols.has("ZISURGENTSTATEENABLEDFORCURRENTUSER")
    ? "r.ZISURGENTSTATEENABLEDFORCURRENTUSER"
    : "0";
  const displayDue = cols.has("ZDISPLAYDATEDATE")
    ? "r.ZDISPLAYDATEDATE"
    : "NULL";
  const recurrence =
    recEnt !== undefined && objCols.has("ZREMINDER4")
      ? `EXISTS(SELECT 1 FROM ZREMCDOBJECT rr WHERE rr.ZREMINDER4 = r.Z_PK AND +rr.ZMARKEDFORDELETION = 0 AND +rr.Z_ENT = ${recEnt})`
      : "0";
  return (
    `r.Z_PK, r.ZTITLE, r.ZNOTES, r.ZCOMPLETED, r.ZFLAGGED, r.ZPRIORITY, ` +
    `${urgent} AS ZISURGENTSTATEENABLEDFORCURRENTUSER, ` +
    `${recurrence} AS has_recurrence, ` +
    `r.ZDUEDATE, ${displayDue} AS ZDISPLAYDATEDATE, ` +
    `r.ZALLDAY, r.ZCREATIONDATE, r.ZLIST, r.ZCKIDENTIFIER, l.ZNAME AS list_name`
  );
}

const LIVE_REMINDER_SQL =
  "+r.ZMARKEDFORDELETION = 0 AND r.ZACCOUNT IS NOT NULL AND l.Z_PK IS NOT NULL AND +l.ZMARKEDFORDELETION = 0";

function rowToTodoItem(
  r: ReminderRow,
  section?: string,
  deleted = false
): TodoItem {
  const allDay = Boolean(r.ZALLDAY);
  const dueSec = allDay ? (r.ZDISPLAYDATEDATE ?? r.ZDUEDATE) : r.ZDUEDATE;
  const dueDate = formatAppleTimestamp(dueSec);
  const createdDate = formatAppleTimestamp(r.ZCREATIONDATE);
  const priority = PRI_NAME[r.ZPRIORITY ?? 0] ?? "none";
  const item: TodoItem = {
    allDay,
    completed: Boolean(r.ZCOMPLETED),
    id: String(r.Z_PK),
    list: r.list_name ?? null,
    priority,
    title: r.ZTITLE ?? "",
  };
  if (createdDate !== undefined) {
    item.createdDate = createdDate;
  }
  if (r.ZCKIDENTIFIER !== null && r.ZCKIDENTIFIER.length > 0) {
    item.deepLink = `x-apple-reminderkit://REMCDReminder/${r.ZCKIDENTIFIER}`;
  }
  if (deleted) {
    item.deleted = true;
  }
  if (dueDate !== undefined) {
    item.dueDate = dueDate;
  }
  if (r.ZFLAGGED !== null && r.ZFLAGGED !== 0) {
    item.flagged = true;
  }
  if (r.ZNOTES !== null && r.ZNOTES.length > 0) {
    item.notes = r.ZNOTES;
  }
  if (r.has_recurrence !== null && r.has_recurrence !== 0) {
    item.recurrence = true;
  }
  if (section !== undefined && section.length > 0) {
    item.section = section;
  }
  if (
    r.ZISURGENTSTATEENABLEDFORCURRENTUSER !== null &&
    r.ZISURGENTSTATEENABLEDFORCURRENTUSER !== 0
  ) {
    item.urgent = true;
  }
  return item;
}

export function readItems(
  db: Database,
  listId: string,
  completed: boolean
): TodoItem[] {
  const listPk = Number(listId);
  if (!Number.isInteger(listPk)) {
    throw new TypeError(`Invalid Reminders list id: ${listId}`);
  }
  const where = [
    LIVE_REMINDER_SQL,
    "r.ZLIST = ?",
    "(r.ZPARENTREMINDER IS NULL OR r.ZPARENTREMINDER = 0)",
    ...(completed ? [] : ["r.ZCOMPLETED = 0"]),
  ].join(" AND ");
  const rows = db
    .query<ReminderRow, [number]>(
      `SELECT ${reminderSelectColumns(db)} FROM ZREMCDREMINDER r ` +
        `LEFT JOIN ZREMCDBASELIST l ON r.ZLIST = l.Z_PK ` +
        `WHERE ${where} ORDER BY r.Z_PK`
    )
    .all(listPk);
  const memberships = readSectionMemberships(db, listPk);
  return rows.map((r) =>
    rowToTodoItem(
      r,
      r.ZCKIDENTIFIER !== null && r.ZCKIDENTIFIER.length > 0
        ? memberships.get(r.ZCKIDENTIFIER.toLowerCase())
        : undefined
    )
  );
}

function findReminderRow(
  db: Database,
  id: string,
  includeDeleted = false
): ReminderRow | undefined {
  const isNumeric = /^\d+$/.test(id);
  const statusClause = includeDeleted
    ? "r.ZACCOUNT IS NOT NULL"
    : LIVE_REMINDER_SQL;
  const matchClause = isNumeric
    ? "r.Z_PK = ?"
    : "lower(r.ZCKIDENTIFIER) = lower(?)";
  const row = db
    .query<ReminderRow, [number | string]>(
      `SELECT ${reminderSelectColumns(db)} FROM ZREMCDREMINDER r ` +
        `LEFT JOIN ZREMCDBASELIST l ON r.ZLIST = l.Z_PK ` +
        `WHERE ${statusClause} AND ${matchClause} LIMIT 1`
    )
    .get(isNumeric ? Number(id) : id);
  return row ?? undefined;
}

export function readReminderInfo(
  db: Database,
  id: string
): Record<string, unknown> {
  const row = findReminderRow(db, id, false);
  if (!row) {
    throw new Error(`Reminders: #${id} not found`);
  }
  const alarmEnt = entityId(db, "REMCDAlarm");
  const alarms =
    alarmEnt === undefined
      ? 0
      : (db
          .query<{ c: number }, [number, number]>(
            "SELECT COUNT(*) AS c FROM ZREMCDOBJECT a " +
              "LEFT JOIN ZREMCDOBJECT t ON a.ZTRIGGER = t.Z_PK " +
              "WHERE a.ZREMINDER = ? AND +a.Z_ENT = ? AND +a.ZMARKEDFORDELETION = 0 " +
              "AND (t.Z_PK IS NULL OR t.ZMARKEDFORDELETION = 0)"
          )
          .get(row.Z_PK, alarmEnt)?.c ?? 0);
  const section =
    row.ZLIST !== null &&
    row.ZCKIDENTIFIER !== null &&
    row.ZCKIDENTIFIER.length > 0
      ? readSectionMemberships(db, row.ZLIST).get(
          row.ZCKIDENTIFIER.toLowerCase()
        )
      : undefined;
  const item = rowToTodoItem(row, section);
  const out: Record<string, unknown> = {
    alarms,
    completed: item.completed,
    id: row.Z_PK,
    list: item.list,
    priority: item.priority,
    title: item.title,
  };
  if (item.dueDate !== undefined) {
    out.dueDate = item.dueDate;
  }
  if (item.notes !== undefined) {
    out.notes = item.notes;
  }
  if (item.section !== undefined) {
    out.section = item.section;
  }
  if (item.urgent !== undefined) {
    out.urgent = item.urgent;
  }
  return out;
}

export function resolveReminderUuid(
  db: Database,
  id: string,
  includeDeleted = false
): { list?: string; uuid: string } {
  const row = findReminderRow(db, id, includeDeleted);
  if (
    row?.ZCKIDENTIFIER !== undefined &&
    row.ZCKIDENTIFIER !== null &&
    row.ZCKIDENTIFIER.length > 0
  ) {
    return {
      list: row.list_name ?? undefined,
      uuid: row.ZCKIDENTIFIER,
    };
  }
  if (/^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$/.test(id)) {
    return { uuid: id };
  }
  throw new Error(`Reminders: #${id} not found`);
}

export function findNumericIdByUuid(
  db: Database,
  uuid: string
): number | undefined {
  const row = db
    .query<{ Z_PK: number }, [string]>(
      "SELECT Z_PK FROM ZREMCDREMINDER WHERE lower(ZCKIDENTIFIER) = lower(?) AND +ZMARKEDFORDELETION = 0 LIMIT 1"
    )
    .get(uuid);
  return row?.Z_PK;
}

export function findListUuid(
  db: Database,
  listTitle?: string
): string | undefined {
  const lists = readLists(db);
  if (listTitle !== undefined && listTitle.length > 0) {
    return lists.find((l) => l.title === listTitle)?.uuid;
  }
  return lists[0]?.uuid;
}

export function readDeletedByUuids(db: Database, uuids: string[]): TodoItem[] {
  if (uuids.length === 0) {
    return [];
  }
  const byUuid = new Map<string, ReminderRow>();
  for (let i = 0; i < uuids.length; i += 400) {
    const batch = uuids.slice(i, i + 400).map((u) => u.toLowerCase());
    const placeholders = batch.map(() => "?").join(",");
    const rows = db
      .query<ReminderRow, string[]>(
        `SELECT ${reminderSelectColumns(db)} FROM ZREMCDREMINDER r ` +
          `LEFT JOIN ZREMCDBASELIST l ON r.ZLIST = l.Z_PK ` +
          `WHERE lower(r.ZCKIDENTIFIER) IN (${placeholders}) ` +
          `AND r.ZMARKEDFORDELETION = 1 AND r.ZACCOUNT IS NOT NULL`
      )
      .all(...batch);
    for (const r of rows) {
      if (r.ZCKIDENTIFIER !== null && r.ZCKIDENTIFIER.length > 0) {
        byUuid.set(r.ZCKIDENTIFIER.toLowerCase(), r);
      }
    }
  }
  const out: TodoItem[] = [];
  for (const uuid of uuids) {
    const row = byUuid.get(uuid.toLowerCase());
    if (row) {
      out.push(rowToTodoItem(row, undefined, true));
    }
  }
  return out;
}
