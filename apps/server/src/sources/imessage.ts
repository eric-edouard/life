import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Plist, readKeyedArchive } from "../core/bplist";
import { isThere } from "../core/files";
import { HOME } from "../core/platform";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import { handleKey, readContacts } from "./contacts";
import type { Holding, MessageAt, Newest, NewRow, Picture } from "./contract";
import { sourceFile } from "./contract";

// iMessage and SMS from the Mac's Messages database, opened read-only. Never written.

export const DB = join(HOME, "Library", "Messages", "chat.db");
/** Messages' cache of what people share through Name and Photo Sharing. */
const NICKNAMES = join(HOME, "Library", "Messages", "NickNameCache");
const TILDE = /^~/;
// Messages stores dates as nanoseconds since 2001-01-01.
const APPLE_EPOCH_S = 978_307_200;

/** An instant as Messages stores it, to the millisecond: a read's two bounds a millisecond apart never meet. */
export const toAppleNs = (date: Date) =>
  BigInt(date.getTime() - APPLE_EPOCH_S * 1000) * 1_000_000n;
export const fromAppleNs = (ns: number | bigint) =>
  new Date(Number(BigInt(ns) / 1_000_000n) + APPLE_EPOCH_S * 1000);
// Notes and WhatsApp store seconds since 2001-01-01; `ms` is a JavaScript time.
export const fromAppleS = (s: number) => new Date((s + APPLE_EPOCH_S) * 1000);
export const toAppleS = (ms: number) => ms / 1000 - APPLE_EPOCH_S;

/** What Messages holds: how many messages and the first, without loading text or attachments. */
export function readImessageHolding(path = DB): Holding {
  const db = openReadOnly(path);
  try {
    const r = db
      .query<{ at: number | bigint | null; count: number }, []>(
        "select min(date) as at, count(*) as count from message where item_type = 0"
      )
      .get();
    return {
      count: r?.count ?? 0,
      earliest:
        r?.at === null || r?.at === undefined
          ? null
          : fromAppleNs(r.at).toISOString(),
      noun: "messages",
    };
  } finally {
    db.close();
  }
}

/** Newer messages keep their text only in an archived NSAttributedString; pull the first string out of it. */
export function textFromAttributedBody(blob: Uint8Array | null): string {
  if (!blob) {
    return "";
  }
  const bytes = Buffer.from(blob);
  const marker = bytes.indexOf("NSString");
  if (marker < 0) {
    return "";
  }
  // After "NSString" come 5 bytes of class info, then a length (1 byte, or 0x81 + 2 bytes LE), then UTF-8.
  let i = marker + "NSString".length + 5;
  let length = bytes[i] ?? 0;
  i += 1;
  if (length === 0x81) {
    length = bytes.readUInt16LE(i);
    i += 2;
  }
  return bytes.subarray(i, i + length).toString("utf8");
}

interface Row {
  attributedBody: Uint8Array | null;
  chat: string | null;
  chatName: string | null;
  date: number;
  // JSON: the message's attachments, link previews left out.
  files: string;
  fromMe: number;
  guid: string;
  sender: string | null;
  text: string | null;
}

/** Whether a chat is a group: a group's identifier is `chat…`, a 1:1 chat's its handle. */
export const isImessageGroup = (chat: string) => chat.startsWith("chat");
const HANDLE = /^(\+\d+|[^@\s]+@[^@\s]+)$/;
/** The handle a 1:1 chat's key is (a number or an address). */
export const handleOf = (key: string) => (HANDLE.test(key) ? key : undefined);
const SPACING = /[\s().-]/g;
const NUMBER = /^\d{7,}$/;
/** Messages' own link to a 1:1 chat with a number or an address, `sms:<handle>`; none for anything else. */
export const imessageLinkOf = (handle: string) => {
  // Only a number loses its spacing: an address keeps its dots.
  const h = handle.includes("@") ? handle : handle.replace(SPACING, "");
  return HANDLE.test(h) || NUMBER.test(h) ? `sms:${h}` : undefined;
};

const MESSAGE_CHAT = `from message m
           left join handle h on h.ROWID = m.handle_id
           left join chat_message_join cmj on cmj.message_id = m.ROWID
           left join chat c on c.ROWID = cmj.chat_id`;
const CHAT_KEY = "coalesce(c.chat_identifier, h.id, 'unknown')";

/** Whether Messages stored a row for this chat since the last check. */
export function hasImessageChatRows(chat: string, from: number) {
  const db = openReadOnly(DB);
  try {
    return Boolean(
      db
        .query(
          `select 1 ${MESSAGE_CHAT} where m.ROWID >= ? and m.item_type = 0 and ${CHAT_KEY} = ? limit 1`
        )
        .get(from, chat)
    );
  } finally {
    db.close();
  }
}

/** `names`: his Contacts, which name a 1:1 chat that has no name of its own (Messages keeps only the number). */
export function readImessage(
  since: Date,
  path = DB,
  names: Map<string, string> = readContacts(),
  before?: Date,
  chats?: string[]
): SourceEvent[] {
  const db = openReadOnly(path);
  try {
    const rows = db
      .query<Row, [bigint, bigint | null, bigint | null, ...string[]]>(
        `select m.guid, m.date, m.is_from_me as fromMe, m.text, m.attributedBody,
                h.id as sender, c.chat_identifier as chat, c.display_name as chatName,
                (select json_group_array(json_object('ref', 'imessage:' || a.guid, 'mime', a.mime_type,
                        'name', a.transfer_name, 'path', a.filename))
                   from message_attachment_join j join attachment a on a.ROWID = j.attachment_id
                  where j.message_id = m.ROWID and not a.hide_attachment) as files
           ${MESSAGE_CHAT}
          where m.date >= ? and (? is null or m.date < ?) and m.item_type = 0
            ${chats ? `and ${CHAT_KEY} in (select value from json_each(?))` : ""}
          order by m.date`
      )
      .all(
        toAppleNs(since),
        before ? toAppleNs(before) : null,
        before ? toAppleNs(before) : null,
        ...(chats ? [JSON.stringify(chats)] : [])
      );
    return rows.map((r) => {
      // A chat Messages names (an empty name is none), else, for a 1:1 chat (its identifier a handle, a group's is
      // `chat…`), the name his Contacts give that handle: every message of the chat, his own included.
      const named =
        r.chatName ||
        (r.chat && !isImessageGroup(r.chat)
          ? names.get(handleKey(r.chat))
          : undefined);
      return {
        at: fromAppleNs(r.date).toISOString(),
        chat: r.chat ?? r.sender ?? "unknown",
        ...(named ? { chatName: named } : {}),
        files: (JSON.parse(r.files) as Parameters<typeof sourceFile>[0][]).map(
          (a) => sourceFile({ ...a, path: a.path?.replace(TILDE, HOME) })
        ),
        fromMe: r.fromMe === 1,
        id: messageIdOf(r.guid),
        sender: r.fromMe === 1 ? "me" : (r.sender ?? "unknown"),
        source: "imessage" as const,
        text: r.text ?? textFromAttributedBody(r.attributedBody),
      };
    });
  } finally {
    db.close();
  }
}

/** A message's id, as `read` and `incoming` both give it. */
export const messageIdOf = (guid: string) => `imessage:${guid}`;

/** When a message `readImessage` gives as `id` was written; none when Messages has no such message. */
export function readImessageAt(id: string, path = DB): MessageAt | undefined {
  const db = openReadOnly(path);
  try {
    const row = db
      .query<{ date: number | bigint }, [string]>(
        "select date from message where guid = ?"
      )
      .get(id.slice("imessage:".length));
    const at = row && fromAppleNs(row.date).toISOString();
    return at ? { first: at, last: at } : undefined;
  } finally {
    db.close();
  }
}

/** The messages Messages first stored from row `from` on (`incoming`): an edit changes its row in place. */
export function incomingImessage(
  from: number | undefined,
  path = DB
): { end: number; rows: NewRow[] } {
  const db = openReadOnly(path);
  try {
    const end = db
      .query<{ end: number }, []>(
        "select coalesce(max(ROWID), 0) + 1 as end from message"
      )
      .get()?.end as number;
    const rows = db
      .query<
        { date: number | bigint; guid: string; row: number },
        [number | null]
      >(
        "select ROWID as row, guid, date from message where ROWID >= ? and item_type = 0 order by ROWID"
      )
      .all(from ?? null)
      .map((r) => ({
        at: fromAppleNs(r.date).toISOString(),
        id: messageIdOf(r.guid),
        row: r.row,
      }));
    return { end, rows };
  } finally {
    db.close();
  }
}

/** When the newest message in Messages came. */
export function newestImessage(): Newest {
  const db = openReadOnly(DB);
  try {
    const r = db
      .query<{ date: number | bigint }, []>(
        "select date from message order by date desc limit 1"
      )
      .get();
    return { at: r ? fromAppleNs(r.date).toISOString() : null };
  } finally {
    db.close();
  }
}

/**
 * The photos people share with him through Messages' Name and Photo Sharing, by their handle: the cache's active
 * records map a handle to a record id, whose photo is the file `<id, its / as _>-ad`. None when the cache holds none.
 */
export function readSharedPictures(dir = NICKNAMES): Picture[] {
  const store = join(dir, "nicknameRecordsStore.db");
  if (!isThere(store)) {
    return [];
  }
  const db = openReadOnly(store);
  let value: Uint8Array | undefined;
  try {
    value = db
      .query<{ value: Uint8Array }, []>(
        "select value from kvtable where key = 'activeNicknameRecords'"
      )
      .get()?.value;
  } finally {
    db.close();
  }
  if (!value) {
    return [];
  }
  const { deref, root } = readKeyedArchive(value);
  const { "NS.keys": keys = [], "NS.objects": ids = [] } = root as Record<
    string,
    Plist[]
  >;
  return keys.flatMap((k, i) => {
    const handle = deref(k);
    const id = deref(ids[i]);
    const file =
      typeof id === "string" && join(dir, `${id.replaceAll("/", "_")}-ad`);
    return typeof handle === "string" && file && existsSync(file)
      ? [{ bytes: readFileSync(file), handles: [handle] }]
      : [];
  });
}
