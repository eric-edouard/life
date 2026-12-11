import type { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { DAY } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import type { SourceName } from "../../core/source-name";
import { readStoreStamp } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import { archiveDb } from "../../sources/archive/archived";
import type { Descriptor } from "../../sources/shared/contract";
import { deletionsNow } from "../corrections/corrections";
import { OWNER } from "../identity/read-truth";
import { OUT } from "../store/memory-paths";
import {
  advanceCursor,
  advanceFolder,
  openProjection,
  peekFile,
  peekFolder,
} from "../store/projection";
import { localDate } from "../time/zone-store";
import { isWithPeople, readySources, tables } from "./sources";
import type { Resolve } from "./units";
import { isLifeOutput, oneToOnePersonOf } from "./units";

// The changed-periods cursor (docs/glossary.md, "changed periods"): which (source, chat, local month) cells of his chats
// and mail moved since a night step last stored its output, so the step reads those months only. One derived store
// (`period-cursors.sqlite`, rebuilt by deleting it): the chat directory (`chat_months`: a digest per cell, bumped to a
// new `seq` when it changes; `chats`: what a chat's 1:1 person is told by, never its words), the directory's own source
// cursors, and one `seq` per consumer (its file cursors in the engine's `projection_cursors`, named `<consumer>:<path>`), written by `commit()` only after its output is stored (a crash
// reads the same periods again). No row of a consumer: `cold`, every cell is changed once.

export const PERIOD_CURSORS = join(OUT, "period-cursors.sqlite");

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
const setsAsLists = (_key: string, v: unknown) => {
  if (v instanceof Set) {
    return [...v].sort();
  }
  return v instanceof Map ? [...v] : v;
};

/** What the directory reads of a source: its change cursors and its reader. */
export type PeriodSource = Pick<
  Descriptor,
  "holding" | "incoming" | "messageAt" | "messaging" | "name" | "store"
>;
export interface PeriodDeps {
  path: string;
  read: (name: SourceName, since: Date, before?: Date) => SourceEvent[];
  sources: () => PeriodSource[];
}
const liveDeps = (): PeriodDeps => ({
  path: PERIOD_CURSORS,
  read: (name, since, before) => {
    const read = tables().WITH_PEOPLE[name];
    return read ? read(since, before) : [];
  },
  sources: () => readySources().filter((s) => isWithPeople(s.kind)),
});

export const openPeriodCursors = (path = PERIOD_CURSORS) =>
  openProjection(path, { schema: SCHEMA, version: VERSION }).db;

/** An instant's local month (`YYYY-MM`), in the zone he was in. */
export const monthOf = (at: string) => localDate(at).slice(0, 7);
export const prevMonthOf = (ym: string) => {
  const [y = 0, m = 0] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};
export const nextMonthOf = (ym: string) => {
  const [y = 0, m = 0] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
};
const monthStart = (ym: string) => new Date(`${ym}-01T00:00:00.000Z`);

/** The events a with-people read keeps (as `readWithPeople`): no bulk mail, none of Life's own output. */
export const isPeopleEvent = (e: SourceEvent) => !(e.bulk || isLifeOutput(e));

/** Each run of consecutive months as one read: `[start, end)` instants, a day of slack either side for the zones. */
export function monthRangesOf(months: Iterable<string>) {
  const sorted = [...new Set(months)].sort();
  const runs: [string, string][] = [];
  for (const m of sorted) {
    const last = runs.at(-1);
    if (last && nextMonthOf(last[1]) === m) {
      last[1] = m;
    } else {
      runs.push([m, m]);
    }
  }
  return runs.map(([a, b]) => ({
    before: new Date(monthStart(nextMonthOf(b)).getTime() + DAY),
    since: new Date(monthStart(a).getTime() - DAY),
  }));
}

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

interface ChatRow {
  all_calls: number;
  chat: string;
  chat_name: string | null;
  first_at: string;
  he_wrote: number;
  senders: string;
  source: string;
}

/** A chat's identity over `list` and what was stored (`was`): the earlier first event wins, senders and calls fold. */
function chatIdentityOf(list: SourceEvent[], was: ChatRow | null) {
  const [first] = list.toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!first) {
    return null;
  }
  const senders = new Set<string>(was ? JSON.parse(was.senders) : []);
  for (const e of list.filter((x) => !x.fromMe)) {
    senders.add(e.sender);
  }
  const isEarlier = !was || Date.parse(first.at) < Date.parse(was.first_at);
  const allCalls =
    (!was || was.all_calls === 1) && list.every((e) => e.phoneCall);
  return [
    first.source,
    first.chat,
    isEarlier || !was ? first.at : was.first_at,
    isEarlier || !was ? (first.chatName ?? null) : was.chat_name,
    Number(allCalls),
    JSON.stringify([...senders].sort()),
    Number(was?.he_wrote === 1 || list.some((e) => e.fromMe)),
  ];
}

/** Each chat's 1:1 identity as `chatPerson` reads its whole history: its first event's name, whether all are calls, its other senders. */
function writeChats(db: Database, events: SourceEvent[], whole: boolean) {
  const get = db.query<ChatRow, [string, string]>(
    "select * from chats where source = ? and chat = ?"
  );
  for (const list of chatGroups(events).values()) {
    const [one] = list;
    const row =
      one && chatIdentityOf(list, whole ? null : get.get(one.source, one.chat));
    if (row) {
      db.run("insert or replace into chats values (?, ?, ?, ?, ?, ?, ?)", row);
    }
  }
}

/**
 * Each 1:1 chat's person now, by `chatGroups`' key: `chatPerson`'s rule (`oneToOnePersonOf`) over each chat's stored
 * identity (its whole history's first name and other senders), never over a month's slice; him and no one left out.
 */
export function readChatPersons(db: Database, resolve: Resolve) {
  const out = new Map<string, string>();
  for (const r of db.query<ChatRow, []>("select * from chats").all()) {
    const source = r.source as SourceName;
    const senders = JSON.parse(r.senders) as string[];
    const who = oneToOnePersonOf(
      {
        chat: r.chat,
        chatName: r.all_calls ? null : r.chat_name,
        others: new Set(senders.map((s) => resolve(s, source) ?? s)),
        source,
      },
      resolve
    );
    if (who && who !== OWNER) {
      out.set(`${r.source}|${r.chat}`, who);
    }
  }
  return out;
}

/**
 * Each (person, month)'s cells as tokens, by `ref|month`, folded from the store alone (no source read): the cells of
 * their 1:1 chats (`readChatPersons`) in that month, and in the next one, which an exchange of the month may run into.
 * A consumer hashes them (with what else its output reads) to find the (person, month)s that moved.
 */
export function readPersonMonthTokens(db: Database, resolve: Resolve) {
  const persons = readChatPersons(db, resolve);
  const tokens = new Map<string, string[]>();
  const add = (key: string, token: string) => {
    const list = tokens.get(key) ?? [];
    list.push(token);
    tokens.set(key, list);
  };
  for (const r of db
    .query<{ chat: string; digest: string; month: string; source: string }, []>(
      "select source, chat, month, digest from chat_months where digest != ''"
    )
    .all()) {
    const chat = `${r.source}|${r.chat}`;
    const ref = persons.get(chat);
    if (ref) {
      add(`${ref}|${r.month}`, `${chat}|${r.month}|${r.digest}`);
      add(
        `${ref}|${prevMonthOf(r.month)}`,
        `next|${chat}|${r.month}|${r.digest}`
      );
    }
  }
  return tokens;
}

/** Each chat's months that hold messages now, by `chatGroups`' key (`source|chat`), from the store alone. */
export function readChatMonths(db: Database) {
  const rows = db
    .query<{ chat: string; month: string; source: string }, []>(
      "select source, chat, month from chat_months where digest != ''"
    )
    .all();
  const byChat = Map.groupBy(rows, (r) => `${r.source}|${r.chat}`);
  return new Map([...byChat].map(([k, list]) => [k, list.map((r) => r.month)]));
}

/** The chats both sides ever wrote in (both sides wrote over a chat's whole history), by `chatGroups`' key. */
const readTwoWayChats = (db: Database) =>
  new Set(
    db
      .query<{ chat: string; source: string }, []>(
        "select source, chat from chats where he_wrote = 1 and senders != '[]'"
      )
      .all()
      .map((r) => `${r.source}|${r.chat}`)
  );

/** Each chat's other senders as its whole history names them (raw handles), by `chatGroups`' key. */
export const readChatSenders = (db: Database) =>
  new Map(
    db
      .query<{ chat: string; senders: string; source: string }, []>(
        "select source, chat, senders from chats"
      )
      .all()
      .map((r) => [`${r.source}|${r.chat}`, JSON.parse(r.senders) as string[]])
  );

/**
 * Each person's chats a persona reads, by ref: their 1:1 chats (`readChatPersons`), and every other chat they wrote in
 * (its senders as its whole history names them), from the store alone.
 */
export function personChatsOf(
  persons: Map<string, string>,
  senders: Map<string, string[]>,
  resolve: Resolve
) {
  const out = new Map<string, Set<string>>();
  const add = (ref: string, chat: string) =>
    out.set(ref, (out.get(ref) ?? new Set()).add(chat));
  for (const [chat, list] of senders) {
    const one = persons.get(chat);
    if (one) {
      add(one, chat);
      continue;
    }
    const source = chat.split("|")[0] as SourceEvent["source"];
    for (const s of list) {
      const ref = resolve(s, source);
      if (ref) {
        add(ref, chat);
      }
    }
  }
  return out;
}

const readCursor = <T>(db: Database, consumer: string, source: string) => {
  const row = db
    .query<{ cursor_json: string }, [string, string]>(
      "select cursor_json from period_cursors where consumer = ? and source = ?"
    )
    .get(consumer, source);
  return row
    ? ((JSON.parse(row.cursor_json) ?? undefined) as T | undefined)
    : undefined;
};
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

interface SourceCursor {
  /** `messaging.changed`'s cursor, or `incoming`'s next row. */
  at?: unknown;
  /** A source with neither: its store's stamp, read again whole when it moves; a chat source: its stores' stamp. */
  stamp?: string;
}

/**
 * Where a whole read of a source starts: its store's earliest message when it keeps one (`holding`), else the epoch: a
 * store read in place (Messages, Mail) tells no earliest. Read once per source (a first run, a rebuild, a deletion).
 */
const coldFloorOf = (s: PeriodSource) => {
  const earliest = s.holding?.()?.earliest;
  return earliest ? new Date(earliest) : new Date(0);
};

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
    if (!was) {
      return { months, next: { at: s.messaging.end(), stamp }, whole: true };
    }
    if (stamp && stamp === was.stamp) {
      return { months, next: was, whole: false };
    }
    const delta = s.messaging.changed(was.at as Record<string, number>);
    const whole = !delta.messages.every((m) => place(m.id));
    return { months, next: { at: delta.to, stamp }, whole };
  }
  if (s.incoming) {
    if (!was) {
      // No row is read without `from`: only where the store ends now.
      return { months, next: { at: s.incoming().end }, whole: true };
    }
    const got = s.incoming(was.at as number);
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
    readCursor<string>(db, DIRECTORY, "deletions") !== deletions;
  const seq =
    (db
      .query<{ s: number | null }, []>("select max(seq) as s from chat_months")
      .get()?.s ?? 0) + 1;
  const work: (() => void)[] = [];
  for (const s of deps.sources()) {
    const was = readCursor<SourceCursor>(db, DIRECTORY, s.name);
    let moved: ReturnType<typeof sourceMoves>;
    let events: SourceEvent[];
    try {
      moved = sourceMoves(s, was);
      const whole = moved.whole || isDeleted;
      if (!whole && moved.months.size === 0) {
        work.push(() => writeCursor(db, DIRECTORY, s.name, moved.next));
        continue;
      }
      events = (
        whole
          ? deps.read(s.name, coldFloorOf(s))
          : monthRangesOf(moved.months).flatMap((r) =>
              deps.read(s.name, r.since, r.before)
            )
      ).filter(isPeopleEvent);
      // A message with a time no one can read has no period: its source counts as unread.
      if (events.some((e) => Number.isNaN(Date.parse(e.at)))) {
        throw new Error(`${s.name}: a message with no readable time`);
      }
      const months = whole ? null : moved.months;
      work.push(() => {
        writeCells(db, s.name, events, months, seq);
        writeChats(db, events, whole);
        writeCursor(db, DIRECTORY, s.name, moved.next);
      });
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

/** One source's cells over `months` (null: all of it) set to what `events` hold now: a new or changed digest takes `seq`, a cell gone is emptied with it. */
function writeCells(
  db: Database,
  source: string,
  events: SourceEvent[],
  months: Set<string> | null,
  seq: number
) {
  const now = cellDigestsOf(events);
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
    if ((months === null || months.has(month)) && was.get(key) !== digest) {
      put.run(source, chat, month, digest, seq);
    }
  }
  for (const [key, digest] of was) {
    if (!now.has(key) && digest !== "") {
      const [, chat = "", month = ""] = key.split("\0");
      put.run(source, chat, month, "", seq);
    }
  }
}

/** What moved for one consumer since it last stored its output. */
export interface ChangedPeriods {
  /** The `source|chat` keys (`chatGroups`'s) whose cells moved. */
  chats: Set<string>;
  /** No row of this consumer yet: every cell counts as moved once. */
  cold: boolean;
  /** Stores what this read saw as the consumer's, with its own `state`: call only after its output is stored. */
  commit: (state?: unknown) => void;
  db: Database;
  /** Sources that could not be read: their months are unknown, so the consumer stores nothing. */
  failed: string[];
  /** Watched files (`files`) changed or gone since, by name. */
  files: Set<string>;
  /** Read on a copy (`dry`): `commit` stores nothing. */
  isDry: boolean;
  /** The local months (`YYYY-MM`) a moved cell is in. */
  months: Set<string>;
  /** What the consumer stored with its last `commit`. */
  state: unknown;
}

/**
 * What moved for `consumer` (one night step) since its last `commit`: the directory is brought up to the sources first
 * (shared by every consumer), then the cells past the consumer's `seq`, and the `files` (JSONL files or folders) past
 * its own cursors.
 */
export function readChangedPeriods(
  consumer: string,
  o: { dry?: boolean; files?: string[] } = {},
  deps: PeriodDeps = liveDeps()
): ChangedPeriods {
  // A dry read (an estimate while the add-on is off) works on a copy: the store stays as it was, byte for byte.
  const path = o.dry
    ? join(mkdtempSync(join(tmpdir(), "periods-")), "p.sqlite")
    : deps.path;
  if (o.dry && existsSync(deps.path)) {
    copyFileSync(deps.path, path);
  }
  const db = openPeriodCursors(path);
  const failed = refreshDirectory(db, deps);
  const was = readCursor<number>(db, consumer, "seq");
  const cold = was === undefined;
  const rows = db
    .query<
      { chat: string; month: string; seq: number; source: string },
      [number]
    >("select source, chat, month, seq from chat_months where seq > ?")
    .all(was ?? 0);
  const top = rows.reduce((n, r) => Math.max(n, r.seq), was ?? 0);
  const files = new Set<string>();
  const advances: (() => void)[] = [];
  for (const file of o.files ?? []) {
    const as = `${consumer}:${file}`;
    if (file.endsWith(".jsonl")) {
      const got = peekFile(db, file, z.unknown(), as);
      if (got.reset || got.rows.length > 0) {
        files.add(file);
      }
      advances.push(() => advanceCursor(db, file, got.cursor, as));
      continue;
    }
    const got = peekFolder(db, file, z.unknown(), as);
    for (const name of [...got.removed, ...got.changed.map((f) => f.name)]) {
      files.add(name);
    }
    advances.push(() => advanceFolder(db, as, got));
  }
  return {
    chats: new Set(rows.map((r) => `${r.source}|${r.chat}`)),
    cold,
    commit: (state) =>
      o.dry ||
      db
        .transaction(() => {
          writeCursor(db, consumer, "seq", top);
          if (state !== undefined) {
            writeCursor(db, consumer, "state", state);
          }
          for (const advance of advances) {
            advance();
          }
        })
        .immediate(),
    db,
    failed,
    files,
    isDry: !!o.dry,
    months: new Set(rows.map((r) => r.month)),
    state: readCursor(db, consumer, "state"),
  };
}

/** The with-people events of `months` (each run read once, a day of slack either side), as `readWithPeople` keeps them. */
export function readPeriodEvents(
  months: Iterable<string>,
  deps: PeriodDeps = liveDeps()
) {
  const failed: string[] = [];
  const ranges = monthRangesOf(months);
  const events = deps.sources().flatMap((s) => {
    try {
      return ranges.flatMap((r) => deps.read(s.name, r.since, r.before));
    } catch {
      failed.push(s.name);
      return [];
    }
  });
  return { events: events.filter(isPeopleEvent), failed };
}

/**
 * The chat directory brought up to the sources, for a step that reads a window and needs what each chat's whole history
 * says: its 1:1 person (`readChatPersons`) and whether both sides ever wrote in it (`twoWay`). `failed`: sources unread.
 */
export function readChatDirectory(
  resolve: Resolve,
  deps: PeriodDeps = liveDeps()
) {
  const db = openPeriodCursors(deps.path);
  try {
    const failed = refreshDirectory(db, deps);
    return {
      failed,
      persons: readChatPersons(db, resolve),
      twoWay: readTwoWayChats(db),
    };
  } finally {
    db.close();
  }
}
export type ChatDirectory = ReturnType<typeof readChatDirectory>;

/** A dry copy's folder goes once its read is done. */
export const dropDryCopy = (p: ChangedPeriods) => {
  if (p.isDry) {
    p.db.close();
    rmSync(dirname(p.db.filename), { force: true, recursive: true });
  }
};

/** Forgets `consumer`'s cursors and state: its next read is cold (every period once), as after a rebuild of its output. */
export function forgetPeriodConsumer(consumer: string, path = PERIOD_CURSORS) {
  const db = openPeriodCursors(path);
  try {
    db.transaction(() => {
      db.run("delete from period_cursors where consumer = ?", [consumer]);
      db.run("delete from projection_cursors where path >= ? and path < ?", [
        `${consumer}:`,
        `${consumer}:\uffff`,
      ]);
    }).immediate();
  } finally {
    db.close();
  }
}

/** Each person's 1:1 messages in `events`, by the person each chat's whole history makes it (`readChatPersons`), never a slice's. */
export function directChatsBy(
  events: SourceEvent[],
  persons: Map<string, string>
) {
  const out = new Map<string, SourceEvent[]>();
  for (const [key, list] of chatGroups(events)) {
    const ref = persons.get(key);
    if (ref) {
      const theirs = out.get(ref) ?? [];
      out.set(ref, theirs);
      for (const e of list) {
        theirs.push(e);
      }
    }
  }
  return out;
}
