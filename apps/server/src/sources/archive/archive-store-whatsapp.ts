import type { MessageDetail } from "./archive-store-schema";
import {
  ARCHIVE_INDEXES,
  insertDetails,
  insertRecords,
  messageDetailsOf,
  openArchive,
} from "./archive-store-schema";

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
  /** Runs writes in one archive transaction so a mid-slice failure leaves no partial rows. */
  transaction: <T>(run: () => T) => T;
}

/** Runs `run` on the WhatsApp archive in `dir`, closed after. */
export function withWhatsappArchive<T>(
  dir: string,
  run: (a: WhatsappArchive) => T
) {
  const db = openWhatsapp(dir);
  try {
    const first = db.query<{ stream: number | null }, [string | null, string]>(
      "select min(rowid) as stream from messages where chat is ? and id = ?"
    );
    return run({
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
        if (key === undefined || key.length === 0) {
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
          ...(span?.first !== null &&
          span?.first !== undefined &&
          span.first.length > 0
            ? { first: span.first }
            : {}),
          ...(span?.last !== null &&
          span?.last !== undefined &&
          span.last.length > 0
            ? { last: span.last }
            : {}),
        };
      },
      transaction: (fn) => db.transaction(fn)(),
    });
  } finally {
    db.close();
  }
}
