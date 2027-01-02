import type { Database } from "bun:sqlite";
import { join } from "node:path";

import { z } from "zod";

import { DAY } from "../../core/clock";
import type { SourceName } from "../../core/source-name";
import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import { OWNER } from "../identity/read-truth";
import { OUT } from "../store/memory-paths";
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
export const livePeriodDeps = (): PeriodDeps => ({
  path: PERIOD_CURSORS,
  read: (name, since, before) => {
    const read = tables().WITH_PEOPLE[name];
    return read ? read(since, before) : [];
  },
  sources: () => readySources().filter((s) => isWithPeople(s.kind)),
});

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
export const isPeopleEvent = (e: SourceEvent) =>
  e.bulk !== true && !isLifeOutput(e);

/** Each run of consecutive months as one read: `[start, end)` instants, a day of slack either side for the zones. */
export function monthRangesOf(months: Iterable<string>) {
  const sorted = [...new Set(months)].sort((a, b) => a.localeCompare(b));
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

/** Non-overlapping monthly `[since, before)` slices whose exact union equals `monthRangesOf(months)`. */
export function monthSlicesOf(months: Iterable<string>) {
  const sorted = [...new Set(months)].sort((a, b) => a.localeCompare(b));
  const runs: string[][] = [];
  for (const m of sorted) {
    const last = runs.at(-1);
    if (last && nextMonthOf(last.at(-1) ?? "") === m) {
      last.push(m);
    } else {
      runs.push([m]);
    }
  }
  return runs.flatMap((run) =>
    run.map((m, i) => ({
      before: new Date(
        monthStart(nextMonthOf(m)).getTime() + (i === run.length - 1 ? DAY : 0)
      ),
      since: new Date(monthStart(m).getTime() - (i === 0 ? DAY : 0)),
    }))
  );
}

export interface ChatRow {
  all_calls: number;
  chat: string;
  chat_name: string | null;
  first_at: string;
  he_wrote: number;
  senders: string;
  source: string;
}

const SendersSchema = z.array(z.string());

/** A chat's other senders, as its row holds them. */
const sendersOf = (r: Pick<ChatRow, "senders">) =>
  SendersSchema.parse(JSON.parse(r.senders));

export function readChatPersons(db: Database, resolve: Resolve) {
  const out = new Map<string, string>();
  for (const r of db.query<ChatRow, []>("select * from chats").all()) {
    const who = personOf(r, sendersOf(r), resolve);
    if (typeof who === "string" && who !== "") {
      out.set(`${r.source}|${r.chat}`, who);
    }
  }
  return out;
}

/** Who a chat's row makes it 1:1 with, were `senders` all who wrote there. */
function personOf(r: ChatRow, senders: readonly string[], resolve: Resolve) {
  const { source } = r;
  const who = oneToOnePersonOf(
    {
      chat: r.chat,
      chatName: r.all_calls ? null : r.chat_name,
      others: new Set(senders.map((s) => resolve(s, source) ?? s)),
      source,
    },
    resolve
  );
  return who === OWNER ? null : who;
}

/**
 * Everyone each chat is or once was 1:1 with, by `chatGroups`' key: `readChatPersons`' rule as it stood before anyone
 * replied, and with each sender alone, as a text may have been made then. None for a chat with no one they know.
 */
export const readChatPersonsEver = (db: Database, resolve: Resolve) =>
  new Map(
    db
      .query<ChatRow, []>("select * from chats")
      .all()
      .map((r) => {
        const persons = [[], ...sendersOf(r).map((s) => [s])].flatMap(
          (alone) => personOf(r, alone, resolve) ?? []
        );
        return [`${r.source}|${r.chat}`, [...new Set(persons)]];
      })
  );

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
    if (typeof ref !== "string" || ref === "") {
      continue;
    }
    add(`${ref}|${r.month}`, `${chat}|${r.month}|${r.digest}`);
    add(
      `${ref}|${prevMonthOf(r.month)}`,
      `next|${chat}|${r.month}|${r.digest}`
    );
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
      .map((r) => [`${r.source}|${r.chat}`, sendersOf(r)])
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
    if (typeof one === "string" && one !== "") {
      add(one, chat);
      continue;
    }
    const source = chat.split("|")[0] ?? "";
    for (const s of list) {
      const ref = resolve(s, source);
      if (typeof ref === "string" && ref !== "") {
        add(ref, chat);
      }
    }
  }
  return out;
}

export function readPeriodCursor(
  db: Database,
  consumer: string,
  source: string
): unknown;
export function readPeriodCursor<T>(
  db: Database,
  consumer: string,
  source: string,
  schema: z.ZodType<T>
): T | undefined;
export function readPeriodCursor<T>(
  db: Database,
  consumer: string,
  source: string,
  schema?: z.ZodType<T>
): unknown {
  const row = db
    .query<{ cursor_json: string }, [string, string]>(
      "select cursor_json from period_cursors where consumer = ? and source = ?"
    )
    .get(consumer, source);
  if (!row) {
    return undefined;
  }
  const parsed: unknown = JSON.parse(row.cursor_json);
  if (parsed === null || parsed === undefined) {
    return undefined;
  }
  return schema ? schema.parse(parsed) : parsed;
}
/** A consumer's directory as `prepareChangedPeriods` (period-writer.ts) made it: its `commit` stores a read's `top`. */
export interface PreparedPeriods {
  commit: (top: number, state?: unknown) => void;
  db: Database;
  failed: string[];
  files: Set<string>;
  isDry: boolean;
}

/** What moved for one consumer since it last stored its output. */
export interface ChangedPeriods {
  /** The `source|chat` keys (`chatGroups`'s) whose cells moved. */
  chats: Set<string>;
  /** No row of this consumer yet: every cell counts as moved once. */
  cold: boolean;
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
  /** The newest cell `seq` this read saw: what `PreparedPeriods.commit` stores, only after the output is stored. */
  top: number;
}

/**
 * What moved for `consumer` since its last commit, from an explicitly prepared directory. This call only reads: the
 * consumer commits `top` through its prepared directory.
 */
export function readChangedPeriods(
  consumer: string,
  prepared: Omit<PreparedPeriods, "commit">
): ChangedPeriods {
  const { db, failed, files, isDry } = prepared;
  const was = readPeriodCursor(db, consumer, "seq", z.number());
  const cold = was === undefined;
  const rows = db
    .query<
      { chat: string; month: string; seq: number; source: string },
      [number]
    >("select source, chat, month, seq from chat_months where seq > ?")
    .all(was ?? 0);
  const top = rows.reduce((n, r) => Math.max(n, r.seq), was ?? 0);
  return {
    chats: new Set(rows.map((r) => `${r.source}|${r.chat}`)),
    cold,
    db,
    failed,
    files,
    isDry,
    months: new Set(rows.map((r) => r.month)),
    state: readPeriodCursor(db, consumer, "state"),
    top,
  };
}

/**
 * Hands `visit` the with-people events of `months` (a day of slack either side of each run), as `readWithPeople` keeps
 * them, one source's month at a time: his whole history at once took 4 to 8 GB, so a visitor keeps only what it counts.
 * Returns the sources that could not be read.
 */
export function visitPeriodEvents(
  months: Iterable<string>,
  visit: (events: SourceEvent[]) => void,
  deps: PeriodDeps = livePeriodDeps()
): string[] {
  const failed: string[] = [];
  const slices = monthSlicesOf(months);
  for (const s of deps.sources()) {
    for (const { before, since } of slices) {
      let events: SourceEvent[];
      try {
        events = deps.read(s.name, since, before);
      } catch {
        failed.push(s.name);
        break;
      }
      visit(events.filter(isPeopleEvent));
    }
  }
  return failed;
}

function groupMonthsBySource(
  monthsByChat: ReadonlyMap<string, Iterable<string>>
): Map<string, { chats: Set<string>; months: Set<string> }> {
  const bySource = new Map<
    string,
    { chats: Set<string>; months: Set<string> }
  >();
  for (const [chatKey, months] of monthsByChat) {
    const sep = chatKey.indexOf("|");
    if (sep <= 0) {
      continue;
    }
    const source = chatKey.slice(0, sep);
    let entry = bySource.get(source);
    if (!entry) {
      entry = { chats: new Set(), months: new Set() };
      bySource.set(source, entry);
    }
    entry.chats.add(chatKey);
    for (const m of months) {
      entry.months.add(m);
    }
  }
  return bySource;
}

function readSourceChatEvents(
  sourceName: Parameters<PeriodDeps["read"]>[0],
  entry: { chats: Set<string>; months: Set<string> },
  deps: PeriodDeps
): SourceEvent[] {
  const seenIds = new Set<string>();
  const kept: SourceEvent[] = [];
  for (const slice of monthSlicesOf(entry.months)) {
    for (const e of deps.read(sourceName, slice.since, slice.before)) {
      if (!(isPeopleEvent(e) && entry.chats.has(`${e.source}|${e.chat}`))) {
        continue;
      }
      const dedupKey = `${e.chat}\0${e.id}`;
      if (seenIds.has(dedupKey)) {
        continue;
      }
      seenIds.add(dedupKey);
      kept.push(e);
    }
  }
  return kept;
}

/**
 * Reads only the sources and monthly slices needed for `monthsByChat` (`source|chat` -> months),
 * discarding unrelated chats after each one-month slice so multi-year reads stay bounded in memory.
 */
export function readPeriodEventsForChats(
  monthsByChat: ReadonlyMap<string, Iterable<string>>,
  deps: PeriodDeps = livePeriodDeps()
) {
  const bySource = groupMonthsBySource(monthsByChat);
  const failed: string[] = [];
  const events: SourceEvent[] = [];
  for (const s of deps.sources()) {
    const entry = bySource.get(s.name);
    if (!entry || entry.months.size === 0) {
      continue;
    }
    try {
      for (const e of readSourceChatEvents(s.name, entry, deps)) {
        events.push(e);
      }
    } catch {
      failed.push(s.name);
    }
  }
  return { events, failed };
}

/**
 * The chat directory brought up to the sources, for a step that reads a window and needs what each chat's whole history
 * says: its 1:1 person (`readChatPersons`) and whether both sides ever wrote in it (`twoWay`). `failed`: sources unread.
 */
export function readChatDirectory(
  resolve: Resolve,
  prepared: Pick<PreparedPeriods, "db" | "failed">
) {
  const { db, failed } = prepared;
  try {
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

/** Each 1:1 chat (`persons`) of one of `refs`, with all of `months`: what `readPeriodEventsForChats` reads of them. */
export const personChatMonthsOf = (
  persons: ReadonlyMap<string, string>,
  refs: ReadonlySet<string>,
  months: readonly string[]
) =>
  new Map(
    [...persons].flatMap(([chat, ref]) =>
      refs.has(ref) ? [[chat, months] as const] : []
    )
  );

/** Each person's 1:1 messages in `events`, by the person each chat's whole history makes it (`readChatPersons`), never a slice's. */
export function directChatsBy(
  events: SourceEvent[],
  persons: Map<string, string>
) {
  const out = new Map<string, SourceEvent[]>();
  for (const [key, list] of chatGroups(events)) {
    const ref = persons.get(key);
    if (typeof ref === "string" && ref !== "") {
      const theirs = out.get(ref) ?? [];
      out.set(ref, theirs);
      for (const e of list) {
        theirs.push(e);
      }
    }
  }
  return out;
}

/** Before this month a whole read takes everything at once: no chat or mail store of his holds much that old. */
const FIRST_MONTH = "2000-01";

/** One read of a source, and the local months it is read for (its slack holds its neighbours' messages too). */
export interface PeriodRead {
  before?: Date;
  holds: (month: string) => boolean;
  since: Date;
}

/** Each of `months` as a read of its own. */
export const periodReadsOf = (months: Iterable<string>): PeriodRead[] =>
  [...new Set(months)].flatMap((m) =>
    monthRangesOf([m]).map((r) => ({ ...r, holds: (x) => x === m }))
  );

/**
 * A whole read of a source, in reads of a month: from its store's earliest message when it keeps one (`holding`), else
 * the epoch (a store read in place, Messages or Mail, tells no earliest), to the last one, whatever its date. Read once
 * per source (a first run, a rebuild, a deletion).
 */
export function wholeReadsOf(s: PeriodSource, now: Date): PeriodRead[] {
  const earliest = s.holding?.()?.earliest;
  const floor =
    typeof earliest === "string" && earliest !== ""
      ? new Date(earliest)
      : new Date(0);
  const last = monthOf(now.toISOString());
  const months: string[] = [];
  const from = prevMonthOf(monthOf(floor.toISOString()));
  for (
    let m = from > FIRST_MONTH ? from : FIRST_MONTH;
    m <= last;
    m = nextMonthOf(m)
  ) {
    months.push(m);
  }
  const first = months[0] ?? last;
  return [
    {
      before: new Date(monthStart(first).getTime() + DAY),
      holds: (m) => m < first,
      since: floor,
    },
    ...periodReadsOf(months),
    {
      holds: (m) => m > last,
      since: new Date(monthStart(nextMonthOf(last)).getTime() - DAY),
    },
  ];
}
