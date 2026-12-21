import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ARCHIVE_INDEXES,
  openBridged,
  openGmail,
  openNotes,
  openPhone,
  openScreen,
  openWhatsapp,
} from "./archive-store";

interface MasterRow {
  name: string;
  sql: string | null;
  tbl_name: string;
  type: string;
}

const masterOf = (db: Database) =>
  db
    .query<MasterRow, []>(
      "select type, name, tbl_name, sql from sqlite_master where sql is not null order by type, name"
    )
    .all()
    .map((r) => ({
      ...r,
      sql: r.sql?.replaceAll(/\s+/g, " ").trim() ?? null,
    }));

const schemaOf = (open: (dir: string) => Database) => {
  const dir = mkdtempSync(join(tmpdir(), "archive-schema-"));
  const db = open(dir);
  try {
    return masterOf(db);
  } finally {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  }
};

// Only this reconstructed view changes on opening the previous archive. Pin the exact SQL independently of the writer.
const WHATSAPP_DELETED_VIEW =
  "CREATE VIEW deleted as select m.*, d.seenAt as deletedSeenAt from messages m join messages d on d.chat is m.chat and d.type = 14 and (d.id = 'bridge-delete:' || m.id or (d.id not glob 'bridge-delete:*' and d.at = m.at and d.fromMe = m.fromMe)) where m.type <> 14 and (m.text <> '' or m.media <> '')";

test("capture-archive-schema-snapshot: every archive store keeps its exact sqlite_master schema", () => {
  expect(schemaOf(openWhatsapp)).toEqual([
    {
      name: "details_by_message",
      sql: "CREATE INDEX details_by_message on message_details (chat, id, stream)",
      tbl_name: "message_details",
      type: "index",
    },
    {
      name: "messages_by_at",
      sql: "CREATE INDEX messages_by_at on messages (at)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_by_chat_at",
      sql: "CREATE INDEX messages_by_chat_at on messages (chat, at)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_by_id",
      sql: "CREATE INDEX messages_by_id on messages (chat, id)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "message_details",
      sql: "CREATE TABLE message_details ( chat text, id text not null, stream integer not null, editedAt text, replyTo text, kind text, preview text, thumbnail text, seenAt text not null)",
      tbl_name: "message_details",
      type: "table",
    },
    {
      name: "messages",
      sql: "CREATE TABLE messages ( id text not null, chat text, chatName text, sender text, senderName text, fromMe integer, at text not null, type integer not null, text text not null, media text not null, seenAt text not null)",
      tbl_name: "messages",
      type: "table",
    },
    {
      name: "phone_calls",
      sql: "CREATE TABLE phone_calls (chat text, id text not null, details blob not null, seenAt text not null, unique (chat, id, details))",
      tbl_name: "phone_calls",
      type: "table",
    },
    {
      name: "deleted",
      sql: WHATSAPP_DELETED_VIEW,
      tbl_name: "deleted",
      type: "view",
    },
  ]);

  expect(schemaOf((dir) => openBridged("line", dir))).toEqual([
    {
      name: "details_by_message",
      sql: "CREATE INDEX details_by_message on message_details (chat, eventId, stream)",
      tbl_name: "message_details",
      type: "index",
    },
    {
      name: "messages_by_at",
      sql: "CREATE INDEX messages_by_at on messages (at)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_by_chat_at",
      sql: "CREATE INDEX messages_by_chat_at on messages (chat, at)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_by_event",
      sql: "CREATE INDEX messages_by_event on messages (chat, eventId)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "reactions_by_at",
      sql: "CREATE INDEX reactions_by_at on reactions (at)",
      tbl_name: "reactions",
      type: "index",
    },
    {
      name: "reactions_on",
      sql: "CREATE INDEX reactions_on on reactions (chat, onEventId)",
      tbl_name: "reactions",
      type: "index",
    },
    {
      name: "stickers_by_chat_at",
      sql: "CREATE INDEX stickers_by_chat_at on stickers (chat, at)",
      tbl_name: "stickers",
      type: "index",
    },
    {
      name: "copied",
      sql: "CREATE TABLE copied (stream integer not null)",
      tbl_name: "copied",
      type: "table",
    },
    {
      name: "cutover",
      sql: "CREATE TABLE cutover (at text not null)",
      tbl_name: "cutover",
      type: "table",
    },
    {
      name: "files",
      sql: "CREATE TABLE files (chat text not null, eventId text not null, files text not null, unique (chat, eventId, files))",
      tbl_name: "files",
      type: "table",
    },
    {
      name: "message_details",
      sql: "CREATE TABLE message_details ( chat text, eventId text not null, stream integer not null, editedAt text, replyTo text, kind text, preview text, thumbnail text, seenAt text not null)",
      tbl_name: "message_details",
      type: "table",
    },
    {
      name: "messages",
      sql: "CREATE TABLE messages ( id integer not null, eventId text not null, chat text not null, chatName text, sender text, senderName text, fromMe integer not null, at text not null, type text not null, text text not null, deleted integer not null, seenAt text not null)",
      tbl_name: "messages",
      type: "table",
    },
    {
      name: "reactions",
      sql: "CREATE TABLE reactions ( chat text not null, eventId text not null, onEventId text not null, sender text not null, fromMe integer not null, key text not null, at text not null, removed integer not null default 0, seenAt text not null, unique (chat, eventId, removed))",
      tbl_name: "reactions",
      type: "table",
    },
    {
      name: "stickers",
      sql: "CREATE TABLE stickers ( chat text not null, eventId text not null, stream integer not null, sender text not null, fromMe integer not null, at text not null, alt text, file text not null, removed integer not null default 0, seenAt text not null, unique (chat, eventId, removed))",
      tbl_name: "stickers",
      type: "table",
    },
    {
      name: "deleted",
      sql: "CREATE VIEW deleted as select m.*, d.seenAt as deletedSeenAt from messages m join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1 where m.deleted = 0 and (m.text <> '' or exists (select 1 from files f where f.chat = m.chat and f.eventId = m.eventId))",
      tbl_name: "deleted",
      type: "view",
    },
  ]);

  expect(schemaOf(openGmail)).toEqual([
    {
      name: "messages_at",
      sql: "CREATE INDEX messages_at on messages (at)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_by_chat_at",
      sql: "CREATE INDEX messages_by_chat_at on messages (chat, at)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_by_event",
      sql: "CREATE INDEX messages_by_event on messages (chat, eventId)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_event",
      sql: "CREATE INDEX messages_event on messages (eventId)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "messages_id",
      sql: "CREATE INDEX messages_id on messages (id)",
      tbl_name: "messages",
      type: "index",
    },
    {
      name: "cursors",
      sql: "CREATE TABLE cursors (account text primary key, page text, done integer not null)",
      tbl_name: "cursors",
      type: "table",
    },
    {
      name: "files",
      sql: "CREATE TABLE files (chat text not null, eventId text not null, files text not null, unique (chat, eventId, files))",
      tbl_name: "files",
      type: "table",
    },
    {
      name: "messages",
      sql: "CREATE TABLE messages ( id integer not null, eventId text not null, chat text not null, chatName text, account text not null, bulk integer not null default 0, recipients text, sender text, senderName text, fromMe integer not null, at text not null, type text not null, text text not null, deleted integer not null, seenAt text not null)",
      tbl_name: "messages",
      type: "table",
    },
    {
      name: "deleted",
      sql: "CREATE VIEW deleted as select m.*, d.seenAt as deletedSeenAt from messages m join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1 where m.deleted = 0 and (m.text <> '' or exists (select 1 from files f where f.chat = m.chat and f.eventId = m.eventId))",
      tbl_name: "deleted",
      type: "view",
    },
  ]);

  expect(schemaOf(openNotes)).toEqual([
    {
      name: "versionsByNote",
      sql: "CREATE INDEX versionsByNote on versions (note)",
      tbl_name: "versions",
      type: "index",
    },
    {
      name: "versions_by_at",
      sql: "CREATE INDEX versions_by_at on versions (at)",
      tbl_name: "versions",
      type: "index",
    },
    {
      name: "versions_by_seenAt",
      sql: "CREATE INDEX versions_by_seenAt on versions (seenAt)",
      tbl_name: "versions",
      type: "index",
    },
    {
      name: "versions",
      sql: "CREATE TABLE versions ( note text not null, title text, folder text, shared integer not null, at text not null, text text not null, files text not null, deleted integer not null, seenAt text not null)",
      tbl_name: "versions",
      type: "table",
    },
    {
      name: "deleted",
      sql: "CREATE VIEW deleted as select v.*, v.title as chatName, null as senderName, d.seenAt as deletedSeenAt from versions v join versions d on d.note = v.note and d.deleted = 1 where v.rowid = (select max(rowid) from versions x where x.note = v.note and x.rowid < d.rowid) and v.deleted = 0",
      tbl_name: "deleted",
      type: "view",
    },
  ]);

  expect(schemaOf(openPhone)).toEqual([
    {
      name: "calls_by_at",
      sql: "CREATE INDEX calls_by_at on calls (at)",
      tbl_name: "calls",
      type: "index",
    },
    {
      name: "calls_id",
      sql: "CREATE INDEX calls_id on calls (id)",
      tbl_name: "calls",
      type: "index",
    },
    {
      name: "calls",
      sql: "CREATE TABLE calls ( id text not null, at text not null, payload text not null, seenAt text not null)",
      tbl_name: "calls",
      type: "table",
    },
  ]);

  expect(schemaOf(openScreen)).toEqual([
    {
      name: "events_by_at",
      sql: "CREATE INDEX events_by_at on events (at)",
      tbl_name: "events",
      type: "index",
    },
    {
      name: "events",
      sql: "CREATE TABLE events (device text not null, stream text not null, at text not null, starting integer not null, bundle text not null, domain text not null, visit text not null, seenAt text not null, unique (device, stream, at, bundle, domain, starting))",
      tbl_name: "events",
      type: "table",
    },
  ]);
});

const MAIN_MATRIX_ARCHIVE = (extra: string) => `
  create table if not exists messages (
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

const MAIN_MESSAGE_DETAILS = (key: "id" | "eventId") => `
  create table if not exists message_details (
    chat text, ${key} text not null, stream integer not null, editedAt text, replyTo text,
    kind text, preview text, thumbnail text, seenAt text not null);
  create index if not exists details_by_message on message_details (chat, ${key}, stream)`;

const MAIN_SCHEMAS: {
  file: string;
  /** The A1 index statements its opener adds to a store made before them (none for Gmail: `messages_at` exists). */
  indexes: string;
  mainSql: string;
  open: (dir: string) => Database;
}[] = [
  {
    file: "whatsapp.sqlite",
    indexes: ARCHIVE_INDEXES.whatsapp,
    mainSql: `create table if not exists messages (
        id text not null, chat text, chatName text, sender text, senderName text, fromMe integer,
        at text not null, type integer not null, text text not null, media text not null, seenAt text not null);
      create index if not exists messages_by_id on messages (chat, id);
      create index if not exists messages_by_chat_at on messages (chat, at);
      ${MAIN_MESSAGE_DETAILS("id")};
      drop view if exists deleted;
      create view deleted as
        select m.*, d.seenAt as deletedSeenAt from messages m
          join messages d on d.chat is m.chat and d.at = m.at and d.fromMe = m.fromMe and d.type = 14
         where m.type <> 14 and (m.text <> '' or m.media <> '');
      create table if not exists phone_calls (chat text, id text not null, details blob not null, seenAt text not null,
        unique (chat, id, details))`,
    open: openWhatsapp,
  },
  {
    file: "line.sqlite",
    indexes: ARCHIVE_INDEXES.bridged,
    mainSql: `${MAIN_MATRIX_ARCHIVE("")};
      create table if not exists reactions (
        chat text not null, eventId text not null, onEventId text not null, sender text not null,
        fromMe integer not null, key text not null, at text not null, removed integer not null default 0,
        seenAt text not null, unique (chat, eventId, removed));
      create index if not exists reactions_on on reactions (chat, onEventId);
      create index if not exists reactions_by_at on reactions (at);
      create table if not exists stickers (
        chat text not null, eventId text not null, stream integer not null, sender text not null,
        fromMe integer not null, at text not null, alt text, file text not null, removed integer not null default 0,
        seenAt text not null, unique (chat, eventId, removed));
      create index if not exists stickers_by_chat_at on stickers (chat, at);
      ${MAIN_MESSAGE_DETAILS("eventId")};
      create table if not exists copied (stream integer not null);
      create table if not exists cutover (at text not null)`,
    open: (dir) => openBridged("line", dir),
  },
  {
    file: "gmail.sqlite",
    indexes: "",
    mainSql: `${MAIN_MATRIX_ARCHIVE("account text not null, bulk integer not null default 0, recipients text,")};
      create table if not exists cursors (account text primary key, page text, done integer not null);
      create index if not exists messages_event on messages (eventId);
      create index if not exists messages_at on messages (at);
      create index if not exists messages_id on messages (id)`,
    open: openGmail,
  },
  {
    file: "notes.sqlite",
    indexes: ARCHIVE_INDEXES.notes,
    mainSql: `create table if not exists versions (
        note text not null, title text, folder text, shared integer not null, at text not null,
        text text not null, files text not null, deleted integer not null, seenAt text not null);
      create index if not exists versionsByNote on versions (note);
      drop view if exists deleted;
      create view deleted as
        select v.*, v.title as chatName, null as senderName, d.seenAt as deletedSeenAt
          from versions v join versions d on d.note = v.note and d.deleted = 1
         where v.rowid = (select max(rowid) from versions x where x.note = v.note and x.rowid < d.rowid) and v.deleted = 0`,
    open: openNotes,
  },
  {
    file: "phone.sqlite",
    indexes: ARCHIVE_INDEXES.phone,
    mainSql: `create table if not exists calls (
        id text not null, at text not null, payload text not null, seenAt text not null);
      create index if not exists calls_id on calls (id)`,
    open: openPhone,
  },
  {
    file: "screen.sqlite",
    indexes: ARCHIVE_INDEXES.screen,
    mainSql: `create table if not exists events (device text not null, stream text not null, at text not null,
        starting integer not null, bundle text not null, domain text not null, visit text not null, seenAt text not null,
        unique (device, stream, at, bundle, domain, starting))`,
    open: openScreen,
  },
];

test("capture-archive-opener-no-live-ddl-drift: opening an existing archive adds only its A1 indexes and refreshes the exact WhatsApp deletion view", () => {
  for (const { file, indexes, mainSql, open } of MAIN_SCHEMAS) {
    const dir = mkdtempSync(join(tmpdir(), "archive-no-drift-"));
    try {
      const seed = new Database(join(dir, file));
      seed.run(mainSql);
      const before = masterOf(seed);
      seed.close();

      const reopened = open(dir);
      const after = masterOf(reopened);
      reopened.close();

      const isBefore = new Set(before.map((r) => `${r.type} ${r.name}`));
      const added = after.filter((r) => !isBefore.has(`${r.type} ${r.name}`));
      const named = [
        ...indexes.matchAll(/create index if not exists (\w+)/g),
      ].map((m) => m[1]);
      expect(
        after.filter((r) => isBefore.has(`${r.type} ${r.name}`)),
        file
      ).toEqual(
        before.map((row) =>
          file === "whatsapp.sqlite" &&
          row.type === "view" &&
          row.name === "deleted"
            ? { ...row, sql: WHATSAPP_DELETED_VIEW }
            : row
        )
      );
      expect(added.map((r) => `${r.type} ${r.name}`).sort(), file).toEqual(
        named.map((n) => `index ${n}`).sort()
      );
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  }
});
