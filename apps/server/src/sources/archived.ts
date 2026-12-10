import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "../core/files";
import { digest } from "../core/hash";
import { LIFE_STATE_DIR } from "../core/paths";
import { MACHINE_DIR } from "../core/platform";
import { openReadOnly, openWritable } from "../core/sqlite";
import type { SourceEvent, SourceFile } from "../records/source";
import {
  type Holding,
  INCOMING_LIMIT,
  idPartsOf,
  type MessageAt,
  type Newest,
  type NewRow,
  PHONE_MARKS,
  stripDirectionMarks,
} from "./contract";
import { NETWORKS } from "./networks";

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

/**
 * Touched (empty) when an archive copy wrote chat rows beside messages (chat reactions, stickers, message details) and
 * no message: a chat moved, but nothing new reaches units, so no unit build wakes.
 */
export const CHATS_CHANGED = join(ARCHIVE, "chats.stamp");

/**
 * Copy asks: `<source>.stamp` rewritten here asks the archive process to copy that one store now (`runArchiveLoop`).
 * Content-free, one file per source; only the archive copies.
 */
export const COPY_NOW_DIR = join(ARCHIVE, "copy-now");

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

/** A bridge's own tag after a name ("(WA)"), and an account id in parentheses ("(123@s.whatsapp.net)"): never shown. */
const NAME_NOISE = new RegExp(
  `\\s*\\((?:${["WA", "Signal", ...NETWORKS.map((n) => n.label)].join("|")}|[^()\\s]+@[^()\\s]+)\\)`,
  "g"
);

/** ITU codes of one digit (1, 7) and of two; every other country code has three. */
const TWO_DIGIT_CODES =
  /^(?:2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;
const ONE_DIGIT_CODE = /^[17]/;
const PHONE = /^\+(\d{8,15})$/;

/** How many digits a number's country code takes (`TWO_DIGIT_CODES`). */
const codeLengthOf = (digits: string) => {
  if (ONE_DIGIT_CODE.test(digits)) {
    return 1;
  }
  return TWO_DIGIT_CODES.test(digits) ? 2 : 3;
};

/**
 * A bare phone number grouped to read ("+66878021106" gives "+66 87 802 1106"); any other name as it is.
 * ponytail: country code by ITU length and the rest as (n-7) 3 4, not each country's own grouping; a phone library
 * when a number reads wrong.
 */
export const shownPhoneOf = (name: string) => {
  const digits = PHONE.exec(name.replace(PHONE_MARKS, ""))?.[1];
  if (!digits) {
    return name;
  }
  const code = codeLengthOf(digits);
  const rest = digits.slice(code);
  const head = rest.length - 7;
  return [
    `+${digits.slice(0, code)}`,
    ...(head > 0 ? [rest.slice(0, head)] : []),
    rest.slice(Math.max(head, 0), -4),
    rest.slice(-4),
  ].join(" ");
};

/** A chat's name as stored, without direction marks; none when that leaves nothing. */
export const chatNameOf = (name: string | null | undefined) =>
  name ? stripDirectionMarks(name).trim() || null : null;

/**
 * A chat's name as he reads it (`chatNameOf`), without a bridge's tag or an account id, a bare "+" number grouped;
 * none when that leaves nothing. Only for chat names: a title or a subject keeps its own words.
 */
export const shownChatNameOf = (name: string | null | undefined) => {
  const clean = chatNameOf(name)?.replace(NAME_NOISE, "").trim();
  return clean ? shownPhoneOf(clean) : null;
};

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
          chatName: chatNameOf(r.chatName) ?? undefined,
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
  const parts = idPartsOf(source, id);
  if (!(parts && existsSync(path))) {
    return;
  }
  const db = openReadOnly(path);
  try {
    // A seek: every archive's messages are indexed by chat first.
    let at = db
      .query<{ first: string | null; last: string | null }, [string, string]>(
        "select min(at) as first, max(at) as last from messages where chat = ? and id = ?"
      )
      .get(parts.chat, parts.key);
    if (
      !at?.first &&
      db.query("select 1 from sqlite_master where name = 'reactions'").get()
    ) {
      at = db
        .query<{ first: string | null; last: string | null }, [string, string]>(
          "select min(at) as first, max(at) as last from reactions where chat = ? and eventId = ?"
        )
        .get(parts.chat, parts.key);
    }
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
  archive = ARCHIVE,
  limit = INCOMING_LIMIT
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
        [number | null, number]
      >(
        `select m.rowid as row, m.chat, m.id, m.at from messages m
          where m.rowid >= ? and not (${key === "eventId" ? EXPORT_ROW : EXPORT_ROW_ID})
            and m.rowid = (select min(x.rowid) from messages x
            where x.chat is m.chat and x.${key} = m.${key})
          order by m.rowid limit ?`
      )
      .all(from ?? null, limit)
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

/** An archive store in `dir`, opened read-only. */
export const openArchiveReadOnly = (name: string, dir = ARCHIVE) =>
  openReadOnly(archiveDb(name, dir));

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
  create index if not exists messages_by_chat_at on messages (chat, at);
  create index if not exists messages_by_at on messages (at);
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

/**
 * From a Matrix-shaped archive (alias `m`): of each message's versions, the one `read` shows, the latest with a text or
 * not deleted (a photo has no text), with its latest files (`f`). Every reader of a shown message builds on it (`read`'s
 * `LATEST_VERSIONS`, Messaging's page): his cuts are offsets into this text, so a page and `read` must agree on it.
 */
export const SHOWN_VERSIONS = `from messages m left join files f on f.rowid = (select max(rowid) from files x
    where x.chat = m.chat and x.eventId = m.eventId)
  where m.rowid = (select max(x.rowid) from messages x
      where x.chat = m.chat and x.eventId = m.eventId and (x.text <> '' or not x.deleted))`;

/** The `deleted` view's rows of a shown message (alias `m`): it was deleted when there is one. */
export const DELETED_OF_SHOWN =
  "from deleted d where d.chat = m.chat and d.eventId = m.eventId";

/** `SHOWN_VERSIONS` as `read` takes them, from `?1` on: materialized `touched` over `messages_by_at` + window ranking (no full-table scan or correlated subqueries). */
export const LATEST_VERSIONS = `with touched as materialized (
    select distinct +chat as chat, +eventId as eventId from messages where at >= ?1
  ),
  latest_files as (
    select f.chat, f.eventId, f.files,
      row_number() over (partition by f.chat, f.eventId order by f.rowid desc) as n
    from touched t cross join files f on f.chat = t.chat and f.eventId = t.eventId
  ),
  has_deleted as materialized (
    select distinct m.chat, m.eventId
    from touched t
    cross join messages m on m.chat = t.chat and m.eventId = t.eventId
    cross join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1
    left join latest_files lf on lf.chat = m.chat and lf.eventId = m.eventId and lf.n = 1
    where m.deleted = 0 and (m.text <> '' or lf.chat is not null)
  ),
  ranked as (
    select m.rowid as rowid, m.*,
      row_number() over (partition by m.chat, m.eventId order by m.rowid desc) as n
    from touched t cross join messages m on m.chat = t.chat and m.eventId = t.eventId
    where (m.text <> '' or not m.deleted)
  )
  select m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type, m.text, lf.files,
    (hd.chat is not null) as deleted
  from ranked m
  left join latest_files lf on lf.chat = m.chat and lf.eventId = m.eventId and lf.n = 1
  left join has_deleted hd on hd.chat = m.chat and hd.eventId = m.eventId
  where m.n = 1 and m.at >= ?1`;

/**
 * What a bridged archive keeps beside its messages (`sources/bridged-details.ts`; his OK, 8 Dec 2026): one row per
 * version of a chat reaction or a sticker (added, then `removed` 1 for its redaction: removed whenever such a row
 * exists, whatever the order), and its message details. A reaction's or sticker's event never changes (no edit), so
 * the unique keys make the live copier and the backfill idempotent. A sticker's `stream` is its event's stream ordering.
 */
export const BRIDGED_CHAT_TABLES = `create table if not exists reactions (
    chat text not null, eventId text not null, onEventId text not null, sender text not null, fromMe integer not null,
    key text not null, at text not null, removed integer not null default 0, seenAt text not null,
    unique (chat, eventId, removed));
  create index if not exists reactions_on on reactions (chat, onEventId);
  create index if not exists reactions_by_at on reactions (at);
  create table if not exists stickers (
    chat text not null, eventId text not null, stream integer not null, sender text not null, fromMe integer not null,
    at text not null, alt text, file text not null, removed integer not null default 0, seenAt text not null,
    unique (chat, eventId, removed));
  create index if not exists stickers_by_chat_at on stickers (chat, at)`;

/**
 * A chat archive's `message_details`: one row per message version that carries details (a reply target, a GIF or voice
 * kind, a link preview, a thumbnail) or is an edit, keyed by the message (`key`: a bridged store's `eventId`, WhatsApp's
 * `id`). Read per field by `stream` (the version's own order), never by rowid: a backfill writes old versions after
 * newer ones. No unique key (its fields are a version's): every write dedupes (`insertDetails`).
 */
export const messageDetailsOf = (
  key: "eventId" | "id"
) => `create table if not exists message_details (
    chat text, ${key} text not null, stream integer not null, editedAt text, replyTo text, kind text, preview text,
    thumbnail text, seenAt text not null);
  create index if not exists details_by_message on message_details (chat, ${key}, stream)`;

/**
 * Adds message details rows (`messageDetailsOf`'s columns in order) unless the same message already has a row of the same
 * `stream` and fields (`is`: null-safe, a chat too), so a re-read window or a backfill overlap adds none. How many were new.
 */
export function insertDetails(
  db: Database,
  key: "eventId" | "id",
  rows: SQLQueryBindings[][]
) {
  return insertAll(
    db,
    `with incoming (chat, ${key}, stream, editedAt, replyTo, kind, preview, thumbnail, seenAt)
       as (values (?, ?, ?, ?, ?, ?, ?, ?, ?))
     insert into message_details select * from incoming
      where not exists (select 1 from message_details d where d.chat is incoming.chat and d.${key} = incoming.${key}
        and d.stream = incoming.stream and d.editedAt is incoming.editedAt and d.replyTo is incoming.replyTo
        and d.kind is incoming.kind and d.preview is incoming.preview and d.thumbnail is incoming.thumbnail)`,
    rows
  );
}

/**
 * A one-time backfill's next range (`after`, `through`], kept at `path`: started at `live`, where its store's live copier
 * stood (what is past it is the live copier's), none once done or when there was nothing to fill.
 */
export function backfillRangeOf(path: string, live: number) {
  const stored = readJson<{ after: number; through: number }>(path);
  if (!stored) {
    writeJson(path, { after: 0, through: live });
    return live > 0 ? { after: 0, through: live } : undefined;
  }
  return stored.after < stored.through ? stored : undefined;
}

/** Records how far a backfill went: the last item of its slice, `through` once it reached its end. */
export const backfilledTo = (path: string, after: number, through: number) =>
  writeJson(path, { after, through });
