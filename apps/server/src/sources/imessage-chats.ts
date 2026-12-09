import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { type Plist, readBplist, readKeyedArchive } from "../core/bplist";
import type { FilePart } from "../core/chat-file-token";
import { clock } from "../core/clock";
import { HOME } from "../core/platform";
import {
  type ChangeCursor,
  type ChatFile,
  type ChatMessage,
  type ChatReaction,
  type ChatSummary,
  NO_NETWORK_MARKS,
  type ReadThrough,
  stickerFormatOf,
} from "../records/chat-message";
import {
  CHANGED_SLICE,
  changedMessagesOf,
  chatFileKindOf,
  chatListOf,
  fingerprintOf,
  kindOfFiles,
  type PageSide,
  pageOf,
  readTablesEnd,
  textVersionsOf,
  withReadOnlyDb,
} from "./chat-reads";
import { windowProblemOf } from "./chat-takes";
import type { ChatTakes, MessagingReads } from "./contract";
import {
  DB,
  fromAppleNs,
  fromAppleS,
  imessageTextOf,
  isImessageGroup,
  isTapbackType,
  messageIdOf,
  textFromAttributedBody,
  toAppleNs,
} from "./imessage";

// iMessage and SMS chats as Messaging reads them (glossary "messaging reads"), live from the Messages database,
// read-only. A chat is its `chat_identifier`, as `read` keys it: one handle's iMessage and SMS `chat` rows are one chat,
// read over the union of their rows. A tapback is a chat reaction here, never a chat message (units still read it as
// `read` gives it: nothing is re-processed). Messages changes rows in place (receipts, edits, unsends): `inPlace` says so.

const IN_PLACE_MS = 7 * 86_400_000;
const TILDE = /^~/;
const TAPBACK_PREFIX = /^(?:p:\d+\/|bp:)/;
/** Tapbacks 2000–2005 (3000–3005 their removal), 2006 an emoji of his choice (`associated_message_emoji`). */
const TAPBACKS = ["❤️", "👍", "👎", "😂", "‼️", "❓"];
const LINK_BALLOON = "com.apple.messages.URLBalloonProvider";

const COLUMNS = `m.ROWID as row, m.guid, m.date, m.is_from_me as fromMe, m.text, m.attributedBody, h.id as sender,
  m.thread_originator_guid as replyTo, m.date_edited as edited, m.date_retracted as retracted,
  m.message_summary_info as summary, m.is_audio_message as isAudio, m.balloon_bundle_id as balloon,
  m.payload_data as payload, m.date_read as readAt, m.date_delivered as deliveredAt, m.is_delivered as isDelivered,
  (select json_group_array(json_object('ref', 'imessage:' || a.guid, 'mime', a.mime_type, 'name', a.transfer_name,
      'path', a.filename, 'size', a.total_bytes, 'sticker', a.is_sticker, 'inIcloud', a.ck_sync_state > 0))
     from message_attachment_join x join attachment a on a.ROWID = x.attachment_id
    where x.message_id = m.ROWID and not a.hide_attachment) as files`;

interface Row {
  attributedBody: Uint8Array | null;
  balloon: string | null;
  date: number | bigint;
  deliveredAt: number | bigint | null;
  edited: number | bigint | null;
  files: string;
  fromMe: number;
  guid: string;
  isAudio: number | null;
  isDelivered: number | null;
  payload: Uint8Array | null;
  readAt: number | bigint | null;
  replyTo: string | null;
  retracted: number | bigint | null;
  row: number;
  sender: string | null;
  summary: Uint8Array | null;
  text: string | null;
}

interface StoredFile {
  inIcloud: number;
  mime: string | null;
  name: string | null;
  path: string | null;
  ref: string;
  size: number | null;
  sticker: number | null;
}

const isSet = (n: number | bigint | null | undefined) =>
  n !== null && n !== undefined && BigInt(n) > 0n;
const guidOf = (id: string) => id.slice("imessage:".length);

/** What a link balloon's `LPLinkMetadata` archive says: its title, summary and URL, wherever they sit in it. */
export function linkOf(payload: Uint8Array | null) {
  if (!payload) {
    return;
  }
  try {
    const { deref, root } = readKeyedArchive(payload);
    const found: Partial<Record<string, string>> = {};
    const walk = (v: Plist | undefined, depth: number) => {
      const o = deref(v);
      if (!o || typeof o !== "object" || depth > 4 || o instanceof Uint8Array) {
        return;
      }
      for (const [key, value] of Object.entries(o as Record<string, Plist>)) {
        const d = deref(value);
        if (
          typeof d === "string" &&
          ["title", "summary", "NS.relative"].includes(key)
        ) {
          found[key] ??= d;
        } else {
          walk(value, depth + 1);
        }
      }
    };
    walk(root, 0);
    return {
      description: found.summary ?? null,
      hasImage: false,
      title: found.title ?? null,
      url: found["NS.relative"] ?? null,
    };
  } catch {
    // Not an archive this reader knows: no link.
  }
}

/**
 * An edited message's text versions (`message_summary_info`'s `ec`), oldest first, each with its edit's instant:
 * Apple keeps every version there, its first text through its current one.
 */
function summaryVersionsOf(summary: Uint8Array | null) {
  if (!summary) {
    return [];
  }
  try {
    const { ec } = readBplist(summary) as { ec?: Record<string, Plist[]> };
    return (ec?.["0"] ?? []).flatMap((part) => {
      const { d, t } = part as { d?: number; t?: Uint8Array };
      return t instanceof Uint8Array && typeof d === "number"
        ? [{ at: fromAppleS(d).toISOString(), text: textFromAttributedBody(t) }]
        : [];
    });
  } catch {
    return [];
  }
}

/** How many times a message was edited: its versions but the first. */
export const imessageEditCountOf = (summary: Uint8Array | null) =>
  Math.max(0, summaryVersionsOf(summary).length - 1);

/** Throws `${no}: why` unless his sent message `guid` is still within Apple's edit window (`windowProblemOf`): its age and edits as chat.db holds them now. */
export function imessageEditCheck(
  db: Database,
  guid: string,
  takes: ChatTakes,
  no: string
) {
  const row = db
    .query<{ date: number; summary: Uint8Array | null }, [string]>(
      "select date, message_summary_info as summary from message where guid = ? and is_from_me = 1"
    )
    .get(guid);
  const problem = row
    ? windowProblemOf(
        takes,
        "edit",
        fromAppleNs(row.date).toISOString(),
        clock(),
        imessageEditCountOf(row.summary)
      )
    : "Messages holds no message of yours with that id";
  if (problem) {
    throw new Error(`${no}: ${problem}`);
  }
}

/** A message's text versions, oldest first; none when it was never edited. */
function versionsOf(r: Row) {
  if (!isSet(r.edited)) {
    return [];
  }
  const texts = textVersionsOf(summaryVersionsOf(r.summary));
  return texts.length < 2 ? [] : texts;
}

/** The chat reactions on each message, by its guid: each sender's last tapback of a kind, unless it took it back. */
function reactionsOf(db: Database, guids: string[]) {
  const targets = guids.flatMap((g) => [
    `bp:${g}`,
    ...Array.from({ length: 10 }, (_, i) => `p:${i}/${g}`),
  ]);
  const rows = db
    .query<
      {
        emoji: string | null;
        fromMe: number;
        on: string;
        sender: string | null;
        type: number;
      },
      [string]
    >(
      `select m.associated_message_guid as "on", m.associated_message_type as type, m.associated_message_emoji as emoji,
          m.is_from_me as fromMe, h.id as sender
        from message m left join handle h on h.ROWID = m.handle_id
        where m.associated_message_guid in (select value from json_each(?1)) order by m.date, m.ROWID`
    )
    .all(JSON.stringify(targets));
  const shown = new Map<string, Map<string, ChatReaction>>();
  for (const r of rows) {
    const kind = r.type % 1000;
    const key = kind === 6 ? r.emoji : TAPBACKS[kind];
    if (!(key && isTapbackType(r.type))) {
      continue;
    }
    const on = r.on.replace(TAPBACK_PREFIX, "");
    const sender = r.fromMe ? "me" : (r.sender ?? "");
    const mine = shown.get(on) ?? new Map<string, ChatReaction>();
    if (r.type < 3000) {
      mine.set(`${sender} ${key}`, { fromMe: r.fromMe === 1, key, sender });
    } else {
      mine.delete(`${sender} ${key}`);
    }
    shown.set(on, mine);
  }
  return new Map([...shown].map(([on, m]) => [on, [...m.values()]]));
}

const chatFileOf = (f: StoredFile): ChatFile => {
  const path = f.path?.replace(TILDE, HOME);
  const mime =
    (f.mime !== "application/octet-stream" && f.mime) ||
    Bun.file(f.name || path || "").type;
  return {
    kind: chatFileKindOf(mime, { sticker: f.sticker === 1 }),
    mime,
    ...(f.name ? { name: f.name } : {}),
    ...(path ? { path } : {}),
    // Not on this Mac only when its file is missing and Messages synced it to iCloud (offloaded); else gone from disk.
    present: Boolean(path && existsSync(path)) || f.inIcloud !== 1,
    ref: f.ref,
    ...(f.size ? { size: f.size } : {}),
  };
};

/** A row as its chat message. */
function messageOf(
  chat: string,
  r: Row,
  reactions: ChatReaction[]
): ChatMessage {
  const all = (JSON.parse(r.files) as StoredFile[]).map(chatFileOf);
  const sticker = all.find((f) => f.kind === "sticker");
  const files = all
    .filter((f) => f.kind !== "sticker")
    .map((f) => (r.isAudio ? { ...f, kind: "voice" as const } : f));
  // An unsend: retracted, or (older Messages) edited down to nothing.
  let unsentAt: number | bigint | null = null;
  if (isSet(r.retracted)) {
    unsentAt = r.retracted;
  } else if (isSet(r.edited) && imessageTextOf(r) === "" && all.length === 0) {
    unsentAt = r.edited;
  }
  const link = r.balloon === LINK_BALLOON ? linkOf(r.payload) : undefined;
  const versions = versionsOf(r);
  const format = sticker && stickerFormatOf(sticker.mime, sticker.name);
  let delivery: ChatMessage["delivery"] = null;
  if (r.fromMe) {
    delivery = "sent";
    if (isSet(r.readAt)) {
      delivery = "read";
    } else if (isSet(r.deliveredAt) || r.isDelivered === 1) {
      delivery = "delivered";
    }
  }
  return {
    at: fromAppleNs(r.date).toISOString(),
    call: null,
    chat,
    deleted: unsentAt ? { at: fromAppleNs(unsentAt).toISOString() } : null,
    delivery,
    edited:
      versions.length > 1
        ? {
            approximate: false,
            at: fromAppleNs(r.edited as number).toISOString(),
            versions: versions.length,
          }
        : null,
    files,
    fromMe: r.fromMe === 1,
    id: messageIdOf(r.guid),
    kind: format ? "sticker" : kindOfFiles(files, Boolean(link)),
    link: link ?? null,
    reactions,
    replyTo: r.replyTo ? messageIdOf(r.replyTo) : null,
    sender: r.fromMe ? "me" : (r.sender ?? "unknown"),
    senderName: null,
    sticker: format
      ? { alt: null, animated: format !== "image", format }
      : null,
    text: imessageTextOf(r),
  };
}

/** The physical chat rows sharing one Messaging chat key (SMS and iMessage may each have one). */
const chatRowsIn = (db: Database, chat: string) =>
  db
    .query<{ row: number }, [string]>(
      "select ROWID as row from chat where chat_identifier = ?"
    )
    .all(chat)
    .map((r) => r.row);

const OF_CHAT_ROW = `from chat_message_join j join message m on m.ROWID = j.message_id
  left join handle h on h.ROWID = m.handle_id
  where j.chat_id = ?1 and m.item_type = 0 and m.associated_message_type = 0`;

/** One side over every physical row, bounded on the join's indexed date, including a nanosecond tie. */
function readSide(db: Database, chat: string, side: PageSide) {
  const isBefore = side.direction === "before";
  const stored = side.cursor
    ? db
        .query<{ date: number | bigint }, [string, string]>(
          `select j.message_date as date from message m join chat_message_join j on j.message_id = m.ROWID
      join chat c on c.ROWID = j.chat_id where m.guid = ? and c.chat_identifier = ? limit 1`
        )
        .get(guidOf(side.cursor.id), chat)?.date
    : undefined;
  const date = side.cursor
    ? (stored ?? toAppleNs(new Date(side.cursor.at)))
    : undefined;
  const op = isBefore ? "<" : ">";
  const window =
    date === undefined
      ? ""
      : `and j.message_date ${op}= ?2 and (j.message_date ${op} ?2 or m.guid ${op}${side.isInclusive ? "=" : ""} ?3)`;
  const query = db.query<Row, (string | number | bigint | null)[]>(
    `select ${COLUMNS.replace("m.date,", "j.message_date as date,")} ${OF_CHAT_ROW} ${window}
      order by j.message_date ${isBefore ? "desc" : "asc"}, m.guid ${isBefore ? "desc" : "asc"} limit ?4`
  );
  const compare = (a: Row, b: Row) => {
    const order =
      Number(a.date > b.date) - Number(a.date < b.date) ||
      Number(a.guid > b.guid) - Number(a.guid < b.guid);
    return isBefore ? -order : order;
  };
  const rows = [
    ...new Map(
      chatRowsIn(db, chat)
        .flatMap((row) =>
          query.all(
            row,
            date ?? null,
            side.cursor ? guidOf(side.cursor.id) : null,
            side.limit
          )
        )
        .sort(compare)
        .map((r) => [r.guid, r])
    ).values(),
  ].slice(0, side.limit);
  const reactions = reactionsOf(
    db,
    rows.map((r) => r.guid)
  );
  return rows.map((r) => messageOf(chat, r, reactions.get(r.guid) ?? []));
}

/** The latest qualifying row from each indexed physical chat, then the newest of their union. */
function newestIn(
  db: Database,
  chat: string,
  condition: string,
  bound?: number | bigint
) {
  const query = db.query<
    { date: number | bigint; guid: string },
    [number, number | bigint | null]
  >(
    `select m.guid, j.message_date as date ${OF_CHAT_ROW} and ${condition}
      and j.message_date <= ?2 order by j.message_date desc, m.guid desc limit 1`
  );
  return chatRowsIn(db, chat)
    .flatMap((row) => query.get(row, bound ?? 9_223_372_036_854_775_807n) ?? [])
    .sort(
      (a, b) =>
        Number(a.date < b.date) - Number(a.date > b.date) ||
        Number(b.guid > a.guid) - Number(b.guid < a.guid)
    )[0];
}

function readPage(
  path: string,
  chat: string,
  at: Parameters<MessagingReads["page"]>[1],
  limit: number
) {
  return withReadOnlyDb(
    path,
    (db) =>
      pageOf(
        at,
        limit,
        (side) => readSide(db, chat, side),
        (id) => {
          const row = db
            .query<{ date: number | bigint }, [string]>(
              "select date from message where guid = ?"
            )
            .get(guidOf(id));
          return row
            ? { at: fromAppleNs(row.date).toISOString(), id }
            : undefined;
        }
      ),
    []
  );
}

function readChatList(
  path: string,
  since: Date,
  before: Date | undefined,
  { chats: named = [], only }: { chats?: string[]; only?: true } = {}
) {
  return withReadOnlyDb(
    path,
    (db) => {
      const chats = new Set([
        ...(only
          ? []
          : db
              .query<{ chat: string }, [bigint, bigint | null]>(
                `select c.chat_identifier as chat from chat_message_join j join chat c on c.ROWID = j.chat_id
              join message m on m.ROWID = j.message_id
              where j.message_date >= ?1 and (?2 is null or j.message_date < ?2)
                and m.item_type = 0 and m.associated_message_type = 0
              group by c.chat_identifier`
              )
              .all(toAppleNs(since), before ? toAppleNs(before) : null)
              .map((r) => r.chat)),
        ...named,
      ]);
      const summaryOf = (chat: string): ChatSummary[] => {
        const [last] = readSide(db, chat, {
          direction: "before",
          isInclusive: false,
          limit: 1,
        });
        if (!last) {
          return [];
        }
        const incoming = newestIn(db, chat, "m.is_from_me = 0");
        const name = db
          .query<{ name: string | null }, [string]>(
            "select max(display_name) as name from chat where chat_identifier = ? and display_name <> ''"
          )
          .get(chat)?.name;
        const members = db
          .query<{ id: string }, [string]>(
            `select distinct h.id from chat c join chat_handle_join x on x.chat_id = c.ROWID
              join handle h on h.ROWID = x.handle_id where c.chat_identifier = ?`
          )
          .all(chat)
          .map((r) => r.id);
        return [
          {
            chat,
            isGroup: isImessageGroup(chat),
            last,
            lastIncoming: incoming
              ? {
                  at: fromAppleNs(incoming.date).toISOString(),
                  id: messageIdOf(incoming.guid),
                }
              : null,
            members: members.length ? members : [chat],
            name: name ?? null,
          },
        ];
      };
      return chatListOf(chats, summaryOf);
    },
    []
  );
}

/** Read through over the union of each chat's rows: his unread and read point, theirs (1:1), archived when every row is. */
function readThroughOf(path: string, chats: string[]) {
  const none: ReadThrough = {
    delivered: null,
    mine: null,
    network: NO_NETWORK_MARKS,
    theirs: null,
    unread: null,
  };
  return withReadOnlyDb(
    path,
    (db) => {
      const through = new Map<string, ReadThrough>();
      const newestOf = (
        chat: string,
        condition: string,
        bound?: number | bigint
      ) => {
        const row = newestIn(db, chat, condition, bound);
        return (
          row && {
            at: fromAppleNs(row.date).toISOString(),
            id: messageIdOf(row.guid),
          }
        );
      };
      for (const chat of chats) {
        const c = db
          .query<
            {
              archived: number | null;
              lastRead: number | bigint | null;
              rows: number;
            },
            [string]
          >(
            `select count(*) as rows, min(is_archived) as archived, max(last_read_message_timestamp) as lastRead
              from chat where chat_identifier = ?`
          )
          .get(chat);
        if (!c?.rows) {
          through.set(chat, none);
          continue;
        }
        const count = db.query<{ n: number }, [number]>(
          `select count(*) as n from message m cross join chat_message_join j
            where m.is_read = 0 and m.is_from_me = 0 and m.item_type = 0 and m.associated_message_type = 0
              and j.message_id = m.ROWID and j.chat_id = ?1`
        );
        const unread = chatRowsIn(db, chat).reduce(
          (n, row) => n + (count.get(row)?.n ?? 0),
          0
        );
        const isOneToOne = !isImessageGroup(chat);
        through.set(chat, {
          delivered:
            (isOneToOne &&
              newestOf(
                chat,
                "m.is_from_me = 1 and (m.date_delivered > 0 or m.is_delivered = 1)"
              )?.id) ||
            null,
          mine:
            (isSet(c.lastRead) && newestOf(chat, "1", c.lastRead as number)) ||
            null,
          network: { ...NO_NETWORK_MARKS, archived: c.archived === 1 },
          theirs:
            (isOneToOne &&
              newestOf(chat, "m.is_from_me = 1 and m.date_read > 0")?.id) ||
            null,
          unread: unread ?? 0,
        });
      }
      return through;
    },
    new Map(chats.map((chat) => [chat, none]))
  );
}

/** One fingerprint per chat with messages in the last 7 days: its receipts, unread count, edits and unsends, read live. */
function readInPlace(path: string, now: number) {
  return withReadOnlyDb(
    path,
    (db) =>
      new Map(
        db
          .query<
            { chat: string } & Record<string, number | bigint | null>,
            [bigint]
          >(
            `select c.chat_identifier as chat, max(m.date_read) as readAt, max(m.date_delivered) as deliveredAt,
                sum(m.is_from_me = 0 and m.is_read = 0) as unread, max(m.date_edited) as editedAt,
                sum(m.date_retracted > 0) as retracted
              from chat_message_join j join chat c on c.ROWID = j.chat_id join message m on m.ROWID = j.message_id
              where j.message_date >= ?1 group by c.chat_identifier`
          )
          .all(toAppleNs(new Date(now - IN_PLACE_MS)))
          .map(({ chat, ...parts }) => [
            chat,
            fingerprintOf(
              Object.values(parts).map((v) => (v === null ? null : String(v)))
            ),
          ])
      ),
    new Map()
  );
}

function readChanged(path: string, from: ChangeCursor) {
  return withReadOnlyDb<ReturnType<MessagingReads["changed"]>>(
    path,
    (db) => {
      const rows = db
        .query<
          {
            chat: string;
            guid: string;
            on: string | null;
            row: number;
            type: number;
          },
          [number]
        >(
          `select m.ROWID as row, m.guid, m.associated_message_guid as "on", m.associated_message_type as type,
              c.chat_identifier as chat
            from message m join chat_message_join j on j.message_id = m.ROWID join chat c on c.ROWID = j.chat_id
            where m.ROWID > ? and m.item_type = 0 order by m.ROWID limit ${CHANGED_SLICE}`
        )
        .all(from.message ?? 0);
      return {
        chats: [...new Set(rows.map((r) => r.chat))],
        // A tapback moves the message it is on.
        messages: changedMessagesOf(
          new Map(
            rows.map((r) => [
              messageIdOf(
                r.type && r.on ? r.on.replace(TAPBACK_PREFIX, "") : r.guid
              ),
              r.chat,
            ])
          )
        ),
        to: { ...from, message: rows.at(-1)?.row ?? from.message ?? 0 },
      };
    },
    { chats: [], messages: [], to: from }
  );
}

function readMessageRow(db: Database, id: string) {
  return db
    .query<Row, [string]>(
      `select ${COLUMNS} from message m left join handle h on h.ROWID = m.handle_id where m.guid = ?`
    )
    .get(guidOf(id));
}

/** iMessage's messaging reads, live from the Messages database at `path`, read-only. */
export function imessageMessaging({
  path = DB,
  now = () => clock().getTime(),
} = {}): MessagingReads {
  return {
    changed: (from) => readChanged(path, from),
    changeStores: [path],
    chatList: (...args) => readChatList(path, ...args),
    chatOfMessage: (id) =>
      withReadOnlyDb(
        path,
        (db) =>
          db
            .query<{ chat: string }, [string]>(
              `select c.chat_identifier as chat
                from message m join chat_message_join j on j.message_id = m.ROWID
                join chat c on c.ROWID = j.chat_id
                where m.guid = ? limit 1`
            )
            .get(guidOf(id))?.chat,
        undefined
      ),
    end: () => withReadOnlyDb(path, (db) => readTablesEnd(db, ["message"]), {}),
    fileOf: (_chat, id, part: FilePart) =>
      withReadOnlyDb(
        path,
        (db) => {
          const row = readMessageRow(db, id);
          const files = (JSON.parse(row?.files ?? "[]") as StoredFile[]).map(
            chatFileOf
          );
          if (part === "sticker") {
            return files.find((f) => f.kind === "sticker");
          }
          return typeof part === "object"
            ? files.filter((f) => f.kind !== "sticker")[part.file]
            : undefined;
        },
        undefined
      ),
    inPlace: () => readInPlace(path, now()),
    inPlaceFiles: [path, `${path}-wal`],
    messagesById: (wanted) =>
      withReadOnlyDb(
        path,
        (db) => {
          const rows = db
            .query<Row & { chat: string }, [string]>(
              `select ${COLUMNS}, c.chat_identifier as chat from json_each(?) wanted
          cross join message m on m.guid = json_extract(wanted.value, '$.id')
          join chat_message_join j on j.message_id = m.ROWID join chat c on c.ROWID = j.chat_id
          left join handle h on h.ROWID = m.handle_id
          where c.chat_identifier = json_extract(wanted.value, '$.chat')
            and m.item_type = 0 and m.associated_message_type = 0`
            )
            .all(
              JSON.stringify(
                wanted.map((r) => ({ chat: r.chat, id: guidOf(r.id) }))
              )
            );
          const reactions = reactionsOf(
            db,
            rows.map((r) => r.guid)
          );
          return rows.map((r) =>
            messageOf(r.chat, r, reactions.get(r.guid) ?? [])
          );
        },
        []
      ),
    page: (chat, at, limit) => readPage(path, chat, at, limit),
    readChatKeyOf: () => (key) => key,
    readThrough: (chats) => readThroughOf(path, chats),
    versions: (_chat, id) =>
      withReadOnlyDb(
        path,
        (db) => {
          const row = readMessageRow(db, id);
          return row ? versionsOf(row) : [];
        },
        []
      ),
  };
}
