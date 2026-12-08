import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { digest } from "../core/hash";
import { LIFE_STATE_DIR } from "../core/paths";
import { MACHINE_DIR } from "../core/platform";
import { openReadOnly, openWritable } from "../core/sqlite";
import type { SourceEvent, SourceFile } from "../records/source";
import type { Holding, MessageAt, Newest, NewRow } from "./contract";

// Life's archive (apps/server/src/host/archive.ts): opening a store to copy into it, and reading it back read-only: WhatsApp and the bridges'
// chats, a message deleted for everyone with the text the archive kept, an edited one by its latest text; each version
// of a note as what it changed.

export const ARCHIVE = join(MACHINE_DIR, "archive");

/**
 * Touched (empty) when an archive copy of a chat or mail store wrote something new: the trigger for what reads new
 * messages (`onFileChange`). Never a copy that threw part-way, iMessage or Apple Mail (not archived): their readers' own
 * timers cover them.
 */
export const MESSAGES_ARRIVED = join(ARCHIVE, "messages.stamp");

/** One archive store's database (an archived source's name). */
export const archiveDb = (name: string, dir = ARCHIVE) =>
  join(dir, `${name}.sqlite`);

/** One archive copier's catch-up checkpoint file in `LIFE_STATE_DIR` (never inside the archive directory). */
export const archiveCheckpointPath = (name: string, dir = ARCHIVE) =>
  dir === ARCHIVE
    ? join(LIFE_STATE_DIR, `archive-${name}.json`)
    : join(
        LIFE_STATE_DIR,
        "archive-checkpoints",
        `${name}-${digest("sha256", dir, 16)}.json`
      );

/** What a store's table counts, for `holding`: a table's name is not always the word for what it holds. */
const NOUNS: Record<string, string> = {
  calls: "calls",
  events: "events",
  messages: "messages",
  versions: "notes",
};

/** What an archive holds: how many rows in `table` and the first, without reading message bodies. */
export function readArchivedHolding(
  name: string,
  table: string,
  dir = ARCHIVE
): Holding {
  const db = openReadOnly(archiveDb(name, dir));
  try {
    const r = db
      .query<{ at: string | null; count: number }, []>(
        `select min(at) as at, count(*) as count from "${table.replaceAll('"', '""')}"`
      )
      .get();
    return {
      count: r?.count ?? 0,
      earliest: r?.at ?? null,
      noun: NOUNS[table] ?? "items",
    };
  } finally {
    db.close();
  }
}

/**
 * A store's newest items: `sql` gives rows newest first, each its `at` and, for a store with parts, a `label`.
 */
export function newestArchived(
  name: SourceEvent["source"],
  sql: string,
  dir = ARCHIVE
): Newest {
  const db = openReadOnly(archiveDb(name, dir));
  try {
    const rows = db.query<{ at: string; label?: string }, []>(sql).all();
    return {
      at: rows[0]?.at ?? null,
      parts: rows.flatMap((r) =>
        r.label ? [{ at: r.at, label: r.label }] : []
      ),
    };
  } finally {
    db.close();
  }
}

const MARKS = /[‪-‮]/g;

/** `key` -> `+<digits>` from the `key` and `phone` columns of `sql`, read from an app's store. {} if it is not there. */
export function phoneMap(path: string, sql: string) {
  const phones = new Map<string, string>();
  if (!existsSync(path)) {
    return phones;
  }
  const db = openReadOnly(path);
  try {
    for (const r of db.query<{ key: string; phone: string }, []>(sql).all()) {
      phones.set(r.key, `+${r.phone.replace(/\D/g, "")}`);
    }
  } finally {
    db.close();
  }
  return phones;
}

export interface Row {
  at: string;
  chat: string;
  chatName: string | null;
  deleted: number;
  fromMe: number;
  id: number | string;
  sender: string | null;
  text: string;
}

/**
 * The messages `sql` reads from `<archive>/<source>.sqlite` since `since`, as events, oldest first. `sender` turns the
 * sender the archive holds into a handle (a phone when known); `more` gives a row's files, and what only its source
 * knows of it (a text or a call of its own, a list's mail, his words to himself). Extra SQL bindings follow `since`.
 */
export function readArchived<R extends Row>(
  source: SourceEvent["source"],
  sql: string | ((db: Database) => string),
  since: Date,
  {
    archive,
    sender,
    more,
    before,
    bindings = [],
  }: {
    archive: string | Database;
    sender: (raw: string) => string;
    more: (r: R) => Partial<
      Pick<
        SourceEvent,
        | "account"
        | "bulk"
        | "marked"
        | "phoneCall"
        | "recipients"
        | "sendId"
        | "text"
      >
    > & {
      files: SourceFile[];
    };
    before?: Date;
    bindings?: SQLQueryBindings[];
  }
): SourceEvent[] {
  const db =
    typeof archive === "string"
      ? openReadOnly(archiveDb(source, archive))
      : archive;
  try {
    return db
      .query<R, SQLQueryBindings[]>(
        `select * from (${typeof sql === "string" ? sql : sql(db)}) where (? is null or at < ?)`
      )
      .all(
        since.toISOString(),
        ...bindings,
        before?.toISOString() ?? null,
        before?.toISOString() ?? null
      )
      .map(
        (r): SourceEvent => ({
          at: r.at,
          chat: r.chat,
          chatName: r.chatName?.replace(MARKS, "").trim() || undefined,
          ...(r.deleted ? { deleted: true } : {}),
          fromMe: r.fromMe === 1,
          id: archivedMessageId(source, r.chat, r.id),
          sender: r.fromMe ? "me" : sender(r.sender ?? ""),
          source,
          text: r.text,
          ...more(r),
        })
      )
      .sort((a, b) => a.at.localeCompare(b.at));
  } finally {
    if (typeof archive === "string") {
      db.close();
    }
  }
}

/** A message's id, as `readArchived` and `incomingArchived` both give it. */
export const archivedMessageId = (
  source: SourceEvent["source"],
  chat: string,
  id: number | string
) => `${source}:${chat}/${id}`;

/** When a message `readArchived` gives as `id` was written, its versions' first and last instants; none when the archive has no such message. */
export function readArchivedMessageAt(
  source: SourceEvent["source"],
  id: string,
  archive = ARCHIVE
): MessageAt | undefined {
  const path = archiveDb(source, archive);
  if (!(id.startsWith(`${source}:`) && existsSync(path))) {
    return;
  }
  const db = openReadOnly(path);
  try {
    // ponytail: no index on chat and id (the archive's files are never migrated): one scan, only when a card is asked.
    const at = db
      .query<{ first: string | null; last: string | null }, [string]>(
        "select min(at) as first, max(at) as last from messages where chat || '/' || id = ?"
      )
      .get(id.slice(source.length + 1));
    return at?.first && at.last
      ? { first: at.first, last: at.last }
      : undefined;
  } finally {
    db.close();
  }
}

/**
 * The messages `<archive>/<source>.sqlite` first wrote from row `from` on (`incoming`): the first row of each message,
 * `key` naming its version's column (an edit or a delete is a later row of the same key), ids as `readArchived` makes them.
 * An export row is no arrival: old messages an import wrote are left out.
 */
export function incomingArchived(
  source: SourceEvent["source"],
  key: "eventId" | "id",
  from: number | undefined,
  archive = ARCHIVE
): { end: number; rows: NewRow[] } {
  const db = openReadOnly(archiveDb(source, archive));
  try {
    const end = db
      .query<{ end: number }, []>(
        "select coalesce(max(rowid), 0) + 1 as end from messages"
      )
      .get()?.end as number;
    const rows = db
      .query<
        { at: string; chat: string; id: number | string; row: number },
        [number | null]
      >(
        `select m.rowid as row, m.chat, m.id, m.at from messages m
          where m.rowid >= ? and not (${key === "eventId" ? EXPORT_ROW : EXPORT_ROW_ID})
            and m.rowid = (select min(x.rowid) from messages x
            where x.chat is m.chat and x.${key} = m.${key})
          order by m.rowid`
      )
      .all(from ?? null)
      .map((r) => ({
        at: r.at,
        id: archivedMessageId(source, r.chat, r.id),
        row: r.row,
      }));
    return { end, rows };
  } finally {
    db.close();
  }
}

/** An archive store in `dir`, its tables created and its `deleted` view made again by `schema`. */
export function openArchive(dir: string, name: string, schema: string) {
  mkdirSync(dir, { recursive: true });
  const db = openWritable(archiveDb(name, dir));
  // One transaction: its `drop view` and `create view` never show a reader a store with no `deleted` view.
  db.transaction(() => db.run(schema)).immediate();
  return db;
}

/** Inserts each row's values in one transaction (an `insert or ignore` skips versions already archived); how many were new. */
export function insertAll(
  db: Database,
  sql: string,
  rows: SQLQueryBindings[][]
) {
  const insert = db.prepare(sql);
  let added = 0;
  db.transaction(() => {
    for (const values of rows) {
      added += insert.run(...values).changes;
    }
  })();
  return added;
}

/**
 * A Matrix-shaped chat archive (each bridge's, `sources/bridged.ts`): one row per version a message was
 * seen in (the original, each edit, the deleted state with its text wiped), the same for its files, which a delete
 * wipes too, and the `deleted` view. `extra` is the store's own columns, after `chatName`.
 */
export const matrixArchive = (
  extra: string
) => `create table if not exists messages (
    id integer not null, eventId text not null, chat text not null, chatName text, ${extra}
    sender text, senderName text, fromMe integer not null, at text not null, type text not null,
    text text not null, deleted integer not null, seenAt text not null);
  create index if not exists messages_by_event on messages (chat, eventId);
  create table if not exists files (chat text not null, eventId text not null, files text not null,
    unique (chat, eventId, files));
  drop view if exists deleted;
  create view deleted as
    select m.*, d.seenAt as deletedSeenAt from messages m
      join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1
     where m.deleted = 0
       and (m.text <> '' or exists (select 1 from files f where f.chat = m.chat and f.eventId = m.eventId))`;

/** An export row (docs/glossary.md): a message an export's import wrote into a Matrix-shaped archive, not one a copier saw arrive. */
export const EXPORT_ROW = "m.eventId like 'export:%'";
/** The same in an archive of its own shape, whose messages key on `id` (WhatsApp's, where an export's chat is one id). */
export const EXPORT_ROW_ID = "m.id like 'export:%'";

/** From a Matrix-shaped archive: of each message's versions, the latest with a text or not deleted (a photo has no text), with its latest files. */
export const LATEST_VERSIONS = `select m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type, m.text, f.files,
    exists (select 1 from deleted d where d.chat = m.chat and d.eventId = m.eventId) as deleted
  from messages m left join files f on f.rowid = (select max(rowid) from files x
    where x.chat = m.chat and x.eventId = m.eventId)
  where m.at >= ?
    and m.rowid = (select max(x.rowid) from messages x
      where x.chat = m.chat and x.eventId = m.eventId and (x.text <> '' or not x.deleted))`;
