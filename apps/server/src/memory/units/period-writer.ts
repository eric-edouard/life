import type { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import { readStoreStamp } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import { archiveDb } from "../../sources/archive/archived";
import { deletionsNow } from "../corrections/corrections";
import {
  advanceCursor,
  advanceFolder,
  openProjection,
  peekFile,
  peekFolder,
} from "../store/projection";
import type {
  ChangedPeriods,
  ChatRow,
  PeriodDeps,
  PeriodRead,
  PeriodSource,
  PreparedPeriods,
} from "./changed-periods";
import {
  isPeopleEvent,
  livePeriodDeps,
  monthOf,
  PERIOD_CURSORS,
  periodReadsOf,
  readPeriodCursor,
  wholeReadsOf,
} from "./changed-periods";

const VERSION = 2;
const SCHEMA = `
create table if not exists period_cursors (consumer text not null, source text not null, cursor_json text not null, primary key (consumer, source));
create table if not exists chat_months (source text not null, chat text not null, month text not null, digest text not null, seq integer not null, primary key (source, chat, month));
create index if not exists chat_months_seq on chat_months(seq);
create table if not exists chats (source text not null, chat text not null, first_at text not null, chat_name text, all_calls integer not null, senders text not null, he_wrote integer not null, primary key (source, chat));
create table if not exists exchange_months (ref text not null, month text not null, digest text not null, primary key (ref, month));
create table if not exists history_months (ref text not null, month text not null, digest text not null, inputs text not null, calls integer not null, primary key (ref, month));
create table if not exists closeness_days (source text not null, chat text not null, day text not null, sent integer not null, got integer not null, voice integer not null, primary key (source, chat, day));
create table if not exists style_targets (ref text primary key, sample_json text not null);
create table if not exists persona_inputs (ref text primary key, inputs text not null, heard text not null);`;

/** The directory's own cursors, beside the consumers' (a consumer is never named this). */
const DIRECTORY = "";
/** His deletions as every source read applies them (`deletionsNow`), as a digest: a new one moves what the sources read. */
const deletionsStampOf = () =>
  Bun.hash(JSON.stringify(deletionsNow(), setsAsLists)).toString(16);
const setsAsLists = (_key: string, v: unknown): unknown => {
  if (v instanceof Set) {
    return Array.from<unknown>(v).toSorted((a, b) => {
      const sa = String(a);
      const sb = String(b);
      return sa < sb ? -1 : sa > sb ? 1 : 0;
    });
  }
  return v instanceof Map ? [...v] : v;
};

const openPeriodCursors = (path = PERIOD_CURSORS) =>
  openProjection(path, { schema: SCHEMA, version: VERSION }).db;

const eventToken = (e: SourceEvent) =>
  JSON.stringify([
    e.id,
    e.at,
    e.fromMe,
    e.sender,
    e.deleted ?? false,
    e.phoneCall?.seconds ?? -1,
    e.chatName ?? "",
    e.text,
  ]);

/** Per `source|chat|month`, a digest of every event in it: what moved is a cell whose digest changed. */
function cellDigestsOf(events: SourceEvent[]) {
  const cells = Map.groupBy(
    events,
    (e) => `${e.source}\0${e.chat}\0${monthOf(e.at)}`
  );
  return new Map(
    [...cells].map(([k, list]) => [
      k,
      Bun.hash(list.map(eventToken).sort().join("\n")).toString(16),
    ])
  );
}

/** A chat's identity over `list` and what was known before it (`was`): the earlier first event wins, senders and calls fold. */
function chatIdentityOf(
  list: SourceEvent[],
  was: ChatRow | null
): ChatRow | null {
  const [first] = list.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!first) {
    return was;
  }
  const senders = new Set<string>(
    was ? z.array(z.string()).parse(JSON.parse(was.senders)) : []
  );
  for (const e of list.filter((x) => !x.fromMe)) {
    senders.add(e.sender);
  }
  const isEarlier = !was || Date.parse(first.at) < Date.parse(was.first_at);
  const allCalls =
    (!was || was.all_calls === 1) && list.every((e) => e.phoneCall);
  return {
    all_calls: Number(allCalls),
    chat: first.chat,
    chat_name: isEarlier ? (first.chatName ?? null) : was.chat_name,
    first_at: isEarlier ? first.at : was.first_at,
    he_wrote: Number(was?.he_wrote === 1 || list.some((e) => e.fromMe)),
    senders: JSON.stringify([...senders].sort()),
    source: first.source,
  };
}

/** What a source's moved months hold now, folded from one read at a time so no whole history is ever held. */
interface MovedFold {
  /** `cellDigestsOf` every month read. */
  cells: Map<string, string>;
  /** Each chat's 1:1 identity as `chatPerson` reads its whole history: its first event's name, whether all are calls, its other senders. */
  chats: Map<string, ChatRow>;
}

/** Reads `reads` of source `s` and folds them; `isWhole`, its chats are told from these alone, never from what was stored. */
function foldMoved(
  db: Database,
  s: PeriodSource,
  deps: PeriodDeps,
  o: { isWhole: boolean; reads: PeriodRead[] }
): MovedFold {
  const stored = db.query<ChatRow, [string, string]>(
    "select * from chats where source = ? and chat = ?"
  );
  const fold: MovedFold = { cells: new Map(), chats: new Map() };
  for (const { before, holds, since } of o.reads) {
    const read = deps.read(s.name, since, before).filter(isPeopleEvent);
    // A message with a time no one can read has no period: its source counts as unread.
    if (read.some((e) => Number.isNaN(Date.parse(e.at)))) {
      throw new Error(`${s.name}: a message with no readable time`);
    }
    const events = read.filter((e) => holds(monthOf(e.at)));
    for (const [key, digest] of cellDigestsOf(events)) {
      fold.cells.set(key, digest);
    }
    for (const [key, list] of chatGroups(events)) {
      const [one] = list;
      const was =
        fold.chats.get(key) ??
        (one && !o.isWhole ? stored.get(one.source, one.chat) : null);
      const row = chatIdentityOf(list, was);
      if (row) {
        fold.chats.set(key, row);
      }
    }
  }
  return fold;
}

function writeChats(db: Database, rows: Iterable<ChatRow>) {
  const put = db.query(
    "insert or replace into chats values (?, ?, ?, ?, ?, ?, ?)"
  );
  for (const r of rows) {
    put.run(
      r.source,
      r.chat,
      r.first_at,
      r.chat_name,
      r.all_calls,
      r.senders,
      r.he_wrote
    );
  }
}

/**
 * Each 1:1 chat's person now, by `chatGroups`' key: `chatPerson`'s rule (`oneToOnePersonOf`) over each chat's stored
 * identity (its whole history's first name and other senders), never over a month's slice; him and no one left out.
 */

const writeCursor = (
  db: Database,
  consumer: string,
  source: string,
  value: unknown
) =>
  db.run("insert or replace into period_cursors values (?, ?, ?)", [
    consumer,
    source,
    JSON.stringify(value),
  ]);

const SourceCursorSchema = z.object({
  /** `messaging.changed`'s cursor, or `incoming`'s next row. */
  at: z.union([z.number(), z.record(z.string(), z.number())]).optional(),
  /** A source with neither: its store's stamp, read again whole when it moves; a chat source: its stores' stamp. */
  stamp: z.string().optional(),
});
type SourceCursor = z.infer<typeof SourceCursorSchema>;

const stampOf = (s: PeriodSource) =>
  `${readChangeStamp([archiveDb(s.name)])}|${JSON.stringify(s.holding?.() ?? null)}`;

/**
 * Where a source moved since `was`: the months of the messages it changed (`messaging.changed` by `messageAt`, or the
 * rows `incoming` gives), or `whole` (no cursor yet, a store with no row cursor whose stamp moved, or a message with
 * no instant to place it).
 */
function sourceMoves(s: PeriodSource, was: SourceCursor | undefined) {
  const months = new Set<string>();
  const place = (id: string) => {
    const at = s.messageAt?.(id);
    if (!at) {
      return false;
    }
    months.add(monthOf(at.first)).add(monthOf(at.last));
    return true;
  };
  if (s.messaging) {
    // While none of its stores moved, `changed` finds nothing (a stamp of this process only: another reads it again).
    const stamp = s.messaging.changeStores?.map(readStoreStamp).join("|");
    if (!was || typeof was.at !== "object") {
      return { months, next: { at: s.messaging.end(), stamp }, whole: true };
    }
    if (typeof stamp === "string" && stamp !== "" && stamp === was.stamp) {
      return { months, next: was, whole: false };
    }
    const delta = s.messaging.changed(was.at);
    const whole = !delta.messages.every((m) => place(m.id));
    return { months, next: { at: delta.to, stamp }, whole };
  }
  if (s.incoming) {
    if (!was || typeof was.at !== "number") {
      // No row is read without `from`: only where the store ends now.
      return { months, next: { at: s.incoming().end }, whole: true };
    }
    const got = s.incoming(was.at);
    for (const r of got.rows) {
      months.add(monthOf(r.at));
    }
    return { months, next: { at: got.end }, whole: false };
  }
  const stamp = stampOf(s);
  return { months, next: { stamp }, whole: was?.stamp !== stamp };
}

/**
 * Brings the chat directory up to the sources: each source's moved months read again (a whole source when it has no
 * cursor, a stamp-only store moved, or one of his deletions landed), each cell's digest compared, a changed or emptied
 * cell bumped to a new `seq`. Returns the sources that could not be read (their cursors stay; nothing of theirs moves).
 */
function refreshDirectory(db: Database, deps: PeriodDeps) {
  const failed: string[] = [];
  const deletions = deletionsStampOf();
  const isDeleted =
    readPeriodCursor(db, DIRECTORY, "deletions", z.string()) !== deletions;
  const seq =
    (db
      .query<{ s: number | null }, []>("select max(seq) as s from chat_months")
      .get()?.s ?? 0) + 1;
  const work: (() => void)[] = [];
  for (const s of deps.sources()) {
    const was = readPeriodCursor(db, DIRECTORY, s.name, SourceCursorSchema);
    try {
      const moved = sourceMoves(s, was);
      const isWhole = moved.whole || isDeleted;
      if (!isWhole && moved.months.size === 0) {
        work.push(() => {
          writeCursor(db, DIRECTORY, s.name, moved.next);
        });
      } else {
        const fold = foldMoved(db, s, deps, {
          isWhole,
          reads: isWhole
            ? wholeReadsOf(s, clock())
            : periodReadsOf(moved.months),
        });
        const months = isWhole ? null : moved.months;
        work.push(() => {
          writeCells(db, s.name, fold.cells, months, seq);
          writeChats(db, fold.chats.values());
          writeCursor(db, DIRECTORY, s.name, moved.next);
        });
      }
    } catch {
      failed.push(s.name);
    }
  }
  db.transaction(() => {
    for (const w of work) {
      w();
    }
    writeCursor(db, DIRECTORY, "deletions", deletions);
  }).immediate();
  return failed;
}

/** One source's cells over `months` (null: all of it) set to what `now` holds (`cellDigestsOf`): a new or changed digest takes `seq`, a cell gone is emptied with it. */
function writeCells(
  db: Database,
  source: string,
  now: ReadonlyMap<string, string>,
  months: Set<string> | null,
  seq: number
) {
  const held = db
    .query<{ chat: string; digest: string; month: string }, [string]>(
      "select chat, month, digest from chat_months where source = ?"
    )
    .all(source)
    .filter((r) => !months || months.has(r.month));
  const was = new Map(
    held.map((r) => [`${source}\0${r.chat}\0${r.month}`, r.digest])
  );
  const put = db.query(
    "insert or replace into chat_months values (?, ?, ?, ?, ?)"
  );
  for (const [key, digest] of now) {
    const [, chat = "", month = ""] = key.split("\0");
    if (was.get(key) !== digest) {
      put.run(source, chat, month, digest, seq);
    }
  }
  for (const [key, digest] of was) {
    if (!(!now.has(key) && digest !== "")) {
      continue;
    }
    const [, chat = "", month = ""] = key.split("\0");
    put.run(source, chat, month, "", seq);
  }
}

/** A dry copy's folder goes once its read is done. */
const dropDryCopy = (p: ChangedPeriods) => {
  if (p.isDry) {
    p.db.close();
    rmSync(dirname(p.db.filename), { force: true, recursive: true });
  }
};

/** Forgets `consumer`'s cursors and state: its next read is cold (every period once), as after a rebuild of its output. */
function forgetPeriodConsumer(consumer: string, path = PERIOD_CURSORS) {
  const db = openPeriodCursors(path);
  try {
    db.transaction(() => {
      db.run("delete from period_cursors where consumer = ?", [consumer]);
      db.run("delete from projection_cursors where path >= ? and path < ?", [
        `${consumer}:`,
        `${consumer}:\uFFFF`,
      ]);
    }).immediate();
  } finally {
    db.close();
  }
}

/** Refresh explicitly before reading the chat directory. */
const refreshPeriodDirectory = (
  deps: PeriodDeps = livePeriodDeps()
): {
  db: Database;
  failed: string[];
} => {
  const db = openPeriodCursors(deps.path);
  try {
    return { db, failed: refreshDirectory(db, deps) };
  } catch (error) {
    db.close();
    throw error;
  }
};

const preparePeriodFiles = (
  db: Database,
  consumer: string,
  paths: string[]
): { files: Set<string>; advances: (() => void)[] } => {
  const files = new Set<string>();
  const advances: (() => void)[] = paths.map((file): (() => void) => {
    const as = `${consumer}:${file}`;
    if (file.endsWith(".jsonl")) {
      const got = peekFile(db, file, z.unknown(), as);
      if (got.reset || got.rows.length > 0) {
        files.add(file);
      }
      return () => advanceCursor(db, file, got.cursor, as);
    }
    const got = peekFolder(db, file, z.unknown(), as);
    for (const name of [...got.removed, ...got.changed.map((f) => f.name)]) {
      files.add(name);
    }
    return () => advanceFolder(db, as, got);
  });
  return { files, advances };
};

const commitPeriodRead = (
  db: Database,
  consumer: string,
  cursor: { top: number; state: unknown },
  advances: (() => void)[]
): void => {
  db.transaction(() => {
    writeCursor(db, consumer, "seq", cursor.top);
    if (cursor.state !== undefined) {
      writeCursor(db, consumer, "state", cursor.state);
    }
    for (const advance of advances) {
      advance();
    }
  }).immediate();
};

/** Prepare a consumer's directory and file cursors; only its later commit advances the consumer. */
const prepareChangedPeriods = (
  consumer: string,
  o: { dry?: boolean; files?: string[] } = {},
  deps: PeriodDeps = livePeriodDeps()
): PreparedPeriods => {
  // A dry read (an estimate while the add-on is off) works on a copy: the store stays as it was, byte for byte.
  const path =
    o.dry === true
      ? join(mkdtempSync(join(tmpdir(), "periods-")), "p.sqlite")
      : deps.path;
  if (o.dry === true && existsSync(deps.path)) {
    copyFileSync(deps.path, path);
  }
  const db = openPeriodCursors(path);
  const failed = refreshDirectory(db, deps);
  const { files, advances } = preparePeriodFiles(db, consumer, o.files ?? []);
  return {
    db,
    failed,
    files,
    isDry: o.dry === true,
    commit: (top: number, state?: unknown) => {
      if (o.dry !== true) {
        commitPeriodRead(db, consumer, { top, state }, advances);
      }
    },
  };
};

export {
  dropDryCopy,
  forgetPeriodConsumer,
  openPeriodCursors,
  prepareChangedPeriods,
  refreshPeriodDirectory,
};
