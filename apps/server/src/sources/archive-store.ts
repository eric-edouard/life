import type { Database, SQLQueryBindings } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { readJson, writeJson } from "../core/files";
import { openWritable } from "../core/sqlite";
import { ARCHIVE, archiveCheckpointPath, archiveDb } from "./archived";

// Single persistence layer for every archive SQLite store (`archive/<source>.sqlite`): schemas, openers, and
// version-deduped append operations. Copiers own external-store parsing and sync policy; this module owns all archive
// DDL and writes.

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

/** Inserts each record, bound by name (`$field`), in one transaction; how many were new. */
export function insertRecords(
  db: Database,
  sql: string,
  records: readonly object[]
) {
  const insert = db.prepare<unknown, [Record<string, string | number | null>]>(
    sql
  );
  let added = 0;
  db.transaction(() => {
    for (const record of records) {
      added += insert.run(
        Object.fromEntries(Object.entries(record).map(([k, v]) => [`$${k}`, v]))
      ).changes;
    }
  })();
  return added;
}

/**
 * A copier's checkpoint (`archiveCheckpointPath`): the store stamp it last finished on (written only when nothing is
 * open), its fresh high-water mark, and the lap it has open, if any.
 */
export interface CopierCheckpoint<Lap> {
  fresh: number;
  lap?: Lap;
  stamp?: string;
}

export const readCopierCheckpoint = <Lap>(
  name: string,
  dir: string
): CopierCheckpoint<Lap> =>
  readJson<CopierCheckpoint<Lap>>(archiveCheckpointPath(name, dir)) ?? {
    fresh: 0,
  };

export const writeCopierCheckpoint = <Lap>(
  name: string,
  dir: string,
  checkpoint: CopierCheckpoint<Lap>
) => writeJson(archiveCheckpointPath(name, dir), checkpoint);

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
  create table if not exists files (chat text not null, eventId text not null, files text not null,
    unique (chat, eventId, files));
  drop view if exists deleted;
  create view deleted as
    select m.*, d.seenAt as deletedSeenAt from messages m
      join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1
     where m.deleted = 0
       and (m.text <> '' or exists (select 1 from files f where f.chat = m.chat and f.eventId = m.eventId))`;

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

/**
 * Index-only DDL on the live archive (the owner's A1 yes, 10 Dec 2026; `.claude/rules/sources.md`): each store's
 * `(at)` (and notes' `(seenAt)`) index, so every routine read seeks its window. The one list: the openers below append
 * their store's statements on every open, and the final archive migration applies the same list once.
 */
export const ARCHIVE_INDEXES = {
  /** Every Matrix-shaped store: each bridge's and GitHub's (kept, no longer copied: only the migration reaches it). */
  bridged: "create index if not exists messages_by_at on messages (at)",
  notes: `create index if not exists versions_by_at on versions (at);
  create index if not exists versions_by_seenAt on versions (seenAt)`,
  phone: "create index if not exists calls_by_at on calls (at)",
  screen: "create index if not exists events_by_at on events (at)",
  whatsapp: "create index if not exists messages_by_at on messages (at)",
} as const;

// --- WhatsApp archive ----------------------------------------------------------------------------

// One row per version a message was seen in: the original, each edit, and the "deleted" placeholder (type 14).
// A delete for everyone removes the original and adds a type-14 row with a new id but the original's time and sender.
// No unique key on `messages`: an edit reverted (A -> B -> A) is a new version too (#1928); `appendWhatsappMessages`
// skips a row only when it repeats its message's latest one.
/** The WhatsApp archive's tables, indexes and `deleted` view: what `openWhatsapp` makes. */
export const WHATSAPP_SCHEMA = `create table if not exists messages (
    id text not null, chat text, chatName text, sender text, senderName text, fromMe integer,
    at text not null, type integer not null, text text not null, media text not null, seenAt text not null);
  create index if not exists messages_by_id on messages (chat, id);
  create index if not exists messages_by_chat_at on messages (chat, at);
  ${messageDetailsOf("id")};
  drop view if exists deleted;
  create view deleted as
    select m.*, d.seenAt as deletedSeenAt from messages m
      join messages d on d.chat is m.chat and d.at = m.at and d.fromMe = m.fromMe and d.type = 14
     where m.type <> 14 and (m.text <> '' or m.media <> '');
  -- A call's details, one row per version seen: its length lands only once it ends.
  create table if not exists phone_calls (chat text, id text not null, details blob not null, seenAt text not null,
    unique (chat, id, details));
  ${ARCHIVE_INDEXES.whatsapp}`;

/** The WhatsApp archive in `dir`, its tables and its `deleted` view made: what `copyWhatsapp` and an export's import write. */
export const openWhatsapp = (dir: string) =>
  openArchive(dir, "whatsapp", WHATSAPP_SCHEMA);

/** Appends WhatsApp call-detail versions; an older store (`isFull`) fills gaps only. */
export const appendWhatsappCalls = (
  archive: Database,
  rows: SQLQueryBindings[][],
  isFull: boolean
) =>
  insertAll(
    archive,
    `with incoming (chat, id, details, seenAt) as (values (?, ?, ?, ?))
     insert or ignore into phone_calls select * from incoming
     where not exists (select 1 from phone_calls c where c.chat is incoming.chat
       and c.id = incoming.id ${isFull ? "" : "and c.details = incoming.details"})`,
    rows
  );

/**
 * Appends WhatsApp message versions with null-safe chat matching (`is`). A routine pass adds a version unless it
 * repeats the latest of its message and type (a file WhatsApp cleared from the phone is no new version), so A -> B -> A
 * keeps the third (#1928); an older store (`isFull`) only fills gaps.
 */
export const appendWhatsappMessages = (
  archive: Database,
  rows: SQLQueryBindings[][],
  isFull: boolean
) =>
  insertAll(
    archive,
    `with incoming (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt, shared)
       as (values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?))
     insert or ignore into messages
     select id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt from incoming
     where not exists (select 1 from messages m where m.chat is incoming.chat and ${
       isFull
         ? "(m.id = incoming.id or (incoming.type = 14 and m.at = incoming.at and m.fromMe = incoming.fromMe and m.seenAt <> incoming.seenAt))"
         : `m.id = incoming.id and m.type = incoming.type and m.text = incoming.text
       and (m.media = incoming.media or (incoming.media = '' and not incoming.shared))
       and (incoming.shared or m.rowid = (select max(x.rowid) from messages x
         where x.chat is incoming.chat and x.id = incoming.id and x.type = incoming.type))`
     })`,
    rows
  );

/** Appends WhatsApp export rows (`export:<hex>/<ms>/<n>`). */
export const appendWhatsappExportMessages = (
  archive: Database,
  rows: SQLQueryBindings[][]
) =>
  insertAll(
    archive,
    `insert or ignore into messages
      (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rows
  );

/** Appends deduped WhatsApp message details rows. */
export const appendWhatsappDetails = (
  archive: Database,
  rows: SQLQueryBindings[][]
) => insertDetails(archive, "id", rows);

// --- Bridged chat archives -----------------------------------------------------------------------

/** A bridged chat's archive (`archive/<name>.sqlite`): messages, files, chat rows, copied cursor and cutover. */
export const openBridged = (name: string, dir: string) =>
  openArchive(
    dir,
    name,
    `${matrixArchive("")};
  ${BRIDGED_CHAT_TABLES};
  ${messageDetailsOf("eventId")};
  create table if not exists copied (stream integer not null);
  create table if not exists cutover (at text not null);
  ${ARCHIVE_INDEXES.bridged}`
  );

/**
 * Adds message versions and their files to a network's archive: how many were new.
 * Deduplicates against a message's current state (not all earlier versions), so an `A -> B -> A` edit revert appends a
 * new row and becomes `max(rowid)`, while repeat inserts of the same current state or deletion remain idempotent.
 */
export function insertVersions(
  archive: Database,
  files: SQLQueryBindings[][],
  messages: SQLQueryBindings[][]
) {
  const insertFile = archive.prepare(
    "insert or ignore into files (chat, eventId, files) values (?, ?, ?)"
  );
  const latestVisible = archive.prepare<
    { deleted: number; text: string },
    [SQLQueryBindings, SQLQueryBindings]
  >(
    `select text, deleted from messages
      where chat = ? and eventId = ? and (text <> '' or not deleted)
      order by rowid desc limit 1`
  );
  const hasDeleted = archive.prepare<
    { x: number },
    [SQLQueryBindings, SQLQueryBindings]
  >(
    "select 1 as x from messages where chat = ? and eventId = ? and deleted = 1 limit 1"
  );
  const insertMessage = archive.prepare(
    `insert or ignore into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const isDuplicate = (row: SQLQueryBindings[]) => {
    const [eventId = "", chat = ""] = [row[1], row[2]];
    const text = String(row[9] ?? "");
    const deleted = Number(row[10] ?? 0);
    if (deleted === 1 && text === "") {
      return Boolean(hasDeleted.get(chat, eventId));
    }
    const current = latestVisible.get(chat, eventId);
    return current?.text === text && current.deleted === deleted;
  };
  return archive.transaction(() => {
    let added = 0;
    for (const values of files) {
      added += insertFile.run(...values).changes;
    }
    for (const row of messages) {
      if (!isDuplicate(row)) {
        added += insertMessage.run(...row).changes;
      }
    }
    return added;
  })();
}

/** The rows one bridged copy pass writes beside messages, each in its table's column order. */
export interface BridgedChatRows {
  details: SQLQueryBindings[][];
  reactions: SQLQueryBindings[][];
  stickers: SQLQueryBindings[][];
}

/** Writes a pass's chat rows (inside the copier's transaction): reactions and stickers by their unique keys, details deduped. How many were new. */
export function insertChatRows(archive: Database, rows: BridgedChatRows) {
  return (
    insertAll(
      archive,
      `insert or ignore into reactions (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rows.reactions
    ) +
    insertAll(
      archive,
      `insert or ignore into stickers (chat, eventId, stream, sender, fromMe, at, alt, file, removed, seenAt)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rows.stickers
    ) +
    insertDetails(archive, "eventId", rows.details)
  );
}

/** Commits one bridged live copy pass atomically: message versions, chat rows, and the updated `copied` stream cursor. */
export function commitBridgedPass(
  archive: Database,
  files: SQLQueryBindings[][],
  rows: SQLQueryBindings[][],
  chat: BridgedChatRows,
  lastStream: number | undefined
) {
  return archive.transaction(() => {
    const messages = insertVersions(archive, files, rows);
    const chatRows = insertChatRows(archive, chat);
    if (lastStream) {
      archive.run("delete from copied");
      archive.run("insert into copied values (?)", [lastStream]);
    }
    return { chatRows, messages };
  })();
}

// --- Gmail archive -------------------------------------------------------------------------------

const GMAIL_SCHEMA = `${matrixArchive("account text not null, bulk integer not null default 0, recipients text,")};
  create table if not exists cursors (account text primary key, page text, done integer not null);
  create index if not exists messages_event on messages (eventId);
  create index if not exists messages_at on messages (at);
  create index if not exists messages_id on messages (id)`;

/** The archive's Gmail store, its tables made. */
export const openGmail = (dir = ARCHIVE) =>
  openArchive(dir, "gmail", GMAIL_SCHEMA);

/** Prepared writer for Gmail messages and their attachment rows, committing each message in its own immediate transaction. */
export function gmailMessageWriter(archive: Database) {
  const isStored = archive.prepare<{ x: number }, [string, string, string]>(
    "select 1 as x from messages where eventId in (?, ?) and account = ? limit 1"
  );
  const insertMessage = archive.prepare(
    `insert or ignore into messages
      (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt, account, bulk, recipients)
      values (?, ?, ?, ?, ?, ?, ?, ?, 'text', ?, 0, ?, ?, ?, ?)`
  );
  const insertFile = archive.prepare(
    "insert or ignore into files (chat, eventId, files) values (?, ?, ?)"
  );
  const saveMessage = archive.transaction(
    (made: { files: SQLQueryBindings[][]; row: SQLQueryBindings[] }) => {
      const changed = insertMessage.run(...made.row).changes;
      for (const file of made.files) {
        insertFile.run(...file);
      }
      return changed;
    }
  );
  return {
    has: (account: string, id: string) =>
      Boolean(isStored.get(id, `export:${id}`, account)),
    save: (made: { files: SQLQueryBindings[][]; row: SQLQueryBindings[] }) =>
      saveMessage.immediate(made),
  };
}

/** Updates one account's Gmail backfill cursor (`page` token and `done` flag). */
export function saveGmailCursor(
  archive: Database,
  account: string,
  page: string,
  done: number
) {
  archive.run(
    `insert into cursors (account, page, done) values (?, ?, ?)
      on conflict (account) do update set page = excluded.page, done = excluded.done`,
    [account, page, done]
  );
}

// --- Notes archive -------------------------------------------------------------------------------

// One row per version of a note Life saw: its text (checklist lines marked `[ ]`/`[x]`) and attachments' JSON, or its
// deletion (text and files empty). `at` is the note's edit time, or when Life saw it gone from the store. `deleted`
// is each deleted note's last version, named like a chat's (`chatName` its title).
export const openNotes = (dir: string) =>
  openArchive(
    dir,
    "notes",
    `create table if not exists versions (
    note text not null, title text, folder text, shared integer not null, at text not null,
    text text not null, files text not null, deleted integer not null, seenAt text not null);
  create index if not exists versionsByNote on versions (note);
  ${ARCHIVE_INDEXES.notes};
  drop view if exists deleted;
  create view deleted as
    select v.*, v.title as chatName, null as senderName, d.seenAt as deletedSeenAt
      from versions v join versions d on d.note = v.note and d.deleted = 1
     where v.rowid = (select max(rowid) from versions x where x.note = v.note and x.rowid < d.rowid) and v.deleted = 0`
  );

/** One version of a note as the Notes archive keeps it (`files` its attachments' JSON). */
export interface NoteVersion {
  at: string;
  deleted: number;
  files: string;
  folder: string | null;
  note: string;
  seenAt: string;
  shared: number;
  text: string;
  title: string | null;
}

/** A note's latest archived version, without its body. */
export type LatestNoteVersion = Omit<
  NoteVersion,
  "files" | "seenAt" | "text"
> & {
  rowid: number;
};

/** The Notes archive's reads a copy compares with, and its one write. */
export interface NotesArchive {
  appendVersions: (versions: readonly NoteVersion[]) => number;
  latestVersions: () => LatestNoteVersion[];
  versionBody: (
    rowid: number
  ) => Pick<NoteVersion, "deleted" | "files" | "text"> | null;
}

/** Runs `use` on the Notes archive in `dir`, closed after. */
export function withNotesArchive<T>(dir: string, use: (a: NotesArchive) => T) {
  const db = openNotes(dir);
  try {
    const body = db.query<
      Pick<NoteVersion, "deleted" | "files" | "text">,
      [number]
    >("select text, files, deleted from versions where rowid = ?");
    return use({
      appendVersions: (versions) =>
        insertRecords(
          db,
          `insert into versions (note, title, folder, shared, at, text, files, deleted, seenAt)
           values ($note, $title, $folder, $shared, $at, $text, $files, $deleted, $seenAt)`,
          versions
        ),
      latestVersions: () =>
        db
          .query<LatestNoteVersion, []>(
            `select rowid, note, title, folder, shared, at, deleted from versions
              where rowid in (select max(rowid) from versions group by note)`
          )
          .all(),
      versionBody: (rowid) => body.get(rowid),
    });
  } finally {
    db.close();
  }
}

// --- Phone archive -------------------------------------------------------------------------------

/** The existing phone-call archive, initialized with its one schema. */
export const openPhone = (dir: string) =>
  openArchive(
    dir,
    "phone",
    `create table if not exists calls (
      id text not null, at text not null, payload text not null, seenAt text not null);
      create index if not exists calls_id on calls (id);
      ${ARCHIVE_INDEXES.phone}`
  );

/** One version of a call as the phone archive keeps it: its payload is the call as read, JSON. */
export interface PhoneCallVersion {
  at: string;
  id: string;
  payload: string;
  seenAt: string;
}

/** The phone archive's writes: a call's version is appended when its latest stored payload differs. */
export interface PhoneArchive {
  appendCalls: (calls: readonly PhoneCallVersion[]) => number;
}

/** Runs `use` on the phone archive in `dir`, closed after. */
export function withPhoneArchive<T>(dir: string, use: (a: PhoneArchive) => T) {
  const db = openPhone(dir);
  try {
    return use({
      appendCalls: (calls) =>
        insertRecords(
          db,
          `insert into calls (id, at, payload, seenAt) select $id, $at, $payload, $seenAt
           where $payload is not (select payload from calls where id = $id order by rowid desc limit 1)`,
          calls
        ),
    });
  } finally {
    db.close();
  }
}

// --- Screen Time archive -------------------------------------------------------------------------

export const openScreen = (dir: string) =>
  openArchive(
    dir,
    "screen",
    `create table if not exists events (device text not null, stream text not null, at text not null,
      starting integer not null, bundle text not null, domain text not null, visit text not null, seenAt text not null,
      unique (device, stream, at, bundle, domain, starting));
    ${ARCHIVE_INDEXES.screen}`
  );

/** One Screen Time record as the archive keeps it. */
export interface ScreenEvent {
  at: string;
  bundle: string;
  device: string;
  domain: string;
  seenAt: string;
  starting: number;
  stream: string;
  visit: string;
}

/** The Screen Time archive's one write: events, a record already kept skipped by the table's unique key. */
export interface ScreenArchive {
  appendEvents: (events: readonly ScreenEvent[]) => number;
}

/** Runs `use` on the Screen Time archive in `dir`, closed after. */
export function withScreenArchive<T>(
  dir: string,
  use: (a: ScreenArchive) => T
) {
  const db = openScreen(dir);
  try {
    return use({
      appendEvents: (events) =>
        insertRecords(
          db,
          `insert or ignore into events (device, stream, at, starting, bundle, domain, visit, seenAt)
           values ($device, $stream, $at, $starting, $bundle, $domain, $visit, $seenAt)`,
          events
        ),
    });
  } finally {
    db.close();
  }
}
