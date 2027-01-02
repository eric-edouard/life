import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";

import { openWritable } from "../../core/sqlite";
import { archiveDb } from "./archived";

// Shared archive persistence primitives: opener, named-binding inserts, and cross-store schema builders/indexes.

type ArchiveDb = Database;

/** An archive store in `dir`, its tables created and its `deleted` view made again by `schema`. */
export function openArchive(dir: string, name: string, schema: string) {
  mkdirSync(dir, { recursive: true });
  const db = openWritable(archiveDb(name, dir));
  // One transaction: its `drop view` and `create view` never show a reader a store with no `deleted` view.
  db.transaction(() => db.run(schema)).immediate();
  return db;
}

/** A record's fields as named bindings (`$field`). */
export const boundOf = (record: object) =>
  Object.fromEntries(
    Object.entries(record).map(([k, v]) => [`$${k}`, v])
  ) as Record<string, string | number | null>;

/** Inserts each record, bound by name (`$field`), in one transaction; how many were new. */
export function insertRecords(
  db: ArchiveDb,
  sql: string,
  records: readonly object[]
) {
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
export function insertDetails(
  db: ArchiveDb,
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
