import type { Database } from "bun:sqlite";

import { z } from "zod";

import { withReadOnlyDb } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import type {
  ChatFile,
  ChatMessage,
  ReactionToHim,
  UnavailableContent,
} from "../../wire/chat-message";
import { stickerFormatOf } from "../../wire/chat-message";
import {
  BRIDGED_CHAT_TABLES,
  messageDetailsOf,
} from "../archive/archive-store";
import {
  archiveDb,
  archivedMessageId,
  DELETED_OF_SHOWN,
  SHOWN_VERSIONS,
  wordsSqlOf,
} from "../archive/archived";
import { mediaOf } from "../matrix/matrix-homeserver";
import type { PageSide } from "../shared/chat-reads";
import {
  chatFileKindOf,
  kindOfFiles,
  parseChatJson,
  StoredChatPreview,
  textVersionsOf,
} from "../shared/chat-reads";
import type { CallNotice, Network } from "../shared/networks";
import { sentKindOf } from "../shared/networks";
import { fileMimeOf, idPartsOf } from "../shared/normalize";
import { CALL_CONTEXT, withCalls } from "./bridged-calls";
import { bridgedMimeOf } from "./bridged-details";
import { bridgedChatKeysOf, roomsNowOf } from "./bridged-rooms";

/** One bridged network's archive and homeserver, as its chat reads use them. */
export interface Ctx {
  archive: string;
  bridges: string;
  callOf?: (text: string) => CallNotice | undefined;
  linkTitleOf?: Network["linkTitleOf"];
  source: Network["name"];
  synapse: string;
  unavailableOf?: Network["unavailableOf"];
}

export interface MessageRow {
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

export interface StickerRow {
  alt: string | null;
  at: string;
  chat: string;
  eventId: string;
  file: string;
  fromMe: number;
  id: number;
  sender: string;
}

export interface DetailsRow {
  editedAt: string | null;
  eventId: string;
  kind: string | null;
  preview: string | null;
  replyTo: string | null;
  stream: number;
  thumbnail: string | null;
}

export const StoredFile = z.object({
  fileName: z.string().optional(),
  id: z.string(),
  mimeType: z.string().optional(),
  path: z.string().optional(),
});
export type StoredFile = z.infer<typeof StoredFile>;

export const StickerFile = z.object({
  mime: z.string().nullish(),
  name: z.string().nullish(),
  url: z.string().nullish(),
});

/** The version of each message `read` shows (`SHOWN_VERSIONS`), with when it was deleted. */
export const VISIBLE = `select m.id, m.eventId, m.chat, m.sender, m.senderName, m.fromMe, m.at, m.type, ${wordsSqlOf("m.text", "f.files")} as text, f.files,
    (select min(d.deletedSeenAt) ${DELETED_OF_SHOWN}) as deletedAt
  ${SHOWN_VERSIONS}`;

const isNotice = (type: string) => type.toLowerCase().includes("notice");

/** A keyset side's SQL over `alias`, ordered by `(at, key)`, its cursor bound as ?2 (at) and ?3 (key, a number). */
export function sideSql(side: PageSide, alias: string, key: string) {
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

export const withBridgedReadArchive = <T>(
  ctx: Ctx,
  read: (db: Database) => T,
  none: T
): T =>
  withReadOnlyDb(
    archiveDb(ctx.source, ctx.archive),
    read,
    none,
    `${BRIDGED_CHAT_TABLES}; ${messageDetailsOf("eventId")}`
  );

/** The key a message was archived under and its number there, from its id. */
export const storedOf = (ctx: Ctx, id: string) => {
  const parts = idPartsOf(ctx.source, id);
  return { stored: parts?.chat ?? "", stream: Number(parts?.key) };
};

export const keyOf = (ctx: Ctx) => {
  const rooms = roomsNowOf(ctx.source, ctx);
  return (key: string) => rooms.get(key) ?? key;
};

export const bridgedChatKeys = (ctx: Ctx, chat: string) =>
  bridgedChatKeysOf(chat, roomsNowOf(ctx.source, ctx));

/** A file the archive names (a message's, a sticker's, a preview image), at the homeserver's copy or an import's. */
export function bridgedChatFileOf(
  ctx: Ctx,
  f: StoredFile,
  is: { gif?: boolean; sticker?: boolean; voice?: boolean } = {}
): ChatFile {
  const path = f.path ?? mediaOf(f.id, ctx.synapse);
  const mime = fileMimeOf(f.mimeType, f.fileName, path);
  return {
    kind: chatFileKindOf(mime, is),
    mime,
    ...(f.fileName !== undefined && f.fileName !== ""
      ? { name: f.fileName }
      : {}),
    ...(path !== undefined && path !== "" ? { path } : {}),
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
  if (eventId === null || eventId === "") {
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

export const readMessageIdOfEvent = (
  ...args: Parameters<typeof readMessageOfEvent>
): string | null => readMessageOfEvent(...args)?.id ?? null;

/** The reactions to him that came after `at` and still stand, newest first (`ChatSummary.reactionsToHim`). */
export function readReactionsToHim(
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
  const editedAt = d.findLast(
    (x) => x.editedAt !== null && x.editedAt !== ""
  )?.editedAt;
  return {
    approximate: editedAt === null || editedAt === undefined || editedAt === "",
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
    bridgedChatFileOf(
      ctx,
      { ...f, mimeType: bridgedMimeOf(r.type, f.mimeType) },
      { gif: kind === "gif", voice: kind === "voice" }
    )
  );
  const preview = parseChatJson(
    d.findLast((x) => x.preview !== null && x.preview !== "")?.preview,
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
export function bridgedMessagesOf(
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
        .flatMap((of) => bridgedMessagesOf(ctx, db, history, chat, of))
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

/** A message's newest files, as stored. */
export const readFilesOf = (db: Database, chat: string, eventId: string) =>
  db
    .query<{ files: string }, [string, string]>(
      "select files from files where chat = ? and eventId = ? order by rowid desc limit 1"
    )
    .get(chat, eventId)?.files ?? null;
