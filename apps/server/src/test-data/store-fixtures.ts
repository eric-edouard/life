import "./only-in-tests";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";

import { clock, DAY, MIN } from "../core/clock";
import { setSettings, settings } from "../core/settings";
import { toAppleNs } from "../sources/imessage/imessage";
import { toAppleS } from "../sources/shared/normalize";
import { copyWhatsappHistorySlice } from "../sources/whatsapp/whatsapp-copy";
import { readWhatsappLidPhones } from "../sources/whatsapp/whatsapp-lids";
import { openStore } from "../voice-server/voice-store";
import { voiceDbOf } from "./voice-store-test-db";

// Small stores to test the readers against: the voice server's change feed, and the Mac apps' databases the archive copies.

const tmp = (prefix: string) => mkdtempSync(join(tmpdir(), prefix));

/** An empty voice store in a fresh folder. */
export const voiceStore = () => {
  const store = openStore(tmp("life-voice-"));
  // Reader fixtures represent an already caught-up feed; refold tests use openStore directly.
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  return store;
};

/** A page of the voice server's change feed. */
export const pageFixture = (over: Record<string, unknown> = {}) => ({
  conversations: [],
  cursor: "1",
  jobs: [],
  more: false,
  removed: [],
  turns: [],
  ...over,
});

export const conversation = (
  id: string,
  over: Record<string, unknown> = {}
) => ({
  endAt: "2026-10-14T10:10:00.000Z",
  id,
  kind: "conversation",
  retired: null,
  startAt: "2026-10-14T10:00:00.000Z",
  state: "transcribed",
  ...over,
});

export const turnFixture = (
  turnIndex: number,
  startAt: string,
  personId: string | null,
  personName: string | null,
  conversationId: string | null = "c1",
  isOwner = false,
  basis: "owner" | "recognized" | null = null
) => ({
  conversationId,
  endAt: startAt,
  jobId: "job-1",
  speaker: {
    basis,
    isNoOne: false,
    isOwner,
    label: null,
    personId,
    personName,
  },
  startAt,
  turnIndex,
});

/** WhatsApp's own store (one chat, `120@g.us` "Team", one group member `777@lid`) and the archive folder beside it. */
export function whatsappFixture() {
  const source = tmp("wa-");
  const dir = tmp("archive-");
  const wa = new Database(join(source, "ChatStorage.sqlite"));
  wa.run(`create table ZWAMESSAGE (Z_PK integer, ZSTANZAID text, ZMESSAGETYPE integer, ZISFROMME integer,
    ZMESSAGEDATE real, ZTEXT text, ZMEDIAITEM integer, ZCHATSESSION integer, ZGROUPMEMBER integer,
    ZFROMJID text, ZPUSHNAME text)`);
  wa.run(
    "create table ZWACHATSESSION (Z_PK integer, ZCONTACTJID text, ZPARTNERNAME text)"
  );
  wa.run(
    "create table ZWAMEDIAITEM (Z_PK integer, ZMEDIALOCALPATH text, ZMETADATA blob, ZTITLE text, ZMEDIAURL text)"
  );
  wa.run(
    "create table ZWAGROUPMEMBER (Z_PK integer, ZMEMBERJID text, ZCONTACTNAME text)"
  );
  wa.run(
    "insert into ZWACHATSESSION values (1, '120@g.us', '\u202ATeam\u202C')"
  );
  wa.run("insert into ZWAGROUPMEMBER values (1, '777@lid', null)");
  const contacts = new Database(join(source, "ContactsV2.sqlite"));
  contacts.run(
    "create table ZWAADDRESSBOOKCONTACT (ZLID text, ZPHONENUMBER text)"
  );
  contacts.run(
    "insert into ZWAADDRESSBOOKCONTACT values ('777@lid', '+66 60 000 0001')"
  );
  contacts.close();
  const now = clock().getTime();
  /** A message `agoS` seconds before `now`, with a file in WhatsApp's store at `media` (under Message/). */
  const add = (
    pk: number,
    id: string,
    type: number,
    text: string | null,
    agoS = 60,
    media?: string
  ) => {
    if (media !== undefined && media !== "") {
      mkdirSync(join(source, "Message", dirname(media)), { recursive: true });
      writeFileSync(join(source, "Message", media), "bytes");
      wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMEDIALOCALPATH) values (?, ?)", [
        pk,
        media,
      ]);
    }
    wa.run(
      "insert into ZWAMESSAGE values (?, ?, ?, 0, ?, ?, ?, 1, 1, '120@g.us', null)",
      [
        pk,
        id,
        type,
        toAppleS(now) - agoS,
        text,
        media !== undefined && media !== "" ? pk : null,
      ]
    );
  };
  return { add, dir, now, source, wa };
}

/** Copies a made-up `whatsappFixture` into `archive` via the active Desktop history slicer. */
export const copyWhatsappFixture = (
  f: Pick<ReturnType<typeof whatsappFixture>, "dir" | "now" | "source" | "wa">,
  archive = f.dir,
  bridges = join(f.source, "no-bridges")
) =>
  copyWhatsappHistorySlice(
    {
      dir: archive,
      phones: readWhatsappLidPhones(bridges, f.source),
      slice: 2000,
      source: f.source,
      whatsapp: f.wa,
    },
    { afterPk: 0, before: f.now + 365 * DAY }
  );

const varint = (n: number): number[] =>
  n < 128 ? [n] : [(n % 128) + 128, ...varint(Math.floor(n / 128))];

/** A protobuf message of `[field, number | string | bytes]` pairs. */
export const proto = (
  ...fields: (readonly [number, number | string | Uint8Array])[]
) =>
  Uint8Array.from(
    fields.flatMap(([n, v]) => {
      if (typeof v === "number") {
        return [...varint(n * 8), ...varint(v)];
      }
      const bytes = typeof v === "string" ? new TextEncoder().encode(v) : v;
      return [...varint(n * 8 + 2), ...varint(bytes.length), ...bytes];
    })
  );

/** An attribute run of a note body: `length` UTF-16 units, a checklist item (done or not), or an attachment. */
export const runFixture = (
  length: number,
  { attachment, done }: { attachment?: string; done?: number } = {}
) =>
  proto(
    [1, length],
    ...(done === undefined
      ? []
      : ([[2, proto([1, 103], [5, proto([1, "uuid"], [2, done])])]] as const)),
    ...(attachment !== undefined && attachment !== ""
      ? ([[12, proto([1, attachment])]] as const)
      : [])
  );

/** A note body as Notes stores it: gzip (zlib before 2019) of document (2) → note (3) → text (2) and runs (5). */
export const noteData = (
  text: string,
  runs: Uint8Array[] = [],
  zip: (data: Uint8Array) => Uint8Array = gzipSync
) =>
  zip(
    proto([
      2,
      proto([3, proto([2, text], ...runs.map((r) => [5, r] as const))]),
    ])
  );

/**
 * Apple Notes' store (folders Notes and Recently Deleted, one account) and the archive folder beside it. `save` writes
 * note `N<pk>`, edited `agoS` seconds before `now`.
 */
export function notesFixture() {
  const source = tmp("notes-");
  const dir = tmp("archive-");
  const db = new Database(join(source, "NoteStore.sqlite"));
  db.run("create table Z_PRIMARYKEY (Z_ENT integer, Z_NAME text)");
  db.run(
    "insert into Z_PRIMARYKEY values (5, 'ICAttachment'), (11, 'ICMedia'), (12, 'ICNote'), (14, 'ICAccount'), (15, 'ICFolder')"
  );
  db.run(`create table ZICCLOUDSYNCINGOBJECT (Z_PK integer primary key, Z_ENT integer, ZIDENTIFIER text, ZTITLE1 text,
    ZTITLE2 text, ZFOLDER integer, ZFOLDERTYPE integer, ZSERVERSHAREDATA blob, ZMODIFICATIONDATE1 real,
    ZMARKEDFORDELETION integer, ZISPASSWORDPROTECTED integer, ZNEEDSINITIALFETCHFROMCLOUD integer, ZTYPEUTI text,
    ZFILENAME text, ZGENERATION1 text, ZMEDIA integer, ZACCOUNT6 integer, ZPARENTATTACHMENT integer,
    ZOCRSUMMARY text, ZSUMMARY text)`);
  db.run("create table ZICNOTEDATA (ZNOTE integer, ZDATA blob)");
  db.run(`insert into ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZTITLE2, ZFOLDERTYPE) values
    (101, 15, 'F1', 'Notes', 0), (102, 15, 'F2', 'Recently Deleted', 1), (103, 14, 'ACC', null, null)`);
  const now = clock().getTime();
  const save = (
    pk: number,
    data: Uint8Array | null,
    {
      agoS = 600,
      binned = false,
      locked = 0,
      shared = false,
    }: {
      agoS?: number;
      binned?: boolean;
      locked?: number;
      shared?: boolean;
    } = {}
  ) => {
    db.run(
      `insert or replace into ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZTITLE1, ZFOLDER, ZSERVERSHAREDATA,
         ZMODIFICATIONDATE1, ZMARKEDFORDELETION, ZISPASSWORDPROTECTED, ZNEEDSINITIALFETCHFROMCLOUD)
       values (?, 12, ?, ?, ?, ?, ?, 0, ?, 0)`,
      [
        ...[
          pk,
          `N${pk}`,
          `Note ${pk}`,
          binned ? 102 : 101,
          shared ? "share" : null,
        ],
        ...[toAppleS(now) - agoS, locked],
      ]
    );
    db.run("delete from ZICNOTEDATA where ZNOTE = ?", [pk]);
    db.run("insert into ZICNOTEDATA values (?, ?)", [pk, data]);
  };
  return { db, dir, now, save, source };
}

/**
 * chat.db with one message from +33611111111 a minute ago, and the files it carries: `path` is where Messages keeps
 * one (`~/` for the home folder), none when it was never downloaded.
 */
export function imessageFixture(
  text: string | null = "salut",
  files: { mime: string | null; name: string; path: string | null }[] = []
) {
  const path = join(tmp("imessage-"), "chat.db");
  const db = new Database(path);
  db.run(`create table message (ROWID integer primary key, guid text unique, date integer, is_from_me integer, text text,
    attributedBody blob, handle_id integer, item_type integer, associated_message_type integer default 0,
    thread_originator_guid text, date_edited integer, date_retracted integer, message_summary_info blob,
    is_audio_message integer, balloon_bundle_id text, payload_data blob, date_read integer, date_delivered integer,
    is_delivered integer, is_read integer)`);
  db.run("create table handle (ROWID integer primary key, id text)");
  db.run(
    "create table chat (ROWID integer primary key, chat_identifier text, display_name text, is_archived integer, last_read_message_timestamp integer)"
  );
  db.run(
    "create table chat_message_join (chat_id integer, message_id integer, message_date integer)"
  );
  db.run("create table chat_handle_join (chat_id integer, handle_id integer)");
  db.run(`create table attachment (ROWID integer primary key, guid text, filename text, mime_type text,
    transfer_name text, hide_attachment integer, total_bytes integer, is_sticker integer, ck_sync_state integer)`);
  db.run(
    "create table message_attachment_join (message_id integer, attachment_id integer)"
  );
  db.run("insert into handle values (1, '+33611111111')");
  // Messages leaves a 1:1 chat's name empty.
  db.run(
    "insert into chat (ROWID, chat_identifier, display_name) values (1, '+33611111111', '')"
  );
  db.run(
    "insert into message (ROWID, guid, date, is_from_me, text, attributedBody, handle_id, item_type, associated_message_type) values (1, 'g1', ?, 0, ?, null, 1, 0, 0)",
    [toAppleNs(new Date(clock().getTime() - MIN)), text]
  );
  db.run("insert into chat_message_join (chat_id, message_id) values (1, 1)");
  for (const [i, f] of files.entries()) {
    db.run(
      "insert into attachment (ROWID, guid, filename, mime_type, transfer_name, hide_attachment) values (?, ?, ?, ?, ?, 0)",
      [i + 1, `at_${i}`, f.path, f.mime, f.name]
    );
    db.run("insert into message_attachment_join values (1, ?)", [i + 1]);
  }
  // A link preview: never a file of the message.
  db.run(
    "insert into attachment (ROWID, guid, filename, mime_type, transfer_name, hide_attachment) values (99, 'preview', null, null, 'x.pluginPayloadAttachment', 1)"
  );
  db.run("insert into message_attachment_join values (1, 99)");
  return path;
}

/**
 * A stand-in for the voice server's REST API: `routes` map a path to what it answers (given the body sent). The `voice.url`
 * setting and VOICE_TOKEN point at it until `close`. `seen` records each request.
 */
export function voiceServer(
  routes: Record<string, (body: unknown, query: URLSearchParams) => unknown>
) {
  const seen: { auth: string | null; body: unknown; path: string }[] = [];
  const server = Bun.serve({
    async fetch(req) {
      const { pathname: path, searchParams } = new URL(req.url);
      const body: unknown = req.body ? await req.json() : undefined;
      seen.push({ auth: req.headers.get("authorization"), body, path });
      // A route that gives nothing is the voice server's 404.
      const out = await routes[path]?.(body, searchParams);
      return out === null || out === undefined
        ? new Response("", { status: 404 })
        : Response.json(out);
    },
    port: 0,
  });
  const [token, voice] = [process.env.VOICE_TOKEN, settings().voice];
  setSettings({ voice: { ...voice, url: `http://localhost:${server.port}` } });
  process.env.VOICE_TOKEN = "test-token";
  return {
    close() {
      void server.stop(true);
      setSettings({ voice: voice ?? null });
      if (token === undefined) {
        delete process.env.VOICE_TOKEN;
      } else {
        process.env.VOICE_TOKEN = token;
      }
    },
    seen,
  };
}

/** A made-up claude.ai export in its published shape (chat_messages). */
export const claudeExport = [
  {
    chat_messages: [
      {
        content: [
          { text: "My sister Ada moves to Lyon in May.", type: "text" },
        ],
        created_at: "2026-03-02T09:15:00.000Z",
        sender: "human",
        text: "My sister Ada moves to Lyon in May.",
        uuid: "m1",
      },
      {
        created_at: "2026-03-02T09:15:05.000Z",
        sender: "assistant",
        text: "That sounds like a big change.",
        uuid: "m2",
      },
      {
        content: [{ text: "Help me plan her farewell dinner.", type: "text" }],
        created_at: "2026-03-02T09:20:00.000Z",
        sender: "human",
        text: "",
        uuid: "m3",
      },
    ],
    created_at: "2026-03-02T09:15:00.000Z",
    name: "Ada's move",
    uuid: "c1",
  },
  {
    chat_messages: [
      {
        created_at: "2026-03-03T10:00:00.000Z",
        sender: "human",
        text: "Why does this fail?\n```ts\nthrow new Error()\n```",
        uuid: "m4",
      },
    ],
    name: "A bug",
    uuid: "c2",
  },
];

/** Synthetic imessage-chats schema shared by reader and query-plan tests. */
export const IMESSAGE_STORE_SCHEMA = `create table message (ROWID integer primary key, guid text unique, date integer, is_from_me integer default 0,
      text text, attributedBody blob, handle_id integer default 1, item_type integer default 0,
      associated_message_type integer default 0, associated_message_guid text, associated_message_emoji text,
      thread_originator_guid text, date_edited integer default 0, date_retracted integer default 0,
      message_summary_info blob, is_audio_message integer default 0, balloon_bundle_id text, payload_data blob,
      date_read integer default 0, date_delivered integer default 0, is_delivered integer default 0,
      is_read integer default 1);
    -- Apple's own index on the reaction target, as in a real chat.db.
    create index message_idx_associated_message2 on message(associated_message_guid) where associated_message_guid is not null;
    -- Apple's own date indexes (macOS 27 chat.db, sqlite_master rows only).
    create index message_idx_date on message(date);
    create index message_idx_handle on message(handle_id, date);
    create table handle (ROWID integer primary key, id text);
    create index handle_idx_id on handle(id, rowid);
    create table chat (ROWID integer primary key, chat_identifier text, display_name text, is_archived integer default 0,
      last_read_message_timestamp integer default 0);
    create table chat_message_join (chat_id integer, message_id integer, message_date integer);
    create index chat_message_join_idx_message_id_only on chat_message_join(message_id);
    create index chat_message_join_idx_message_date_id_chat_id on chat_message_join(chat_id, message_date, message_id);
    create index chat_message_join_idx_message_date_and_id on chat_message_join(message_date, message_id);
    create table chat_handle_join (chat_id integer, handle_id integer);
    create table attachment (ROWID integer primary key, guid text, filename text, mime_type text, transfer_name text,
      total_bytes integer, is_sticker integer default 0, hide_attachment integer default 0,
      ck_sync_state integer default 0);
    create table message_attachment_join (message_id integer, attachment_id integer);
    create index message_attachment_join_idx_message_id on message_attachment_join(message_id);
`;

/** Synthetic mail schema shared by reader and query-plan tests. */
export const MAIL_STORE_SCHEMA = `create table messages (ROWID integer primary key, global_message_id integer, sender integer,
            subject_prefix text, subject integer, date_received integer, mailbox integer,
            deleted integer default 0, conversation_id integer default 0,
            list_id_hash integer default 0, unsubscribe_type integer);
-- Apple's own date indexes (macOS 27 Envelope Index, sqlite_master rows only).
create index messages_date_received_index on messages(date_received);
create index messages_deleted_date_received_index on messages(deleted, date_received);
create index messages_mailbox_date_received_index on messages(mailbox, date_received);
create table subjects (ROWID integer primary key, subject text);
create table addresses (ROWID integer primary key, address text, comment text);
create table mailboxes (ROWID integer primary key, url text);
create table labels (message_id integer, mailbox_id integer, primary key (message_id, mailbox_id)) without rowid;
create index labels_mailbox_id_index on labels(mailbox_id);
create table recipients (ROWID integer primary key, message integer, address integer, type integer, position integer);
create index recipients_message_position_type_address_index on recipients(message, position, type, address);
create index recipients_address_index on recipients(address);
create table message_global_data (ROWID integer primary key, message_id_header text, model_category integer);`;

/** Synthetic photos schema shared by reader and query-plan tests. */
export const PHOTOS_STORE_SCHEMA = `create table ZASSET (Z_PK integer primary key, ZUUID text, ZDATECREATED real, ZKIND integer, ZFAVORITE integer,
    ZLATITUDE real, ZLONGITUDE real, ZMOMENT integer, ZTRASHEDSTATE integer, ZHIDDEN integer,
    ZISDETECTEDSCREENSHOT integer, ZVISIBILITYSTATE integer, ZDIRECTORY text, ZFILENAME text,
    ZCLOUDASSETGUID text, ZWIDTH integer, ZHEIGHT integer);
-- Apple's own date index (macOS 27 Photos.sqlite, sqlite_master rows only).
create index Z_Asset_byDateCreatedIndex on ZASSET (ZDATECREATED collate binary asc);
create table ZADDITIONALASSETATTRIBUTES (Z_PK integer primary key, ZASSET integer, ZTIMEZONENAME text, ZTIMEZONEOFFSET integer, ZREVERSELOCATIONDATA blob, ZTITLE text, ZIMPORTEDBY integer, ZIMPORTEDBYBUNDLEIDENTIFIER text, ZIMPORTEDBYDISPLAYNAME text, ZORIGINALFILENAME text, ZORIGINALFILESIZE integer);
create table ZASSETDESCRIPTION (ZASSETATTRIBUTES integer, ZLONGDESCRIPTION text);
create index ZADDITIONALASSETATTRIBUTES_ZASSET_INDEX on ZADDITIONALASSETATTRIBUTES (ZASSET);
create index ZASSETDESCRIPTION_ZASSETATTRIBUTES_INDEX on ZASSETDESCRIPTION (ZASSETATTRIBUTES);
create table ZMOMENT (Z_PK integer primary key, ZTITLE text);
create table ZDETECTEDFACE (ZASSETFORFACE integer, ZPERSONFORFACE integer);
create index ZDETECTEDFACE_ZASSETFORFACE_INDEX on ZDETECTEDFACE (ZASSETFORFACE);
create index ZDETECTEDFACE_ZPERSONFORFACE_INDEX on ZDETECTEDFACE (ZPERSONFORFACE);
create table ZPERSON (Z_PK integer primary key, ZMERGETARGETPERSON integer, ZFULLNAME text,
    ZDISPLAYNAME text, ZPERSONURI text, ZISMECONFIDENCE real);`;
