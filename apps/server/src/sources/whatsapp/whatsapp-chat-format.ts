import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import type { ChatFile, ChatMessage } from "../../wire/chat-message";
import { stickerFormatOf, UnavailableContent } from "../../wire/chat-message";
import { messageDetailsOf } from "../archive/archive-store";
import { archiveDb, archivedMessageId } from "../archive/archived";
import {
  chatFileKindOf,
  kindOfFiles,
  parseChatJson,
  StoredChatPreview,
  textVersionsOf,
} from "../shared/chat-reads";
import { fileMimeOf, withoutForwardedLine } from "../shared/normalize";
import { phoneCallOf, SENT_AS } from "./whatsapp";
import { readWhatsappReactions } from "./whatsapp-reactions";
import type { WhatsappRow } from "./whatsapp-window";

/** WhatsApp allows an edit for 15 minutes; a version copied later than this after its message was not seen live. */
const EDIT_SEEN_LIVE_MS = 20 * 60 * 1000;

// What a row of any other type is comes from its file, if any. Type 1 a photo, 2 a video, 3 a voice note, 7 a link, 8 a document, 11 a GIF, 15 a sticker, 59 a call.
const KINDS: Record<number, ChatMessage["kind"]> = {
  1: "photo",
  2: "video",
  3: "voice",
  7: "link",
  8: "file",
  11: "gif",
  15: "sticker",
  59: "call",
};
export const STICKER = 15;
const DOCUMENT = 8;
const CALL = 59;

export interface Ctx {
  archive: string;
  bridges: string;
  whatsapp?: string;
}

interface Details {
  kind: string | null;
  preview: string | null;
  replyTo: string | null;
}

export const withWhatsappReadArchive = <T>(
  ctx: Ctx,
  read: (db: Database) => T,
  none: T
): T =>
  withReadOnlyDb(
    archiveDb("whatsapp", ctx.archive),
    read,
    none,
    messageDetailsOf("id")
  );

export const WHATSAPP_STORE_SHAPE: StoreShape = {
  ZWACHATSESSION: ["Z_PK", "ZCONTACTJID"],
  ZWAMESSAGE: ["Z_PK", "ZCHATSESSION", "ZISFROMME", "ZMESSAGEDATE"],
};

/** The app's own store, read-only; none when it isn't on this Mac. */
export const withWhatsappStore = <T>(
  ctx: Ctx,
  read: (db: Database) => T,
  none: T
): T =>
  ctx.whatsapp === undefined
    ? none
    : withReadOnlyDb(
        join(ctx.whatsapp, "ChatStorage.sqlite"),
        read,
        none,
        undefined,
        { shape: WHATSAPP_STORE_SHAPE, store: "whatsapp" }
      );

/**
 * Why a row with nothing to draw can't be shown. Type 5 is a location and 12 a message WhatsApp gave only his phone, its
 * details' kind saying why when the bridge does; the other types' meanings are not proven, so they are not named.
 */
function unavailableOf(
  r: WhatsappRow,
  reason: string | null | undefined
): UnavailableContent {
  if (r.type === STICKER) {
    return { kind: "sticker", reason: "failed" };
  }
  if (r.type === 5) {
    return { kind: "location", reason: "unsupported" };
  }
  return {
    kind: "message",
    reason:
      r.type === 12
        ? UnavailableContent.shape.reason.catch("withheld").parse(reason)
        : "unsupported",
  };
}

/** A row's file as the page serves it, the one `read` makes (`readWhatsapp`), with what the chat page needs beside. */
export function fileOfRow(
  ctx: Ctx,
  r: WhatsappRow,
  isGif = r.type === 11
): ChatFile | undefined {
  if (r.media === "" && r.type !== DOCUMENT && !(r.type in SENT_AS)) {
    return undefined;
  }
  const mime =
    fileMimeOf(r.media ? Bun.file(r.media).type : SENT_AS[r.type]) || "";
  const path = join(ctx.archive, "media", r.media);
  const present = r.media !== "" && existsSync(path);
  return {
    kind: chatFileKindOf(mime, {
      gif: isGif,
      sticker: r.type === STICKER,
      voice: r.type === 3,
    }),
    mime,
    ...(r.name ? { name: r.name } : {}),
    ...(present ? { path } : {}),
    present,
    ref: `whatsapp:${r.chat}/${r.id}`,
  };
}

/** A message's edit: its text versions counted, at its newest version's copy, approximate when copied too late to be live. */
function editedOf(r: WhatsappRow, rows: { seenAt: string; text: string }[]) {
  if (r.type === DOCUMENT) {
    return null;
  }
  const versions = textVersionsOf(rows);
  const last = versions.at(-1);
  if (!(last && versions.length > 1)) {
    return null;
  }
  return {
    approximate: Date.parse(last.seenAt) > Date.parse(r.at) + EDIT_SEEN_LIVE_MS,
    at: last.seenAt,
    versions: versions.length,
  };
}

/** A call row's line: its length (none when picked up on another device), missed when no one picked up. */
const callOf = (r: WhatsappRow): ChatMessage["call"] => {
  if (r.type !== CALL) {
    return null;
  }
  const call = r.call ? phoneCallOf(r.call) : { video: false };
  const seconds = call.answeredElsewhere ? null : (call.seconds ?? null);
  return { missed: seconds === 0, seconds, video: call.video };
};

/** A row as its chat message, with its details and its deletion read beside it. */
function messageOf(
  ctx: Ctx,
  chat: string,
  sender: (jid: string) => string,
  r: WhatsappRow,
  details: Details[],
  versions: { seenAt: string; text: string }[],
  deletedAt: string | null
): ChatMessage {
  const preview = parseChatJson(
    details.findLast((d) => d.preview !== null && d.preview !== "")?.preview,
    StoredChatPreview.nullable(),
    null
  );
  const kept = details.find((d) => d.kind !== null)?.kind;
  const isGif = r.type === 11 || kept === "gif";
  const file = fileOfRow(ctx, r, isGif);
  const isSticker = r.type === STICKER;
  const format = stickerFormatOf(file?.mime, r.media);
  const replyTo = details.find((d) => d.replyTo !== null)?.replyTo;
  const files = file && !isSticker ? [file] : [];
  const link = preview && {
    description: preview.description,
    hasImage: preview.image !== null,
    title: preview.title,
    url: preview.url,
  };
  const kind = isGif
    ? "gif"
    : (KINDS[r.type] ?? kindOfFiles(files, link !== null));
  const text = withoutForwardedLine(r.text);
  const isBlank = isSticker
    ? file?.present !== true
    : text === "" && files.length === 0 && link === null && r.type !== CALL;
  return {
    at: r.at,
    call: callOf(r),
    chat,
    deleted: deletedAt !== null && deletedAt !== "" ? { at: deletedAt } : null,
    delivery: null,
    edited: editedOf(r, versions),
    files,
    fromMe: r.fromMe === 1,
    id: archivedMessageId("whatsapp", r.chat, r.id),
    kind,
    link,
    reactions: [],
    replyTo:
      replyTo !== null && replyTo !== undefined && replyTo !== ""
        ? archivedMessageId("whatsapp", r.chat, replyTo)
        : null,
    sender: r.fromMe ? "me" : sender(r.sender ?? ""),
    senderName: null,
    sticker: isSticker
      ? { alt: null, animated: format !== "image", format }
      : null,
    text,
    ...(isBlank ? { unavailable: unavailableOf(r, kept) } : {}),
  };
}

/** A page's details and versions read together, never one SQLite call per message. */
export function whatsappMessagesOf(
  ctx: Ctx,
  db: Database,
  rows: WhatsappRow[],
  chatOf: (r: WhatsappRow) => string,
  sender: (jid: string) => string
) {
  if (!rows.length) {
    return [];
  }
  const reactions = Map.groupBy(
    readWhatsappReactions(
      ctx.whatsapp,
      {
        wanted: rows.map((r) => ({ chat: r.chat, id: String(r.id) })),
      },
      ctx
    ),
    (r) => JSON.stringify([r.chat, r.onId])
  );
  const wanted = JSON.stringify(
    rows.map((r) => ({
      at: r.at,
      chat: r.chat,
      fromMe: r.fromMe,
      id: String(r.id),
    }))
  );
  const pairOf = (r: { chat: string; id: string | number }) =>
    JSON.stringify([r.chat, String(r.id)]);
  const details = Map.groupBy(
    db
      .query<Details & { chat: string; id: string }, [string]>(
        `select d.chat, d.id, d.replyTo, d.kind, d.preview from json_each(?) w cross join message_details d
      on d.chat = json_extract(w.value, '$.chat') and d.id = json_extract(w.value, '$.id') order by d.stream`
      )
      .all(wanted),
    pairOf
  );
  const versions = Map.groupBy(
    db
      .query<
        { chat: string; id: string; text: string; seenAt: string },
        [string]
      >(
        `select m.chat, m.id, m.text, m.seenAt from json_each(?) w cross join messages m
      on m.chat = json_extract(w.value, '$.chat') and m.id = json_extract(w.value, '$.id')
      where m.type not in (6, 14) order by m.rowid`
      )
      .all(wanted),
    pairOf
  );
  const deleted = new Map(
    rows
      .filter((r) => r.deleted)
      .map((r) => [
        pairOf(r),
        db
          .query<{ at: string | null }, [string, string, string, number]>(
            `select min(seenAt) as at from messages where chat is ? and type = 14 and
              (id = 'bridge-delete:' || ? or (id not glob 'bridge-delete:*' and at = ? and fromMe = ?))`
          )
          .get(r.chat, String(r.id), r.at, r.fromMe)?.at ?? null,
      ])
  );
  return rows.map((r) => ({
    ...messageOf(
      ctx,
      chatOf(r),
      sender,
      r,
      details.get(pairOf(r)) ?? [],
      versions.get(pairOf(r)) ?? [],
      deleted.get(pairOf(r)) ?? null
    ),
    reactions: (reactions.get(pairOf(r))?.[0]?.reactions ?? []).map(
      (reaction) => ({
        fromMe: reaction.fromMe,
        key: reaction.key,
        sender: reaction.fromMe ? "me" : sender(reaction.sender),
      })
    ),
  }));
}

export const latestChatRowOf = <
  T extends { at: string; chat: string; row: number },
>(
  rows: T[]
) =>
  rows
    .sort(
      (a, b) =>
        Date.parse(b.at) - Date.parse(a.at) ||
        a.chat.localeCompare(b.chat) ||
        a.row - b.row
    )
    .at(0);
