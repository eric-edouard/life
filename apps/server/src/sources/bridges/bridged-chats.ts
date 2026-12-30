import type { Database, SQLQueryBindings } from "bun:sqlite";

import { z } from "zod";

import type { FilePart } from "../../core/chat-file-token";
import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import type {
  ChatFile,
  ChatMessage,
  ChatSummary,
  ReactionToHim,
  UnavailableContent,
} from "../../wire/chat-message";
import { stickerFormatOf } from "../../wire/chat-message";
import {
  BRIDGED_CHAT_TABLES,
  messageDetailsOf,
} from "../archive/archive-store";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  archivedTitleReader,
  DELETED_OF_SHOWN,
  SHOWN_VERSIONS,
  shownChatNameOf,
  wordsSqlOf,
} from "../archive/archived";
import {
  BRIDGES,
  mediaOf,
  OWNER,
  readHomeserverRooms,
  SYNAPSE,
  withHomeserver,
} from "../matrix/matrix-homeserver";
import { isBridgeAdded } from "../matrix/matrix-login";
import type { MessagingReads } from "../shared/chat-contract";
import type { PageSide } from "../shared/chat-reads";
import {
  changedMessagesOf,
  chatFileKindOf,
  chatListOf,
  kindOfFiles,
  mergedSide,
  pageOf,
  parseChatJson,
  readChatsActive,
  readRowsPast,
  readTablesEnd,
  StoredChatPreview,
  textVersionsOf,
} from "../shared/chat-reads";
import type { CallNotice, Network } from "../shared/networks";
import { sentKindOf } from "../shared/networks";
import { fileMimeOf, idPartsOf } from "../shared/normalize";
import { CALL_CONTEXT, withCalls } from "./bridged-calls";
import { bridgeContextOf } from "./bridged-copy";
import { bridgedMimeOf } from "./bridged-details";
import {
  isBridgedGroup,
  readBridgedThrough,
  readReadOnlyRooms,
  readRoomMembers,
} from "./bridged-read-through";
import { asReadOf, readBridged } from "./bridged-reads";
import { bridgedChatKeysOf, roomsNowOf } from "./bridged-rooms";

// A bridged network's chats as Messaging reads them (glossary "messaging reads"), from its archive: pages over the
// `(chat, at)` index of `messages` (never `LATEST_VERSIONS`), each message's latest version as `read` takes it
// (`asReadOf`), its stickers, chat reactions and details beside it. Read through is `bridged-read-through.ts`'s. A chat
// is its room (an export's chat its own key), with the rooms it had on an earlier homeserver (`roomsNowOf`): a page reads
// every key, and ids keep the key a row was archived under.

/** One bridged network's archive and homeserver, as its chat reads use them. */
interface Ctx {
  archive: string;
  bridges: string;
  callOf?: (text: string) => CallNotice | undefined;
  linkTitleOf?: Network["linkTitleOf"];
  source: Network["name"];
  synapse: string;
  unavailableOf?: Network["unavailableOf"];
}

interface MessageRow {
  at: string;
  chat: string;
  deletedAt: string | null;
  eventId: string;
  files: string | null;
  fromMe: number;
  id: number;
  sender: string | null;
  senderName: string | null;
  text: string;
  type: string;
}

interface StickerRow {
  alt: string | null;
  at: string;
  chat: string;
  eventId: string;
  file: string;
  fromMe: number;
  id: number;
  sender: string;
}

interface DetailsRow {
  editedAt: string | null;
  eventId: string;
  kind: string | null;
  preview: string | null;
  replyTo: string | null;
  stream: number;
  thumbnail: string | null;
}

const StoredFile = z.object({
  fileName: z.string().optional(),
  id: z.string(),
  mimeType: z.string().optional(),
  path: z.string().optional(),
});
type StoredFile = z.infer<typeof StoredFile>;

const StickerFile = z.object({
  mime: z.string().nullish(),
  name: z.string().nullish(),
  url: z.string().nullish(),
});

/** The version of each message `read` shows (`SHOWN_VERSIONS`), with when it was deleted. */
const VISIBLE = `select m.id, m.eventId, m.chat, m.sender, m.senderName, m.fromMe, m.at, m.type, ${wordsSqlOf("m.text", "f.files")} as text, f.files,
    (select min(d.deletedSeenAt) ${DELETED_OF_SHOWN}) as deletedAt
  ${SHOWN_VERSIONS}`;

const isNotice = (type: string) => type.toLowerCase().includes("notice");

/** A keyset side's SQL over `alias`, ordered by `(at, key)`, its cursor bound as ?2 (at) and ?3 (key, a number). */
function sideSql(side: PageSide, alias: string, key: string) {
  const isBefore = side.direction === "before";
  const order = isBefore
    ? `${alias}.at desc, ${alias}.${key} desc`
    : `${alias}.at, ${alias}.${key}`;
  if (!side.cursor) {
    return { order, where: "" };
  }
  const op = isBefore ? "<" : ">";
  return {
    order,
    where: `and ${alias}.at ${op}= ?2 and (${alias}.at ${op} ?2 or ${alias}.${key} ${op}${side.isInclusive ? "=" : ""} ?3)`,
  };
}

const withArchive = <T>(ctx: Ctx, read: (db: Database) => T, none: T): T =>
  withReadOnlyDb(
    archiveDb(ctx.source, ctx.archive),
    read,
    none,
    `${BRIDGED_CHAT_TABLES}; ${messageDetailsOf("eventId")}`
  );

/** The key a message was archived under and its number there, from its id. */
const storedOf = (ctx: Ctx, id: string) => {
  const parts = idPartsOf(ctx.source, id);
  return { stored: parts?.chat ?? "", stream: Number(parts?.key) };
};

const keyOf = (ctx: Ctx) => {
  const rooms = roomsNowOf(ctx.source, ctx);
  return (key: string) => rooms.get(key) ?? key;
};

const keysOf = (ctx: Ctx, chat: string) =>
  bridgedChatKeysOf(chat, roomsNowOf(ctx.source, ctx));

/** A file the archive names (a message's, a sticker's, a preview image), at the homeserver's copy or an import's. */
function chatFileOf(
  ctx: Ctx,
  f: StoredFile,
  is: { gif?: boolean; sticker?: boolean; voice?: boolean } = {}
): ChatFile {
  const path = f.path ?? mediaOf(f.id, ctx.synapse);
  const mime = fileMimeOf(f.mimeType, f.fileName, path);
  return {
    kind: chatFileKindOf(mime, is),
    mime,
    ...(f.fileName ? { name: f.fileName } : {}),
    ...(path ? { path } : {}),
    present: true,
    ref: `${ctx.source}:${f.id}`,
  };
}

/** The event a reply or a reaction names, its read id and whose: its message, else its sticker; none when the archive has neither. */
function readMessageOfEvent(
  ctx: Ctx,
  db: Database,
  chat: string,
  eventId: string | null
) {
  if (!eventId) {
    return null;
  }
  const row =
    db
      .query<{ fromMe: number; id: number }, [string, string]>(
        "select id, fromMe from messages where chat = ? and eventId = ? limit 1"
      )
      .get(chat, eventId) ??
    db
      .query<{ fromMe: number; id: number }, [string, string]>(
        "select stream as id, fromMe from stickers where chat = ? and eventId = ? limit 1"
      )
      .get(chat, eventId);
  return row
    ? {
        fromMe: row.fromMe === 1,
        id: archivedMessageId(ctx.source, chat, row.id),
      }
    : null;
}

const readMessageIdOfEvent = (
  ...args: Parameters<typeof readMessageOfEvent>
): string | null => readMessageOfEvent(...args)?.id ?? null;

/** The reactions to him that came after `at` and still stand, newest first (`ChatSummary.reactionsToHim`). */
function readReactionsToHim(
  ctx: Ctx,
  db: Database,
  chat: string,
  at: string
): ReactionToHim[] {
  const nameOf = db.query<{ name: string }, [string, string]>(
    "select senderName as name from messages where chat = ? and sender = ? and senderName is not null order by at desc limit 1"
  );
  return db
    .query<
      { at: string; key: string; onEventId: string; sender: string },
      [string, string]
    >(
      `select at, key, onEventId, sender from reactions
        where chat = ?1 and at > ?2 and removed = 0 and fromMe = 0
          and eventId not in (select eventId from reactions where chat = ?1 and removed = 1)
        order by at desc`
    )
    .all(chat, at)
    .flatMap(({ onEventId, ...r }) => {
      const on = readMessageOfEvent(ctx, db, chat, onEventId);
      return on?.fromMe === true
        ? [
            {
              ...r,
              on: on.id,
              senderName: nameOf.get(chat, r.sender)?.name ?? null,
            },
          ]
        : [];
    });
}

/** A message's edit: its visible text versions counted, at its newest edit's own instant (approximate without one). */
function editedOf(db: Database, r: MessageRow, d: DetailsRow[]) {
  const versions = textVersionsOf(
    db
      .query<{ seenAt: string; text: string }, [string, string, string | null]>(
        `select ${wordsSqlOf("text", "?3")} as text, seenAt from messages
          where chat = ?1 and eventId = ?2 and deleted = 0 order by rowid`
      )
      .all(r.chat, r.eventId, r.files)
  );
  if (versions.length < 2) {
    return null;
  }
  const editedAt = d.findLast((x) => x.editedAt)?.editedAt;
  return {
    approximate: !editedAt,
    at: editedAt ?? versions.at(-1)?.seenAt ?? "",
    versions: versions.length,
  };
}

/**
 * The call lines of a page's notices, by event: a call (paired as units pair them, `withCalls`, over the chat's notices
 * `CALL_CONTEXT` past both ends), or null for a notice that only ends a call (dropped, as units drop it).
 * ponytail: one context each side; a chain of starts longer than 12 h before the page (`earlierCallNotices`) is not followed.
 */
function callsOf(
  ctx: Ctx,
  db: Database,
  history: string,
  chat: string,
  rows: (MessageRow | StickerRow)[]
) {
  const lines = new Map<string, ChatMessage["call"] | null>();
  const { callOf } = ctx;
  const notices = rows.filter(
    (r): r is MessageRow => "type" in r && isNotice(r.type)
  );
  if (!(callOf && notices.length)) {
    return lines;
  }
  const times = notices.map((r) => Date.parse(r.at));
  const read = new Map<string, CallNotice>();
  const events = db
    .query<MessageRow, [string, string, string]>(
      `${VISIBLE} and m.chat = ?1 and m.at >= ?2 and m.at <= ?3 and instr(lower(m.type), 'notice') > 0
        and ${history} order by m.at, m.id`
    )
    .all(
      chat,
      new Date(Math.min(...times) - CALL_CONTEXT).toISOString(),
      new Date(Math.max(...times) + CALL_CONTEXT).toISOString()
    )
    .flatMap((r): SourceEvent[] => {
      const call = callOf(r.text);
      if (!call) {
        return [];
      }
      read.set(r.eventId, call);
      const at = { at: r.at, chat, fromMe: r.fromMe === 1, id: r.eventId };
      return [{ ...at, sender: "", source: ctx.source, text: "" }];
    });
  const kept = new Map(withCalls(events, read).map((e) => [e.id, e.phoneCall]));
  for (const r of notices.filter((n) => read.has(n.eventId))) {
    const call = kept.get(r.eventId);
    const notice = read.get(r.eventId);
    lines.set(
      r.eventId,
      call
        ? {
            missed: Boolean(
              notice?.missed ??
              (notice?.seconds === undefined && call.seconds === 0)
            ),
            seconds: call.seconds ?? null,
            video: call.video,
          }
        : null
    );
  }
  return lines;
}

/** A sticker row as its chat message: no bubble, its format from its own file. */
function stickerMessageOf(r: StickerRow) {
  const file = parseChatJson(r.file, StickerFile, {});
  const format = stickerFormatOf(file.mime, file.name);
  return {
    call: null,
    deleted: null,
    edited: null,
    files: [],
    kind: "sticker" as const,
    link: null,
    senderName: null,
    sticker: {
      alt: r.alt,
      animated: format !== "image" || file.mime === "image/gif",
      format,
    },
    text: "",
  };
}

const LAST_LINK = /(?:^|\s)(?<url>https?:\/\/\S+)$/;
/**
 * A message's link: its preview's, else its own network's link it is made of or, under a shared post's picture, ends
 * with; titled from the link itself when the preview has no title.
 */
function linkOf(
  ctx: Ctx,
  preview: z.infer<typeof StoredChatPreview> | null,
  text: string,
  hasFiles: boolean
): ChatMessage["link"] {
  const last = LAST_LINK.exec(text)?.groups?.url;
  const shared = hasFiles || last === text ? last : undefined;
  const url = preview?.url ?? shared ?? null;
  const title =
    preview?.title ?? (url === null ? null : (ctx.linkTitleOf?.(url) ?? null));
  return preview !== null || title !== null
    ? {
        description: preview?.description ?? null,
        hasImage: Boolean(preview?.image),
        title,
        url,
      }
    : null;
}

/** A message row's own parts: its files, link, kind and deletion, given its details and call line. */
function messagePartsOf(
  ctx: Ctx,
  db: Database,
  r: MessageRow,
  d: DetailsRow[],
  call: ChatMessage["call"] | undefined
) {
  const kind = d[0]?.kind;
  const files = parseChatJson(r.files, StoredFile.array(), []).map((f) =>
    chatFileOf(
      ctx,
      { ...f, mimeType: bridgedMimeOf(r.type, f.mimeType) },
      { gif: kind === "gif", voice: kind === "voice" }
    )
  );
  const preview = parseChatJson(
    d.findLast((x) => x.preview)?.preview,
    StoredChatPreview.nullable(),
    null
  );
  const link = linkOf(ctx, preview, r.text, files.length > 0);
  const isEmpty =
    r.text.trim() === "" &&
    files.length === 0 &&
    link === null &&
    r.deletedAt === null;
  let unavailable: UnavailableContent | undefined;
  if (!call && isNotice(r.type)) {
    unavailable = ctx.unavailableOf?.(r.text);
  } else if (isEmpty && !call) {
    unavailable = { kind: sentKindOf(r.type), reason: "failed" };
  }
  let shownKind = kindOfFiles(files, Boolean(link));
  if (call) {
    shownKind = "call";
  } else if (unavailable) {
    shownKind = "text";
  } else if (isNotice(r.type)) {
    shownKind = "system";
  }
  return {
    call: call ?? null,
    deleted: r.deletedAt === null ? null : { at: r.deletedAt },
    edited: editedOf(db, r, d),
    files,
    kind: shownKind,
    link,
    senderName: r.fromMe ? null : r.senderName,
    sticker: null,
    text: r.text,
    ...(unavailable ? { unavailable } : {}),
  };
}

/** The chat messages of a page's rows: reactions, details and call lines read for them at once. */
function messagesOf(
  ctx: Ctx,
  db: Database,
  history: string,
  chat: string,
  rows: (MessageRow | StickerRow)[]
): ChatMessage[] {
  const byKey = Map.groupBy(rows, (r) => r.chat);
  if (byKey.size > 1) {
    const read = new Map(
      [...byKey.values()]
        .flatMap((of) => messagesOf(ctx, db, history, chat, of))
        .map((m) => [m.id, m])
    );
    return rows.flatMap(
      (r) => read.get(archivedMessageId(ctx.source, r.chat, r.id)) ?? []
    );
  }
  const stored = rows[0]?.chat ?? chat;
  const events = JSON.stringify(rows.map((r) => r.eventId));
  const reactions = Map.groupBy(
    db
      .query<
        { fromMe: number; key: string; onEventId: string; sender: string },
        [string, string]
      >(
        `select r.onEventId, r.key, r.sender, r.fromMe from reactions r
          where r.chat = ?1 and r.onEventId in (select value from json_each(?2)) and r.removed = 0
            and not exists (select 1 from reactions x where x.chat = r.chat and x.eventId = r.eventId and x.removed = 1)
          order by r.at`
      )
      .all(stored, events),
    (r) => r.onEventId
  );
  const details = Map.groupBy(
    db
      .query<DetailsRow, [string, string]>(
        `select eventId, stream, editedAt, replyTo, kind, preview, thumbnail from message_details
          where chat = ?1 and eventId in (select value from json_each(?2)) order by stream`
      )
      .all(stored, events),
    (d) => d.eventId
  );
  const calls = callsOf(ctx, db, history, stored, rows);
  return rows.flatMap((r): ChatMessage[] => {
    const call = calls.get(r.eventId);
    if (call === null) {
      return [];
    }
    const d = details.get(r.eventId) ?? [];
    return [
      {
        at: r.at,
        chat,
        delivery: null,
        fromMe: r.fromMe === 1,
        id: archivedMessageId(ctx.source, stored, r.id),
        reactions: (reactions.get(r.eventId) ?? []).map((x) => ({
          fromMe: x.fromMe === 1,
          key: x.key,
          sender: x.fromMe ? "me" : x.sender,
        })),
        replyTo: readMessageIdOfEvent(ctx, db, stored, d[0]?.replyTo ?? null),
        sender: r.fromMe ? "me" : (r.sender ?? ""),
        ...("file" in r
          ? stickerMessageOf(r)
          : messagePartsOf(ctx, db, r, d, call)),
      },
    ];
  });
}

/** One keyset read of a chat's rows: its messages and stickers merged by `(at, stream)`. */
function readRows(
  ctx: Ctx,
  db: Database,
  history: string,
  chat: string,
  side: PageSide
) {
  const m = sideSql(side, "m", "id");
  const s = sideSql(side, "s", "stream");
  const bindingsOf = (key: string): SQLQueryBindings[] => [
    key,
    side.cursor?.at ?? null,
    side.cursor ? storedOf(ctx, side.cursor.id).stream : null,
    side.limit,
  ];
  const messages = db.query<MessageRow, SQLQueryBindings[]>(
    `${VISIBLE} and m.chat = ?1 ${m.where} and ${history} order by ${m.order} limit ?4`
  );
  const stickers = db.query<StickerRow, SQLQueryBindings[]>(
    `select s.eventId, s.stream as id, s.chat, s.sender, s.fromMe, s.at, s.alt, s.file from stickers s
        where s.chat = ?1 ${s.where} and s.removed = 0
          and not exists (select 1 from stickers r where r.chat = s.chat and r.eventId = s.eventId and r.removed = 1)
        order by ${s.order} limit ?4`
  );
  return mergedSide<MessageRow | StickerRow>(
    // Each key's own rows, by its index: never one sort over them all.
    keysOf(ctx, chat).flatMap((key) => [
      messages.all(...bindingsOf(key)),
      stickers.all(...bindingsOf(key)),
    ]),
    side.direction,
    (r) => r.id,
    side.limit
  );
}

/**
 * One side of a chat's page, everything beside its rows read with them. A notice that only ends a call is dropped
 * after the read, so the side reads on past its last row until `limit` messages are kept or the chat runs out.
 */
function readSide(
  ctx: Ctx,
  db: Database,
  history: string,
  chat: string,
  side: PageSide
) {
  const kept: ChatMessage[] = [];
  let next = side;
  for (;;) {
    const rows = readRows(ctx, db, history, chat, next);
    kept.push(...messagesOf(ctx, db, history, chat, rows));
    const last = rows.at(-1);
    if (!last || rows.length < next.limit || kept.length >= side.limit) {
      return kept;
    }
    next = {
      cursor: {
        at: last.at,
        id: archivedMessageId(ctx.source, last.chat, last.id),
      },
      direction: side.direction,
      isInclusive: false,
      limit: side.limit - kept.length,
    };
  }
}

/** Where a page around a message starts: that message's (or sticker's) `(at, id)`. */
function cursorOf(ctx: Ctx, db: Database, id: string) {
  const { stored, stream } = storedOf(ctx, id);
  const row =
    db
      .query<{ at: string }, [string, number]>(
        "select at from messages where chat = ? and id = ? limit 1"
      )
      .get(stored, stream) ??
    db
      .query<{ at: string }, [string, number]>(
        "select at from stickers where chat = ? and stream = ? limit 1"
      )
      .get(stored, stream);
  return row ? { at: row.at, id } : undefined;
}

/** The tables `changed` reads, each with how a row names its message: its stream id, or the event it is on. */
const CHANGED_TABLES = [
  ["messages", "id", "null"],
  ["stickers", "stream", "null"],
  ["reactions", "null", "onEventId"],
  ["message_details", "null", "eventId"],
] as const;

/** Rows past `from` in every table a page reads: the chats they moved and their messages, each with its chat. */
function readChanged(ctx: Ctx, from: Record<string, number>) {
  return withArchive(
    ctx,
    (db) => {
      const canonical = keyOf(ctx);
      const chats = new Set<string>();
      const messages = new Map<string, string>();
      const to = { ...from };

      for (const [table, id, eventId] of CHANGED_TABLES) {
        const rows = readRowsPast<{
          chat: string;
          eventId: string | null;
          id: number | null;
        }>(db, table, `chat, ${id} as id, ${eventId} as eventId`, from, to);
        for (const r of rows) {
          chats.add(canonical(r.chat));
          const read =
            r.id === null
              ? readMessageIdOfEvent(ctx, db, r.chat, r.eventId)
              : archivedMessageId(ctx.source, r.chat, r.id);
          if (read) {
            messages.set(read, canonical(r.chat));
          }
        }
      }
      return { chats: [...chats], messages: changedMessagesOf(messages), to };
    },
    { chats: [], messages: [], to: from }
  );
}

/** A message's newest files, as stored. */
const readFilesOf = (db: Database, chat: string, eventId: string) =>
  db
    .query<{ files: string }, [string, string]>(
      "select files from files where chat = ? and eventId = ? order by rowid desc limit 1"
    )
    .get(chat, eventId)?.files ?? null;

/** A message's text versions, oldest first: the original at its own instant, each edit at its `editedAt` (stream order). */
function readVersions(ctx: Ctx, id: string) {
  const { stored, stream } = storedOf(ctx, id);
  return withArchive(
    ctx,
    (db) => {
      const event = db
        .query<{ eventId: string }, [string, number]>(
          "select eventId from messages where chat = ? and id = ? limit 1"
        )
        .get(stored, stream)?.eventId;
      const texts = event
        ? textVersionsOf(
            db
              .query<
                { at: string; seenAt: string; text: string },
                [string, string, string | null]
              >(
                `select at, seenAt, ${wordsSqlOf("text", "?3")} as text from messages
                  where chat = ?1 and eventId = ?2 and deleted = 0 order by rowid`
              )
              .all(stored, event, readFilesOf(db, stored, event))
          )
        : [];
      if (texts.length < 2) {
        return [];
      }
      const edits = db
        .query<{ editedAt: string }, [string, string]>(
          "select editedAt from message_details where chat = ? and eventId = ? and editedAt is not null order by stream"
        )
        .all(stored, event as string);
      return texts.map((t, i) => ({
        at: i === 0 ? t.at : (edits[i - 1]?.editedAt ?? t.seenAt),
        text: t.text,
      }));
    },
    []
  );
}

/** The file a token names: a sticker's, a message's nth, or its link preview's image (the newest). */
function readFile(ctx: Ctx, id: string, part: FilePart) {
  const { stored, stream } = storedOf(ctx, id);
  return withArchive(
    ctx,
    (db): ChatFile | undefined => {
      if (part === "sticker") {
        const f = parseChatJson(
          db
            .query<{ file: string }, [string, number]>(
              "select file from stickers where chat = ? and stream = ? limit 1"
            )
            .get(stored, stream)?.file,
          StickerFile,
          {}
        );
        return f.url
          ? chatFileOf(
              ctx,
              {
                fileName: f.name ?? undefined,
                id: f.url,
                mimeType: f.mime ?? undefined,
              },
              { sticker: true }
            )
          : undefined;
      }
      const message = db
        .query<{ eventId: string; type: string }, [string, number]>(
          "select eventId, type from messages where chat = ? and id = ? limit 1"
        )
        .get(stored, stream);
      const event = message?.eventId;
      if (message && typeof part === "object") {
        const files = readFilesOf(db, stored, message.eventId);
        const f = parseChatJson(files, StoredFile.array(), [])[part.file];
        return (
          f &&
          chatFileOf(ctx, {
            ...f,
            mimeType: bridgedMimeOf(message.type, f.mimeType),
          })
        );
      }
      const preview = event
        ? db
            .query<{ preview: string }, [string, string]>(
              "select preview from message_details where chat = ? and eventId = ? and preview is not null order by stream desc limit 1"
            )
            .get(stored, event)?.preview
        : undefined;
      const url = parseChatJson(preview, StoredChatPreview.partial(), {}).image;
      return url ? chatFileOf(ctx, { id: url }) : undefined;
    },
    undefined
  );
}

/** The homeserver's memberships `isPortalRoom` counts. */
export const SYNAPSE_PORTAL_ROOM_SHAPE: StoreShape = {
  room_memberships: ["room_id", "user_id", "membership"],
};

/**
 * Whether a room on the shared homeserver is this bridge's chat, as `copyBridged` copies it: its bot joined, and someone
 * but the bot and him in it (not the bot's own DM). Every bridge shares one homeserver, so its room list alone can't say.
 */
function isPortalRoom(ctx: Ctx, room: string) {
  if (!isBridgeAdded(ctx.source)) {
    return false;
  }
  const { bot } = bridgeContextOf(ctx.source);
  const row = withHomeserver(
    ctx.synapse,
    (hs) =>
      hs
        .query<{ bot: number; others: number }, [string, string, string]>(
          `select (select count(*) from room_memberships where room_id = ?1 and user_id = ?2 and membership = 'join') as bot,
          (select count(*) from room_memberships where room_id = ?1 and user_id <> ?2 and user_id <> ?3) as others`
        )
        .get(room, bot, OWNER),
    SYNAPSE_PORTAL_ROOM_SHAPE
  );
  return (
    Boolean(row?.bot && row.others) &&
    !readReadOnlyRooms(ctx.source, ctx.synapse, [room]).has(room)
  );
}

/** The newest of the rows each of a chat's keys gave. */
const newestOf = <T extends { at: string }>(rows: (T | null)[]) =>
  rows
    .filter((r) => r !== null)
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];

/** One bridged network's messaging reads, over its archive and the homeserver, both read-only. */
export function bridgedMessaging(
  network: Network,
  { archive = ARCHIVE, synapse = SYNAPSE, bridges = BRIDGES } = {}
): MessagingReads {
  const ctx: Ctx = {
    archive,
    bridges,
    callOf: network.callOf,
    linkTitleOf: network.linkTitleOf,
    source: network.name,
    synapse,
    unavailableOf: network.unavailableOf,
  };
  return {
    changed: (from) => readChanged(ctx, from),
    changeStores: [archiveDb(network.name, archive)],
    chatList: (since, before, { chats: named = [], only } = {}) =>
      withArchive(
        ctx,
        (db) => {
          const history = asReadOf(readHomeserverRooms(ctx.synapse));
          const chats = new Set(
            [
              ...(only
                ? []
                : readChatsActive(db, ["messages", "stickers"], since, before)),
              ...named,
            ].map(keyOf(ctx))
          );
          if (!only) {
            for (const room of readReadOnlyRooms(ctx.source, ctx.synapse, [
              ...chats,
            ])) {
              chats.delete(room);
            }
          }
          const rooms = readRoomMembers(ctx.source, ctx.synapse, [...chats]);
          const summaryOf = (chat: string): ChatSummary[] => {
            const [last] = readSide(ctx, db, history, chat, {
              direction: "before",
              isInclusive: false,
              limit: 1,
            });
            if (!last) {
              return [];
            }
            const keys = keysOf(ctx, chat);
            const nameOf = db.query<
              { at: string; chatName: string | null },
              [string]
            >(
              "select at, chatName from messages where chat = ? order by at desc limit 1"
            );
            const incomingOf = db.query<
              { at: string; chat: string; id: number },
              [string]
            >(
              `select m.id, m.at, m.chat from messages m where m.chat = ? and m.fromMe = 0 and ${history}
              order by m.at desc, m.id desc limit 1`
            );
            const name = newestOf(keys.map((k) => nameOf.get(k)))?.chatName;
            const incoming = newestOf(keys.map((k) => incomingOf.get(k)));
            const members =
              rooms.get(chat) ??
              db
                .query<{ sender: string }, [string]>(
                  "select distinct sender from messages where chat = ? and fromMe = 0 and sender is not null"
                )
                .all(chat)
                .map((r) => r.sender);
            return [
              {
                chat,
                isGroup: isBridgedGroup(ctx.source, db, chat, members, bridges),
                last,
                lastIncoming: incoming
                  ? {
                      at: incoming.at,
                      id: archivedMessageId(
                        ctx.source,
                        incoming.chat,
                        incoming.id
                      ),
                    }
                  : null,
                members,
                name: shownChatNameOf(name),
                reactionsToHim: keys
                  .flatMap((k) => readReactionsToHim(ctx, db, k, last.at))
                  .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
              },
            ];
          };
          return chatListOf(chats, summaryOf);
        },
        []
      ),
    chatOfRoom: (room) => (isPortalRoom(ctx, room) ? room : undefined),
    end: () =>
      withArchive(
        ctx,
        (db) =>
          readTablesEnd(
            db,
            CHANGED_TABLES.map(([t]) => t)
          ),
        {}
      ),
    fileOf: (_chat, id, part) => readFile(ctx, id, part),
    messagesById: (wanted) =>
      withArchive(
        ctx,
        (db) => {
          const history = asReadOf(readHomeserverRooms(synapse));
          const canonical = keyOf(ctx);
          const pairs = JSON.stringify(
            wanted.map((r) => {
              const { stored, stream } = storedOf(ctx, r.id);
              return { chat: stored, id: stream };
            })
          );
          const rows = db
            .query<MessageRow, [string]>(
              `${VISIBLE} and (m.chat, m.id) in (select json_extract(value, '$.chat'), json_extract(value, '$.id') from json_each(?1)) and ${history}`
            )
            .all(pairs);
          return [...Map.groupBy(rows, (r) => r.chat)].flatMap(
            ([stored, group]) =>
              messagesOf(ctx, db, history, canonical(stored), group)
          );
        },
        []
      ),
    page: (chat, at, limit) =>
      withArchive(
        ctx,
        (db) => {
          const history = asReadOf(readHomeserverRooms(synapse));
          return pageOf(
            at,
            limit,
            (side) => readSide(ctx, db, history, chat, side),
            (id) => cursorOf(ctx, db, id)
          );
        },
        []
      ),
    readChatKeyOf: () => keyOf(ctx),
    readEvents: (chat, since, before) =>
      withArchive(
        ctx,
        () =>
          keysOf(ctx, chat)
            .flatMap((key) =>
              readBridged(network, since, before, {
                archive,
                chat: key,
                synapse,
              })
            )
            .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
        []
      ),
    readThrough: (chats) =>
      withArchive(
        ctx,
        (db) =>
          readBridgedThrough(ctx.source, db, synapse, chats, bridges, (chat) =>
            keysOf(ctx, chat)
          ),
        new Map()
      ),
    titleBefore: archivedTitleReader({
      archive,
      chatsOf: (chat: string) => keysOf(ctx, chat),
      extraSqlOf: (): string => asReadOf(readHomeserverRooms(synapse)),
      source: ctx.source,
    }),
    versions: (_chat, id) => readVersions(ctx, id),
  };
}
