import type { Database, SQLQueryBindings } from "bun:sqlite";
import {
  ARCHIVE,
  BRIDGED_CHAT_TABLES,
  insertAll,
  insertDetails,
  matrixArchive,
  messageDetailsOf,
  openArchive,
} from "./archived";

// Single persistence layer for every archive SQLite store (`archive/<source>.sqlite`): schemas, openers, and
// version-deduped append operations. Copiers own external-store parsing and sync policy; this module owns all archive
// DDL and writes.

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
  create index if not exists messages_by_at on messages (at);
  ${messageDetailsOf("id")};
  drop view if exists deleted;
  create view deleted as
    select m.*, d.seenAt as deletedSeenAt from messages m
      join messages d on d.chat is m.chat and d.at = m.at and d.fromMe = m.fromMe and d.type = 14
     where m.type <> 14 and (m.text <> '' or m.media <> '');
  -- A call's details, one row per version seen: its length lands only once it ends.
  create table if not exists phone_calls (chat text, id text not null, details blob not null, seenAt text not null,
    unique (chat, id, details))`;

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
  create table if not exists cutover (at text not null)`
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
  create index if not exists versions_by_at on versions (at);
  create index if not exists versions_by_seenAt on versions (seenAt);
  drop view if exists deleted;
  create view deleted as
    select v.*, v.title as chatName, null as senderName, d.seenAt as deletedSeenAt
      from versions v join versions d on d.note = v.note and d.deleted = 1
     where v.rowid = (select max(rowid) from versions x where x.note = v.note and x.rowid < d.rowid) and v.deleted = 0`
  );

/** Appends note version rows into the Notes archive. */
export const appendNoteVersions = (
  archive: Database,
  rows: SQLQueryBindings[][]
) =>
  insertAll(
    archive,
    `insert into versions (note, title, folder, shared, at, text, files, deleted, seenAt)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    rows
  );

// --- Phone archive -------------------------------------------------------------------------------

/** The existing phone-call archive, initialized with its one schema. */
export const openPhone = (dir: string) =>
  openArchive(
    dir,
    "phone",
    `create table if not exists calls (
      id text not null, at text not null, payload text not null, seenAt text not null);
      create index if not exists calls_id on calls (id);
      create index if not exists calls_by_at on calls (at)`
  );

/** Appends phone call versions when the latest stored payload for that id differs. */
export const appendPhoneCalls = (
  archive: Database,
  rows: SQLQueryBindings[][]
) =>
  insertAll(
    archive,
    `insert into calls (id, at, payload, seenAt) select ?, ?, ?, ?
     where ? is not (select payload from calls where id = ? order by rowid desc limit 1)`,
    rows
  );

// --- Screen Time archive -------------------------------------------------------------------------

export const openScreen = (dir: string) =>
  openArchive(
    dir,
    "screen",
    `create table if not exists events (device text not null, stream text not null, at text not null,
      starting integer not null, bundle text not null, domain text not null, visit text not null, seenAt text not null,
      unique (device, stream, at, bundle, domain, starting));
    create index if not exists events_by_at on events (at)`
  );

/** Appends Screen Time event rows (deduped by the table's unique key). */
export const appendScreenEvents = (
  archive: Database,
  rows: SQLQueryBindings[][]
) =>
  insertAll(
    archive,
    "insert or ignore into events values (?, ?, ?, ?, ?, ?, ?, ?)",
    rows
  );
