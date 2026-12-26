import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";

import { backUpDb, openWritable } from "../../core/sqlite";
import { ARCHIVE, archiveDb } from "./archived";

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
/** A record's fields as named bindings (`$field`). */
const boundOf = (record: object) =>
  Object.fromEntries(
    Object.entries(record).map(([k, v]) => [`$${k}`, v])
  ) as Record<string, string | number | null>;

/** Inserts each record, bound by name (`$field`), in one transaction; how many were new. */
function insertRecords(db: Database, sql: string, records: readonly object[]) {
  using insert = db.prepare<unknown, [Record<string, string | number | null>]>(
    sql
  );
  let added = 0;
  db.transaction(() => {
    for (const record of records) {
      added += insert.run(boundOf(record)).changes;
    }
  })();
  return added;
}
/**
 * A Matrix-shaped chat archive (each bridge's, `sources/bridges/bridged.ts`): one row per version a message was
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
 * What a bridged archive keeps beside its messages (`sources/bridges/bridged-details.ts`; his OK, 8 Dec 2026): one row per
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

/** One `message_details` row: a message version's details, `key` its message (a bridged `eventId`, WhatsApp's `id`). */
export interface MessageDetail {
  chat: string | null;
  editedAt: string | null;
  key: string;
  kind: string | null;
  preview: string | null;
  replyTo: string | null;
  seenAt: string;
  stream: number;
  thumbnail: string | null;
}

/**
 * Adds message details unless the same message already has a row of the same `stream` and fields (`is`: null-safe, a
 * chat too), so a re-read window or a backfill overlap adds none. How many were new.
 */
function insertDetails(
  db: Database,
  key: "eventId" | "id",
  details: readonly MessageDetail[]
) {
  return insertRecords(
    db,
    `with incoming (chat, ${key}, stream, editedAt, replyTo, kind, preview, thumbnail, seenAt)
       as (values ($chat, $key, $stream, $editedAt, $replyTo, $kind, $preview, $thumbnail, $seenAt))
     insert into message_details select * from incoming
      where not exists (select 1 from message_details d where d.chat is incoming.chat and d.${key} = incoming.${key}
        and d.stream = incoming.stream and d.editedAt is incoming.editedAt and d.replyTo is incoming.replyTo
        and d.kind is incoming.kind and d.preview is incoming.preview and d.thumbnail is incoming.thumbnail)`,
    details
  );
}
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
// No unique key on `messages`: an edit reverted (A -> B -> A) is a new version too (#1928); `appendMessages`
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
      join messages d on d.chat is m.chat and d.type = 14 and
        (d.id = 'bridge-delete:' || m.id or
         (d.id not glob 'bridge-delete:*' and d.at = m.at and d.fromMe = m.fromMe))
     where m.type <> 14 and (m.text <> '' or m.media <> '');
  -- A call's details, one row per version seen: its length lands only once it ends.
  create table if not exists phone_calls (chat text, id text not null, details blob not null, seenAt text not null,
    unique (chat, id, details));
  ${ARCHIVE_INDEXES.whatsapp}`;

/** The WhatsApp archive in `dir`, its tables and its `deleted` view made: what `copyWhatsapp` and an export's import write. */
export const openWhatsapp = (dir: string) =>
  openArchive(dir, "whatsapp", WHATSAPP_SCHEMA);

interface WhatsappSaying {
  at: string;
  chat: string | null;
  chatName: string | null;
  fromMe: number;
  senderName: string | null;
  text: string;
}

/** One version of a WhatsApp message (`shared`: its key names two of the store's rows, an old version never re-added). */
interface WhatsappMessageVersion extends WhatsappSaying {
  id: string;
  media: string;
  seenAt: string;
  sender: string | null;
  shared: number;
  type: number;
}

/** One version of a WhatsApp call's details (its length lands only once it ends). */
interface WhatsappCallVersion {
  chat: string | null;
  details: Uint8Array;
  id: string;
  seenAt: string;
}

/** An export's message row (`export:<hex>/<ms>/<n>`, chat `export:<hex>`). */
export type WhatsappExportMessage = Omit<WhatsappMessageVersion, "shared">;

/** What an export's import compares with: one held export row's saying (an export row always names its chat and sender). */
export interface WhatsappExportSaying extends WhatsappSaying {
  chat: string;
  senderName: string;
}

/** The WhatsApp archive's writes and the reads its copier and export import compare with. */
export interface WhatsappArchive {
  /**
   * A bridge slice, already keyed by original event and ordered by Synapse stream: its versions and their messages'
   * details in one transaction. How many details were new.
   */
  appendBridge: (
    versions: readonly WhatsappExportMessage[],
    details: readonly Omit<MessageDetail, "stream">[]
  ) => number;
  lastBridgeRow: () => number;
  bridgeVersion: (
    chat: string,
    id: string
  ) =>
    | { at: string; fromMe: number; sender: string | null; stream: number }
    | undefined;
  bridgeCommit: (
    row: number,
    chat: string,
    id: string,
    seenAt: string
  ) => boolean;
  appendCalls: (
    calls: readonly WhatsappCallVersion[],
    isFull: boolean
  ) => number;
  appendDetails: (details: readonly MessageDetail[]) => number;
  appendExportMessages: (messages: readonly WhatsappExportMessage[]) => number;
  /** A routine pass adds a version unless it repeats its message's latest (#1928); an older store (`isFull`) fills gaps only. */
  appendMessages: (
    versions: readonly WhatsappMessageVersion[],
    isFull: boolean
  ) => number;
  /** The archive rowid of a message's first version (`message_details.stream`). */
  firstVersionStream: (chat: string | null, id: string) => number | undefined;
  hasCalls: () => boolean;
  /** Whether the bridge's edit of that instant is kept. */
  hasEdit: (chat: string, id: string, editedAt: string) => boolean;
  hasExportSaying: (message: WhatsappExportSaying, within: number) => boolean;
  /** Each copied (not exported) chat, under each name it has had, and its earliest message's instant. */
  nativeChats: () => {
    chat: string | null;
    chatName: string | null;
    first: string;
  }[];
  /** The copied chats holding these words from that side within `within` ms of then. */
  nativeChatsSaying: (
    message: { at: string; fromMe: number; text: string },
    within: number
  ) => (string | null)[];
  /** The earliest and newest copied (not exported) message's instant. */
  nativeSpan: () => { first?: string; last?: string };
}

/** Runs `use` on the WhatsApp archive in `dir`, closed after. */
export function withWhatsappArchive<T>(
  dir: string,
  use: (a: WhatsappArchive) => T
) {
  const db = openWhatsapp(dir);
  try {
    const first = db.query<{ stream: number | null }, [string | null, string]>(
      "select min(rowid) as stream from messages where chat is ? and id = ?"
    );
    return use({
      appendBridge: (versions, details) =>
        db.transaction(() => {
          insertRecords(
            db,
            `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
         values ($id, $chat, $chatName, $sender, $senderName, $fromMe, $at, $type, $text, $media, $seenAt)`,
            versions
          );
          return insertDetails(
            db,
            "id",
            details.flatMap((d) => {
              const stream = first.get(d.chat, d.key)?.stream;
              return typeof stream === "number" ? [{ ...d, stream }] : [];
            })
          );
        })(),
      lastBridgeRow: () =>
        db
          .query<{ n: number }, []>(
            "select coalesce(max(rowid),0) as n from messages"
          )
          .get()?.n ?? 0,
      bridgeVersion: (chat, id) =>
        db
          .query<
            {
              at: string;
              fromMe: number;
              sender: string | null;
              stream: number;
            },
            [string, string]
          >(
            "select rowid as stream, at, fromMe, sender from messages where chat is ? and id = ? order by rowid limit 1"
          )
          .get(chat, id) ?? undefined,
      bridgeCommit: (row, chat, id, seenAt) =>
        Boolean(
          db
            .query(
              "select 1 from messages where rowid = ? and chat = ? and id = ? and seenAt = ?"
            )
            .get(row, chat, id, seenAt)
        ),
      appendCalls: (calls, isFull) =>
        insertRecords(
          db,
          `with incoming (chat, id, details, seenAt) as (values ($chat, $id, $details, $seenAt))
           insert or ignore into phone_calls select * from incoming
           where not exists (select 1 from phone_calls c where c.chat is incoming.chat
             and c.id = incoming.id ${isFull ? "" : "and c.details = incoming.details"})`,
          calls
        ),
      appendDetails: (details) => insertDetails(db, "id", details),
      hasEdit: (chat, id, editedAt) =>
        Boolean(
          db
            .query(
              "select 1 from message_details where chat = ? and id = ? and editedAt = ?"
            )
            .get(chat, id, editedAt)
        ),
      appendExportMessages: (messages) =>
        insertRecords(
          db,
          `insert or ignore into messages
            (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
            select $id, $chat, $chatName, $sender, $senderName, $fromMe, $at, $type, $text, $media, $seenAt
            where not exists (select 1 from messages where chat = $chat and id = $id)`,
          messages
        ),
      appendMessages: (versions, isFull) =>
        insertRecords(
          db,
          `with incoming (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt, shared)
             as (values ($id, $chat, $chatName, $sender, $senderName, $fromMe, $at, $type, $text, $media, $seenAt, $shared))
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
          versions
        ),
      hasExportSaying: (m, within) => {
        const key = m.chatName?.trim().toLowerCase();
        if (!key) {
          return false;
        }
        const matches = db
          .query<
            Pick<WhatsappExportSaying, "chatName">,
            [string, number, string, string, string, string]
          >(`select chatName from messages
          where id like 'export:%' and chat != ? and fromMe = ? and senderName = ? and text = ?
          and at between ? and ?`)
          .iterate(
            m.chat,
            m.fromMe,
            m.senderName,
            m.text,
            new Date(Date.parse(m.at) - within).toISOString(),
            new Date(Date.parse(m.at) + within).toISOString()
          );
        let isHeld = false;
        // Drain the cached statement before reuse; each row is discarded immediately.
        for (const row of matches) {
          isHeld ||= row.chatName?.trim().toLowerCase() === key;
        }
        return isHeld;
      },
      firstVersionStream: (chat, id) =>
        first.get(chat, id)?.stream ?? undefined,
      hasCalls: () =>
        Boolean(db.query("select 1 from phone_calls limit 1").get()),
      nativeChats: () =>
        db
          .query<
            { chat: string | null; chatName: string | null; first: string },
            []
          >(
            "select chat, chatName, min(at) as first from messages where id not like 'export:%' group by chat, chatName"
          )
          .all(),
      nativeChatsSaying: (m, within) =>
        db
          .query<{ chat: string | null }, [string, string, number, string]>(
            "select chat from messages where at between ? and ? and fromMe = ? and text = ? and id not like 'export:%'"
          )
          .all(
            new Date(Date.parse(m.at) - within).toISOString(),
            new Date(Date.parse(m.at) + within).toISOString(),
            m.fromMe,
            m.text
          )
          .map((row) => row.chat),
      nativeSpan: () => {
        const span = db
          .query<{ first: string | null; last: string | null }, []>(
            "select min(at) as first, max(at) as last from messages where id not like 'export:%'"
          )
          .get();
        return {
          ...(span?.first ? { first: span.first } : {}),
          ...(span?.last ? { last: span.last } : {}),
        };
      },
    });
  } finally {
    db.close();
  }
}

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

/** One version of a bridged message as the archive keeps it (`id` its event number, `eventId` its message's). */
export interface BridgedVersion {
  at: string;
  chat: string;
  chatName: string | null;
  deleted: number;
  eventId: string;
  fromMe: number;
  id: number;
  seenAt: string;
  sender: string | null;
  senderName: string | null;
  text: string;
  type: string;
}

/** A bridged message's files row (`files` their JSON). */
export interface BridgedFiles {
  chat: string;
  eventId: string;
  files: string;
}

/** A chat reaction, or its removal (`removed` 1). */
export interface BridgedReaction {
  at: string;
  chat: string;
  eventId: string;
  fromMe: number;
  key: string;
  onEventId: string;
  removed: number;
  seenAt: string;
  sender: string;
}

/** A sticker, or its removal (`removed` 1); `file` its JSON. */
export interface BridgedSticker {
  alt: string | null;
  at: string;
  chat: string;
  eventId: string;
  file: string;
  fromMe: number;
  removed: number;
  seenAt: string;
  sender: string;
  stream: number;
}

/** The rows one bridged copy pass writes beside messages. */
export interface BridgedChatRows {
  details: MessageDetail[];
  reactions: BridgedReaction[];
  stickers: BridgedSticker[];
}

interface BridgedBatch {
  files: readonly BridgedFiles[];
  versions: readonly BridgedVersion[];
}

/** A bridged archive's writes, and the copier's cursor. */
export interface BridgedArchive {
  /** Chat rows alone, in one transaction (a backfill's): reactions and stickers by their unique keys, details deduped. */
  appendChatRows: (rows: BridgedChatRows) => number;
  /**
   * Adds message versions and their files: how many were new. Deduplicates against a message's current state (not all
   * earlier versions), so an `A -> B -> A` edit revert appends a new row, while a repeat of the current state or of a
   * deletion stays idempotent.
   */
  appendVersions: (batches: Iterable<BridgedBatch>) => number;
  /** One live pass, atomically: its versions, chat rows and the `copied` event number they reach. */
  commitPass: (
    pass: BridgedBatch & { chat: BridgedChatRows },
    lastStream: number | undefined,
    options?: { dedupeAcrossGenerations?: boolean }
  ) => { chatRows: number; messages: number };
  /** The homeserver event number the live copy reached. */
  copiedStream: () => number;
  /** The newest archived message timestamp in epoch ms (0 when the archive has no messages). */
  maxMessageAt: () => number;
}

/** Runs `use` on network `name`'s archive in `dir`, closed after. */
export function withBridgedArchive<T>(
  name: string,
  dir: string,
  use: (a: BridgedArchive) => T
) {
  const db = openBridged(name, dir);
  try {
    const latestVisible = db.prepare<
      { deleted: number; text: string },
      [string, string]
    >(
      `select text, deleted from messages
        where chat = ? and eventId = ? and (text <> '' or not deleted)
        order by rowid desc limit 1`
    );
    const hasDeleted = db.prepare<{ x: number }, [string, string]>(
      "select 1 as x from messages where chat = ? and eventId = ? and deleted = 1 limit 1"
    );
    const hasCrossGenMessage = db.prepare<
      { x: number },
      [string, number, string, number, string | null, string | null, string]
    >(
      `select 1 as x from messages
        where at = ? and fromMe = ? and text = ? and deleted = ?
          and sender is ? and chatName is ? and eventId <> ?
        limit 1`
    );
    const hasCrossGenFile = db.prepare<{ x: number }, [string, string]>(
      `select 1 as x from files f
         join messages m on m.chat = f.chat and m.eventId = f.eventId
        where m.at = ? and f.files = ?
        limit 1`
    );
    const isDuplicate = (v: BridgedVersion) =>
      v.deleted === 1 && v.text === ""
        ? Boolean(hasDeleted.get(v.chat, v.eventId))
        : (() => {
            const current = latestVisible.get(v.chat, v.eventId);
            return current?.text === v.text && current.deleted === v.deleted;
          })();
    const insertVersion = db.prepare<
      unknown,
      [Record<string, string | number | null>]
    >(
      `insert or ignore into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
       values ($id, $eventId, $chat, $chatName, $sender, $senderName, $fromMe, $at, $type, $text, $deleted, $seenAt)`
    );
    const insertFile = db.prepare<
      unknown,
      [Record<string, string | number | null>]
    >(
      "insert or ignore into files (chat, eventId, files) values ($chat, $eventId, $files)"
    );
    // Each version is compared after the ones before it in the batch landed: a repeat inside one pass adds nothing.
    const appendVersions: BridgedArchive["appendVersions"] = db.transaction(
      (batches: Iterable<BridgedBatch>): number => {
        let total = 0;
        for (const { files, versions } of batches) {
          let added = insertRecords(
            db,
            "insert or ignore into files (chat, eventId, files) values ($chat, $eventId, $files)",
            files
          );
          for (const v of versions) {
            if (!isDuplicate(v)) {
              added += insertVersion.run(boundOf(v)).changes;
            }
          }
          total += added;
        }
        return total;
      }
    );
    const appendChatRowsIn = (
      rows: BridgedChatRows,
      dedupeAcrossGenerations: boolean
    ) =>
      insertRecords(
        db,
        dedupeAcrossGenerations
          ? `with incoming (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
               as (values ($chat, $eventId, $onEventId, $sender, $fromMe, $key, $at, $removed, $seenAt))
             insert or ignore into reactions select * from incoming
              where not exists (select 1 from reactions r
                where r.at = incoming.at and r.sender is incoming.sender and r.fromMe = incoming.fromMe
                  and r.key = incoming.key and r.removed = incoming.removed)`
          : `insert or ignore into reactions (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
             values ($chat, $eventId, $onEventId, $sender, $fromMe, $key, $at, $removed, $seenAt)`,
        rows.reactions
      ) +
      insertRecords(
        db,
        dedupeAcrossGenerations
          ? `with incoming (chat, eventId, stream, sender, fromMe, at, alt, file, removed, seenAt)
               as (values ($chat, $eventId, $stream, $sender, $fromMe, $at, $alt, $file, $removed, $seenAt))
             insert or ignore into stickers select * from incoming
              where not exists (select 1 from stickers s
                where s.at = incoming.at and s.sender is incoming.sender and s.fromMe = incoming.fromMe
                  and s.file = incoming.file and s.removed = incoming.removed)`
          : `insert or ignore into stickers (chat, eventId, stream, sender, fromMe, at, alt, file, removed, seenAt)
             values ($chat, $eventId, $stream, $sender, $fromMe, $at, $alt, $file, $removed, $seenAt)`,
        rows.stickers
      ) +
      insertDetails(db, "eventId", rows.details);
    const appendChatRows: BridgedArchive["appendChatRows"] = (rows) =>
      db.transaction(() => appendChatRowsIn(rows, false))();
    return use({
      appendChatRows,
      appendVersions,
      commitPass: (pass, lastStream, options) =>
        db.transaction(() => {
          const dedupe = options?.dedupeAcrossGenerations === true;
          let messages = 0;
          let details = pass.chat.details;
          if (!dedupe) {
            messages = appendVersions([pass]);
          } else {
            const skippedEvents = new Set<string>();
            const insertedEvents = new Set<string>();
            const atByEvent = new Map<string, string>();
            for (const v of pass.versions) {
              const key = `${v.chat}\0${v.eventId}`;
              atByEvent.set(key, v.at);
              if (isDuplicate(v)) {
                continue;
              }
              if (
                hasCrossGenMessage.get(
                  v.at,
                  v.fromMe,
                  v.text,
                  v.deleted,
                  v.sender,
                  v.chatName,
                  v.eventId
                )
              ) {
                skippedEvents.add(key);
                continue;
              }
              const added = insertVersion.run(boundOf(v)).changes;
              if (added > 0) {
                insertedEvents.add(key);
                messages += added;
              }
            }
            for (const f of pass.files) {
              const key = `${f.chat}\0${f.eventId}`;
              if (skippedEvents.has(key) && !insertedEvents.has(key)) {
                continue;
              }
              const at = atByEvent.get(key);
              if (at !== undefined && hasCrossGenFile.get(at, f.files)) {
                continue;
              }
              messages += insertFile.run(boundOf(f)).changes;
            }
            details = pass.chat.details.filter((d) => {
              if (d.chat === null || d.editedAt !== null) {
                return true;
              }
              const key = `${d.chat}\0${d.key}`;
              return !(skippedEvents.has(key) && !insertedEvents.has(key));
            });
          }
          const chatRows = appendChatRowsIn({ ...pass.chat, details }, dedupe);
          if (lastStream !== undefined) {
            db.run("delete from copied");
            db.run("insert into copied values (?)", [lastStream]);
          }
          return { chatRows, messages };
        })(),
      copiedStream: () =>
        db
          .query<{ n: number | null }, []>(
            "select max(stream) as n from copied"
          )
          .get()?.n ?? 0,
      maxMessageAt: () => {
        const at = db
          .query<{ at: string | null }, []>(
            "select max(at) as at from messages"
          )
          .get()?.at;
        const ms =
          at === null || at === undefined ? Number.NaN : Date.parse(at);
        return Number.isFinite(ms) ? ms : 0;
      },
    });
  } finally {
    db.close();
  }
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

/** One Gmail message as the archive keeps it (`type` is always `text`, `deleted` 0). */
export interface GmailMessageRecord {
  account: string;
  at: string;
  bulk: number;
  chat: string;
  chatName: string;
  eventId: string;
  fromMe: number;
  id: string;
  recipients: string | null;
  seenAt: string;
  sender: string | null;
  senderName: string | null;
  text: string;
}

/** A message's attachments, JSON, beside its row. */
export interface GmailFilesRecord {
  chat: string;
  eventId: string;
  files: string;
}

/** The Gmail archive's reads a copy checks and its writes. */
export interface GmailArchive {
  /** Whether `account` holds the message `id`, live or as an export row. */
  has: (account: string, id: string) => boolean;
  /** Whether `account` finished a first pass before checkpoints existed: a cursor, or a non-export row. */
  hasCompletedPrior: (account: string) => boolean;
  /** Archived message ids (`gmail:<chat>/<id>`) stored for `account` matching any of Gmail's `eventIds`. */
  messageIdsForEvents: (
    account: string,
    eventIds: readonly string[]
  ) => string[];
  newestAt: (account: string) => string | undefined;
  readCursor: (account: string) => { done: number; page: string | null } | null;
  /** One message and its files in one immediate transaction: whether it was new. */
  save: (made: {
    files: readonly GmailFilesRecord[];
    message: GmailMessageRecord;
  }) => number;
  saveCursor: (account: string, page: string, done: number) => void;
}

/** Runs `use` on the Gmail archive in `dir`, closed once it settles. */
export async function withGmailArchive<T>(
  dir: string,
  use: (a: GmailArchive) => Promise<T>
) {
  const db = openGmail(dir);
  try {
    const isStored = db.prepare<{ x: number }, [string, string, string]>(
      "select 1 as x from messages where eventId in (?, ?) and account = ? limit 1"
    );
    const insertMessage = db.prepare<
      unknown,
      [Record<string, string | number | null>]
    >(
      `insert or ignore into messages
        (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt, account, bulk, recipients)
        values ($id, $eventId, $chat, $chatName, $sender, $senderName, $fromMe, $at, 'text', $text, 0, $seenAt, $account,
          $bulk, $recipients)`
    );
    const saveMessage = db.transaction(
      (made: Parameters<GmailArchive["save"]>[0]) => {
        const changed = insertMessage.run(boundOf(made.message)).changes;
        insertRecords(
          db,
          "insert or ignore into files (chat, eventId, files) values ($chat, $eventId, $files)",
          made.files
        );
        return changed;
      }
    );
    const one = (sql: string, account: string) =>
      Boolean(db.query<{ x: number }, [string]>(sql).get(account));
    return await use({
      has: (account, id) => Boolean(isStored.get(id, `export:${id}`, account)),
      hasCompletedPrior: (account) =>
        one("select 1 as x from cursors where account = ? limit 1", account) ||
        one(
          "select 1 as x from messages where account = ? and eventId not like 'export:%' limit 1",
          account
        ),
      messageIdsForEvents: (account, eventIds) => {
        if (eventIds.length === 0) {
          return [];
        }
        const wanted = JSON.stringify([
          ...eventIds,
          ...eventIds.map((id) => `export:${id}`),
        ]);
        return db
          .query<{ chat: string; id: string }, [string, string]>(
            `select distinct chat, id from messages
              where account = ?1 and eventId in (select value from json_each(?2))`
          )
          .all(account, wanted)
          .map((r) => `gmail:${r.chat}/${r.id}`);
      },
      newestAt: (account) =>
        db
          .query<{ at: string | null }, [string]>(
            "select max(at) as at from messages where account = ?"
          )
          .get(account)?.at ?? undefined,
      readCursor: (account) =>
        db
          .query<{ done: number; page: string | null }, [string]>(
            "select page, done from cursors where account = ?"
          )
          .get(account),
      save: (made) => saveMessage.immediate(made),
      saveCursor: (account, page, done) => {
        db.run(
          `insert into cursors (account, page, done) values (?, ?, ?)
            on conflict (account) do update set page = excluded.page, done = excluded.done`,
          [account, page, done]
        );
      },
    });
  } finally {
    db.close();
  }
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

// --- Screen words --------------------------------------------------------------------------------

/** The words of the owner's screen, beside Screen Time's records (the owner's yes of 23 Dec 2026). Never an `ARCHIVED` store's own `copies`: no unit is made of them. */
export const SCREEN_WORDS_SCHEMA = `create table if not exists screen_words (id integer primary key, at text not null,
    app text not null, appName text not null, title text not null, words text not null);
  create index if not exists screen_words_by_at on screen_words (at);
  create index if not exists screen_words_by_app_at on screen_words (app, at)`;

/** What one look at a window added: its app (bundle id and name), its title and the lines not kept before. */
export interface ScreenWords {
  app: string;
  appName: string;
  at: string;
  title: string;
  words: string;
}

/** The screen words' two operations: one app's rows since an instant, and a row added (returning its row id). */
export interface ScreenWordsArchive {
  append: (words: ScreenWords) => number;
  wordsSince: (
    app: string,
    since: string
  ) => Pick<ScreenWords, "title" | "words">[];
}

/**
 * Runs `work` on the screen words in `dir`, closed after. Its first use adds the table: a store that has none yet is
 * copied beside itself first (`screen-before-words-<when>.sqlite`), and its Screen Time rows are never touched.
 */
export function withScreenWordsArchive<T>(
  dir: string,
  work: (a: ScreenWordsArchive) => T
) {
  const path = archiveDb("screen", dir);
  const isThere = existsSync(path);
  const db = openScreen(dir);
  try {
    const hasTable = db
      .query("select 1 from sqlite_master where name = 'screen_words'")
      .get();
    if (hasTable === null) {
      if (isThere) {
        backUpDb(path, "screen-before-words-");
      }
      db.transaction(() => db.run(SCREEN_WORDS_SCHEMA)).immediate();
    } else if (
      db
        .query(
          "select 1 from sqlite_master where type = 'index' and name = 'screen_words_by_app_at'"
        )
        .get() === null
    ) {
      db.run(
        "create index if not exists screen_words_by_app_at on screen_words (app, at)"
      );
    }
    return work({
      append: (words) =>
        db.transaction(() =>
          Number(
            db
              .query(
                "insert into screen_words (at, app, appName, title, words) values ($at, $app, $appName, $title, $words)"
              )
              .run(boundOf(words)).lastInsertRowid
          )
        )(),
      wordsSince: (app, since) =>
        db
          .query<Pick<ScreenWords, "title" | "words">, [string, string]>(
            "select title, words from screen_words where at >= ? and app = ?"
          )
          .all(since, app),
    });
  } finally {
    db.close();
  }
}
