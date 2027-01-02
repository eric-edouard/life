import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { isThere } from "../../core/files";
import { parseJsonWith } from "../../core/json";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import type { ChatReaction } from "../../wire/chat-message";
import { handleKey, readContacts } from "../contacts/contacts";
import type { Plist } from "../formats/bplist";
import { readBplist, readKeyedArchive } from "../formats/bplist";
import type {
  Holding,
  MessageAt,
  Newest,
  NewRow,
  Picture,
} from "../shared/contract";
import type { ChatOpenFacts } from "../shared/networks";
import {
  APPLE_EPOCH_S,
  INCOMING_LIMIT,
  isMailAddress,
  PHONE_MARKS,
  sourceFile,
} from "../shared/normalize";

// iMessage and SMS from the Mac's Messages database, opened read-only. Never written.

export const DB = join(HOME, "Library", "Messages", "chat.db");
/** Messages' cache of what people share through Name and Photo Sharing. */
const NICKNAMES = join(HOME, "Library", "Messages", "NickNameCache");
const TILDE = /^~/;
/** An instant as Messages stores it, to the millisecond: a read's two bounds a millisecond apart never meet. */
export const toAppleNs = (date: Date) =>
  BigInt(date.getTime() - APPLE_EPOCH_S * 1000) * 1_000_000n;
export const fromAppleNs = (ns: number | bigint) =>
  new Date(Number(BigInt(ns) / 1_000_000n) + APPLE_EPOCH_S * 1000);

export const IMESSAGE_HOLDING_SHAPE: StoreShape = {
  message: ["date", "item_type"],
};
/** Everything `imessage.ts` and `imessage-chats.ts` read of Messages' database but `associated_message_guid` and `associated_message_emoji`, which `readImessage` probes (older systems lack them). */
export const IMESSAGE_READ_SHAPE: StoreShape = {
  attachment: [
    "ROWID",
    "guid",
    "mime_type",
    "transfer_name",
    "filename",
    "total_bytes",
    "is_sticker",
    "ck_sync_state",
    "hide_attachment",
  ],
  chat: [
    "ROWID",
    "chat_identifier",
    "display_name",
    "is_archived",
    "last_read_message_timestamp",
  ],
  chat_handle_join: ["chat_id", "handle_id"],
  chat_message_join: ["chat_id", "message_id", "message_date"],
  handle: ["ROWID", "id"],
  message: [
    "ROWID",
    "guid",
    "date",
    "is_from_me",
    "text",
    "attributedBody",
    "handle_id",
    "item_type",
    "associated_message_type",
    "thread_originator_guid",
    "date_edited",
    "date_retracted",
    "message_summary_info",
    "is_audio_message",
    "balloon_bundle_id",
    "payload_data",
    "date_read",
    "date_delivered",
    "is_delivered",
    "is_read",
  ],
  message_attachment_join: ["message_id", "attachment_id"],
};
export const IMESSAGE_INCOMING_SHAPE: StoreShape = {
  message: ["ROWID", "guid", "date", "item_type", "associated_message_type"],
};
export const IMESSAGE_AT_SHAPE: StoreShape = {
  message: ["guid", "date"],
};
export const IMESSAGE_NICKNAME_SHAPE: StoreShape = {
  kvtable: ["key", "value"],
};
export const IMESSAGE_CHAT_PICTURES_SHAPE: StoreShape = {
  attachment: ["guid", "filename"],
  chat: ["chat_identifier", "style", "properties"],
};

/** What Messages holds: how many messages and the first, without loading text or attachments. */
export function readImessageHolding(path = DB): Holding {
  const db = openNativeStore(path, "imessage", IMESSAGE_HOLDING_SHAPE);
  try {
    const r = db
      .query<{ at: number | bigint | null; count: number }, []>(
        "select min(date) as at, count(*) as count from message where item_type = 0"
      )
      .get();
    const at = r?.at ?? undefined;
    return {
      count: r?.count ?? 0,
      earliest: at === undefined ? null : fromAppleNs(at).toISOString(),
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
  if (marker === -1) {
    return "";
  }
  // After "NSString" come 5 bytes of class info, then a length (1 byte, 0x81 + 2 bytes LE, or 0x82 + 4 bytes LE), then UTF-8.
  let i = marker + "NSString".length + 5;
  if (i >= bytes.length) {
    return "";
  }
  let length = bytes[i] ?? 0;
  i += 1;
  if (length === 0x81) {
    if (i + 2 > bytes.length) {
      return "";
    }
    length = bytes.readUInt16LE(i);
    i += 2;
  } else if (length === 0x82) {
    if (i + 4 > bytes.length) {
      return "";
    }
    length = bytes.readUInt32LE(i);
    i += 4;
  }
  if (i + length > bytes.length) {
    return "";
  }
  return bytes.subarray(i, i + length).toString("utf8");
}

/** A message's text as `read` gives it, the one text path every iMessage reader shares: its `text`, else its archived attributed string. */
export const imessageTextOf = (r: {
  attributedBody: Uint8Array | null;
  text: string | null;
}) => r.text ?? textFromAttributedBody(r.attributedBody);

interface Row {
  attributedBody: Uint8Array | null;
  chat: string | null;
  chatName: string | null;
  date: string;
  emoji: string | null;
  // JSON: the message's attachments, link previews left out.
  files: string;
  fromMe: number;
  guid: string;
  onGuid: string | null;
  sender: string | null;
  text: string | null;
  // Its `associated_message_type`: 0 for a message, a tapback's 2000s (`isTapbackType`).
  type: number | null;
}

/** Whether a chat is a group: a group's identifier is `chat…`, a 1:1 chat's its handle. */
export const isImessageGroup = (chat: string) => chat.startsWith("chat");
const PLUS_DIGITS = /^\+\d+$/;
const isImessageHandle = (key: string) =>
  PLUS_DIGITS.test(key) || isMailAddress(key);
/** The handle a 1:1 chat's key is (a number or an address). */
export const handleOf = (key: string) =>
  isImessageHandle(key) ? key : undefined;
const NUMBER = /^\d{7,}$/;
/** Messages' own link to a 1:1 chat with a number or an address, `sms:<handle>`; none for anything else. */
export const imessageLinkOf = (handle: string) => {
  // Only a number loses its spacing: an address keeps its dots.
  const h = handle.includes("@") ? handle : handle.replace(PHONE_MARKS, "");
  return isImessageHandle(h) || NUMBER.test(h) ? `sms:${h}` : undefined;
};

/**
 * A chat open link (glossary): a 1:1 by its own handle (exact chat identifier first, else its single member);
 * none for groups or ambiguous/unlinkable handles, so iOS Messages never silently opens a blank recipient.
 */
export const imessageOpenOf = ({
  chat,
  handles,
  isGroup,
}: Pick<ChatOpenFacts, "chat" | "handles" | "isGroup">) => {
  if (isGroup) {
    return undefined;
  }
  return (
    imessageLinkOf(chat) ??
    (handles.length === 1 && handles[0] !== undefined
      ? imessageLinkOf(handles[0])
      : undefined)
  );
};

const imessageSelectOf = (columns: ReadonlySet<string>): string =>
  `select m.guid, cast(m.date as text) as date, m.is_from_me as fromMe, m.text, m.attributedBody, m.associated_message_type as type,
          h.id as sender, c.chat_identifier as chat, c.display_name as chatName,
          ${columns.has("associated_message_guid") ? "m.associated_message_guid" : "null"} as onGuid,
          ${columns.has("associated_message_emoji") ? "m.associated_message_emoji" : "null"} as emoji,
          (select json_group_array(json_object('ref', 'imessage:' || a.guid, 'mime', a.mime_type,
                  'name', a.transfer_name, 'path', a.filename))
             from message_attachment_join j join attachment a on a.ROWID = j.attachment_id
            where j.message_id = m.ROWID and not a.hide_attachment) as files`;

const ZERO_NS = 0n;

const readScopedImessageRows = (
  db: Database,
  select: string,
  bounds: { beforeNs: bigint | null; chat: string; sinceNs: bigint }
): Row[] => {
  const from = `${select}
       from chat c
       cross join chat_message_join cmj on cmj.chat_id = c.ROWID
       cross join message m on m.ROWID = cmj.message_id
       left join handle h on h.ROWID = m.handle_id`;
  const msgUpper = bounds.beforeNs === null ? "" : " and m.date < ?3";
  const joinUpper =
    bounds.beforeNs === null ? "" : " and cmj.message_date < ?3";
  const dated = `${from}
      where c.chat_identifier = ?1 and cmj.message_date >= ?2${joinUpper} and m.date >= ?2${msgUpper} and m.item_type = 0`;
  const missingJoin = (predicate: string): string => `${from}
      where c.chat_identifier = ?1 and ${predicate} and m.date >= ?2${msgUpper} and m.item_type = 0`;
  const branches = [dated, missingJoin("cmj.message_date is null")];
  if (
    bounds.sinceNs > ZERO_NS ||
    (bounds.beforeNs !== null && bounds.beforeNs <= ZERO_NS)
  ) {
    branches.push(missingJoin("cmj.message_date = 0"));
  }
  const params: [string, bigint] | [string, bigint, bigint] =
    bounds.beforeNs === null
      ? [bounds.chat, bounds.sinceNs]
      : [bounds.chat, bounds.sinceNs, bounds.beforeNs];
  return db
    .query<Row, [string, bigint] | [string, bigint, bigint]>(
      `select * from (${branches.join(" union all ")}) order by cast(date as integer)`
    )
    .all(...params);
};

const readImessageRows = (
  db: Database,
  columns: ReadonlySet<string>,
  bounds: { before?: Date; chat?: string; since: Date }
): Row[] => {
  const select = imessageSelectOf(columns);
  const sinceNs = toAppleNs(bounds.since);
  const beforeNs =
    bounds.before === undefined ? null : toAppleNs(bounds.before);
  if (bounds.chat === undefined) {
    return db
      .query<Row, [bigint, bigint | null, bigint | null]>(
        `${select}
           from message m
           left join handle h on h.ROWID = m.handle_id
           left join chat_message_join cmj on cmj.message_id = m.ROWID
           left join chat c on c.ROWID = cmj.chat_id
          where m.date >= ? and (? is null or m.date < ?) and m.item_type = 0
          order by m.date`
      )
      .all(sinceNs, beforeNs, beforeNs);
  }
  return readScopedImessageRows(db, select, {
    beforeNs,
    chat: bounds.chat,
    sinceNs,
  });
};

const imessageRawFilesSchema = z.array(
  z.object({
    mime: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    path: z.string().nullable().optional(),
    ref: z.string(),
  })
);

const isPlistDict = (v: Plist | undefined): v is Record<string, Plist> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !(v instanceof Uint8Array);

/** `names`: his Contacts, which name a 1:1 chat that has no name of its own (Messages keeps only the number). */
export function readImessage(
  since: Date,
  before?: Date,
  {
    chat,
    path = DB,
    names = readContacts(),
  }: { chat?: string; path?: string; names?: Map<string, string> } = {}
): SourceEvent[] {
  const db = openNativeStore(path, "imessage", IMESSAGE_READ_SHAPE);
  try {
    const columns = new Set(
      db
        .query<{ name: string }, []>("pragma table_info(message)")
        .all()
        .map((c) => c.name)
    );
    const parent = db.query<
      {
        text: string | null;
        attributedBody: Uint8Array | null;
        fromMe: number;
        sender: string | null;
      },
      [string]
    >(
      "select m.text, m.attributedBody, m.is_from_me as fromMe, h.id as sender from message m left join handle h on h.ROWID = m.handle_id where m.guid = ? limit 1"
    );
    const reactionOf = (
      r: Row
    ): Pick<SourceEvent, "isReaction" | "reaction"> => {
      if (!isTapbackType(r.type)) {
        return {};
      }
      const key = tapbackKeyOf(r.type, r.emoji);
      const onGuid =
        r.onGuid !== null && r.onGuid.length > 0
          ? tapbackTargetOf(r.onGuid)
          : undefined;
      const target = onGuid !== undefined ? parent.get(onGuid) : undefined;
      return {
        isReaction: true,
        reaction:
          key !== null && key !== undefined && key !== ""
            ? {
                key,
                onId: onGuid !== undefined ? messageIdOf(onGuid) : undefined,
                onSender:
                  target !== null && target !== undefined && target.fromMe !== 0
                    ? "me"
                    : (target?.sender ?? undefined),
                onText:
                  target !== null && target !== undefined
                    ? imessageTextOf(target)
                    : undefined,
              }
            : undefined,
      };
    };
    const rows = readImessageRows(db, columns, { before, chat, since });
    const active = new Set(
      [
        ...readImessageTapbacks(
          db,
          rows.flatMap((r) =>
            r.onGuid !== null && r.onGuid !== "" && isTapbackType(r.type)
              ? [tapbackTargetOf(r.onGuid)]
              : []
          ),
          columns.has("associated_message_emoji")
        ).values(),
      ]
        .flat()
        .map((r) => r.guid)
    );
    return rows
      .filter(
        (r) =>
          !isTapbackType(r.type) ||
          ((r.type ?? 0) < 3000 &&
            (r.onGuid === null || r.onGuid === "" || active.has(r.guid)))
      )
      .map((r) => {
        // A chat Messages names (an empty name is none), else, for a 1:1 chat (its identifier a handle, a group's is
        // `chat…`), the name his Contacts give that handle: every message of the chat, his own included.
        const named =
          r.chatName !== null && r.chatName !== ""
            ? r.chatName
            : r.chat !== null && r.chat !== "" && !isImessageGroup(r.chat)
              ? names.get(handleKey(r.chat))
              : undefined;
        return {
          at: fromAppleNs(BigInt(r.date)).toISOString(),
          chat: r.chat ?? r.sender ?? "unknown",
          ...(named !== undefined && named !== "" ? { chatName: named } : {}),
          files: parseJsonWith(
            r.files,
            imessageRawFilesSchema,
            "imessage files"
          ).map((a) =>
            sourceFile({ ...a, path: a.path?.replace(TILDE, HOME) })
          ),
          fromMe: r.fromMe === 1,
          id: messageIdOf(r.guid),
          ...reactionOf(r),
          sender: r.fromMe === 1 ? "me" : (r.sender ?? "unknown"),
          source: "imessage" as const,
          text: isTapbackType(r.type) ? "" : imessageTextOf(r),
        };
      });
  } finally {
    db.close();
  }
}

/** Whether a row's `associated_message_type` is a tapback (2000 to 2006) or its removal (3000 to 3006): the one test. */
export const isTapbackType = (type: number | null | undefined) =>
  type !== null && type !== undefined && type >= 2000 && type < 4000;

/** A message's id, as `read` and `incoming` both give it. */
export const messageIdOf = (guid: string) => `imessage:${guid}`;

/** When a message `readImessage` gives as `id` was written; none when Messages has no such message. */
export function readImessageAt(id: string, path = DB): MessageAt | undefined {
  const db = openNativeStore(path, "imessage", IMESSAGE_AT_SHAPE);
  try {
    const row = db
      .query<{ date: number | bigint }, [string]>(
        "select date from message where guid = ?"
      )
      .get(id.slice("imessage:".length));
    if (row === null) {
      return undefined;
    }
    const at = fromAppleNs(row.date).toISOString();
    return { first: at, last: at };
  } finally {
    db.close();
  }
}

/** The messages Messages first stored from row `from` on (`incoming`): an edit changes its row in place. */
export function incomingImessage(
  from: number | undefined,
  path = DB,
  limit = INCOMING_LIMIT
): { end: number; rows: NewRow[] } {
  const db = openNativeStore(path, "imessage", IMESSAGE_INCOMING_SHAPE);
  try {
    const end =
      db
        .query<{ end: number }, []>(
          "select coalesce(max(ROWID), 0) + 1 as end from message"
        )
        .get()?.end ?? 1;
    const rows = db
      .query<
        { date: number | bigint; guid: string; row: number },
        [number | null, number]
      >(
        "select ROWID as row, guid, date from message where ROWID >= ? and item_type = 0 and associated_message_type = 0 order by ROWID limit ?"
      )
      .all(from ?? null, limit)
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
export function newestImessage(path = DB): Newest {
  const db = openNativeStore(path, "imessage", IMESSAGE_READ_SHAPE);
  try {
    const r = db
      .query<{ date: number | bigint | null }, []>(
        "select max(date) as date from message"
      )
      .get();
    const at = r?.date ?? undefined;
    return { at: at === undefined ? null : fromAppleNs(at).toISOString() };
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
  const db = openNativeStore(
    store,
    "imessage-nicknames",
    IMESSAGE_NICKNAME_SHAPE
  );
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
  if (!isPlistDict(root)) {
    return [];
  }
  const keys = Array.isArray(root["NS.keys"]) ? root["NS.keys"] : [];
  const ids = Array.isArray(root["NS.objects"]) ? root["NS.objects"] : [];
  return keys.flatMap((k, i) => {
    const handle = deref(k);
    const id = deref(ids[i]);
    if (typeof handle !== "string" || typeof id !== "string") {
      return [];
    }
    const file = join(dir, `${id.replaceAll("/", "_")}-ad`);
    return existsSync(file)
      ? [{ bytes: readFileSync(file), handles: [handle] }]
      : [];
  });
}

/** A group's photo guid in its `chat.properties` plist; none when it has none or the plist doesn't read. */
function groupPhotoGuidOf(properties: Uint8Array) {
  let plist: Plist;
  try {
    plist = readBplist(properties);
  } catch {
    return undefined;
  }
  if (!isPlistDict(plist)) {
    return undefined;
  }
  const guid = plist.groupPhotoGuid;
  return typeof guid === "string" ? guid : undefined;
}

/**
 * Each group's own photo (a chat picture): a group chat (`style` 43) whose `properties` name a `groupPhotoGuid`, that
 * attachment's file, by the chat's `chat_identifier`, the chat key Messaging reads use. None without the store.
 */
export function readImessageChatPictures(path = DB): Picture[] {
  if (!isThere(path)) {
    return [];
  }
  const db = openNativeStore(
    path,
    "imessage-pictures",
    IMESSAGE_CHAT_PICTURES_SHAPE
  );
  try {
    const file = db.query<{ filename: string | null }, [string]>(
      "select filename from attachment where guid = ?"
    );
    return db
      .query<{ chat: string; properties: Uint8Array }, []>(
        "select chat_identifier as chat, properties from chat where style = 43 and properties is not null"
      )
      .all()
      .flatMap((c) => {
        const guid = groupPhotoGuidOf(c.properties);
        const photo =
          guid !== undefined && guid !== ""
            ? file.get(guid)?.filename?.replace(TILDE, HOME)
            : undefined;
        return photo !== undefined && photo !== "" && existsSync(photo)
          ? [{ bytes: readFileSync(photo), chat: c.chat, handles: [] }]
          : [];
      });
  } finally {
    db.close();
  }
}

const TAPBACKS = ["❤️", "👍", "👎", "😂", "‼️", "❓"];
const TAPBACK_PREFIX = /^(?:p:\d+\/|bp:)/;
/** The emoji of a tapback (or its removal), including a custom emoji. */
export function tapbackKeyOf(
  type: number | null | undefined,
  emoji: string | null
) {
  if (!isTapbackType(type)) {
    return undefined;
  }
  const kind = (type ?? 0) % 1000;
  return kind === 6 ? emoji : TAPBACKS[kind];
}
/** The message guid a tapback points at, without its balloon/part prefix. */
export const tapbackTargetOf = (guid: string) =>
  guid.replace(TAPBACK_PREFIX, "");

/** The chat reactions on each message, by its guid: each sender's last tapback of a kind, unless it took it back. */
export function readImessageTapbacks(
  db: Database,
  guids: string[],
  hasEmoji = true
) {
  if (!guids.length) {
    return new Map<string, (ChatReaction & { guid: string })[]>();
  }
  const targets = guids.flatMap((g) => [
    `bp:${g}`,
    ...Array.from({ length: 10 }, (_, i) => `p:${i}/${g}`),
  ]);
  const rows = db
    .query<
      {
        guid: string;
        emoji: string | null;
        fromMe: number;
        on: string;
        sender: string | null;
        type: number;
      },
      [string]
    >(
      `select m.guid, m.associated_message_guid as "on", m.associated_message_type as type, ${hasEmoji ? "m.associated_message_emoji" : "null"} as emoji,
          m.is_from_me as fromMe, h.id as sender
        from message m left join handle h on h.ROWID = m.handle_id
        where m.associated_message_guid is not null and m.associated_message_guid in (select value from json_each(?1)) order by m.date, m.ROWID`
    )
    .all(JSON.stringify(targets));
  const shown = new Map<string, Map<string, ChatReaction & { guid: string }>>();
  for (const r of rows) {
    const key = tapbackKeyOf(r.type, r.emoji);
    if (
      key === null ||
      key === undefined ||
      key === "" ||
      !isTapbackType(r.type)
    ) {
      continue;
    }
    const on = tapbackTargetOf(r.on);
    const sender = r.fromMe ? "me" : (r.sender ?? "");
    const mine =
      shown.get(on) ?? new Map<string, ChatReaction & { guid: string }>();
    if (r.type < 3000) {
      mine.set(`${sender} ${key}`, {
        fromMe: r.fromMe === 1,
        guid: r.guid,
        key,
        sender,
      });
    } else {
      mine.delete(`${sender} ${key}`);
    }
    shown.set(on, mine);
  }
  return new Map([...shown].map(([on, m]) => [on, [...m.values()]]));
}
