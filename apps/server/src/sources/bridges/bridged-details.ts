import { z } from "zod";

import { parseJsonWith } from "../../core/json";
import type { BridgedChatRows, MessageDetail } from "../archive/archive-store";
import { OWNER } from "../matrix/matrix-homeserver";
import { instagramTitleOf } from "../shared/networks";

// What a bridged archive keeps beside its messages (docs/SCHEMA.md): chat reactions, stickers (an `m.sticker` is no
// message: never a `messages` row, so nothing of it reaches units) and message details. The live copier writes them in
// its own transaction (`copyBridged`); a one-time backfill fills them for the events it copied before they existed.

/** An event of the homeserver, as the copier reads it. */
export interface MatrixEvent {
  id: string;
  json: string;
  room: string;
  sender: string;
  stream: number;
  ts: number;
  type: string;
}

/** The event types the copier reads: messages and their redactions, and the chat rows beside them. */
export const COPIED_TYPES =
  "('m.room.message', 'm.room.redaction', 'm.sticker', 'm.reaction')";

/** A message version's content, as far as its details go. */
export interface DetailsContent {
  "com.beeper.meta.full_post_title"?: string;
  "com.beeper.linkpreviews"?: {
    matched_url?: string;
    "og:description"?: string;
    "og:image"?: string;
    "og:image:type"?: string;
    "og:title"?: string;
    "og:url"?: string;
  }[];
  external_url?: string;
  info?: {
    "fi.mau.gif"?: boolean;
    "fi.mau.loop"?: boolean;
    thumbnail_url?: string;
  };
  "m.new_content"?: Omit<DetailsContent, "m.new_content" | "m.relates_to">;
  "m.relates_to"?: { "m.in_reply_to"?: { event_id?: string } };
  "org.matrix.msc3245.voice"?: object;
}

/**
 * A message's file type as Life reads it: an `m.audio` message's file is audio whatever container type its bridge wrote
 * (Instagram's voice notes come as `video/mp4`), so every reader hears it as a voice note. Any other as it is.
 */
export const bridgedMimeOf = (type: string, mime: string | undefined) =>
  type === "m.audio" && mime?.startsWith("audio/") !== true
    ? `audio/${mime?.split("/")[1] ?? "octet-stream"}`
    : mime;

export const noChatRows = (): BridgedChatRows => ({
  details: [],
  reactions: [],
  stickers: [],
});

/** A sender as a bridged archive keeps it: a ghost's network id (`@<prefix><id>:server` -> `<id>`), anyone else whole. */
export const bridgedHandleOf = (sender: string, prefix: string) =>
  sender.startsWith(prefix)
    ? (sender.slice(prefix.length).split(":")[0] ?? sender)
    : sender;

/**
 * A sender as the archive stores it: his own Matrix user (what he sends from the real app once double puppeting is on)
 * as his ghost on that network (`self`), so his sender reads exactly as before double puppeting.
 */
export const storedSenderOf = (sender: string, self: string) =>
  sender === OWNER ? self : sender;

interface Ctx {
  bot: string;
  find: (id: string) => MatrixEvent | null;
  isChat: (room: string) => boolean;
  mine: Set<string>;
  prefix: string;
  seenAt: string;
  self: string;
}

const contentOf = (e: MatrixEvent) => matrixEventJsonOf(e.json).content ?? {};

const reactionRelatesSchema = z.object({
  event_id: z.string().min(1),
  key: z.string().min(1),
});

const stickerInfoSchema = z.object({
  h: z.unknown().optional(),
  mimetype: z.unknown().optional(),
  size: z.unknown().optional(),
  w: z.unknown().optional(),
});

/** A chat reaction's or sticker's row from its event, `removed` 1 for its redaction's; none for the bridge's own room. */
function rowOf(e: MatrixEvent, ctx: Ctx, removed: number) {
  if (e.sender === ctx.bot || !ctx.isChat(e.room)) {
    return undefined;
  }
  const c = contentOf(e);
  const head = {
    at: new Date(e.ts).toISOString(),
    chat: e.room,
    eventId: e.id,
    fromMe: ctx.mine.has(e.sender) ? 1 : 0,
    removed,
    seenAt: ctx.seenAt,
    sender: bridgedHandleOf(storedSenderOf(e.sender, ctx.self), ctx.prefix),
  };
  if (e.type === "m.reaction") {
    const on = reactionRelatesSchema.safeParse(c["m.relates_to"]);
    return on.success
      ? {
          reaction: { ...head, key: on.data.key, onEventId: on.data.event_id },
        }
      : undefined;
  }
  const parsedInfo = stickerInfoSchema.safeParse(c.info);
  const info = parsedInfo.success ? parsedInfo.data : {};
  const file = {
    h: info.h ?? null,
    mime: info.mimetype ?? null,
    name: c.filename ?? null,
    size: info.size ?? null,
    url: c.url ?? null,
    w: info.w ?? null,
  };
  return {
    sticker: {
      ...head,
      alt: typeof c.body === "string" ? c.body : null,
      file: JSON.stringify(file),
      stream: e.stream,
    },
  };
}

/**
 * Adds a chat reaction or sticker event (or its redaction, as its row with `removed` 1) to `rows`; whether `e` was one,
 * so the copier never reads it as a message.
 */
export function addChatRowOf(e: MatrixEvent, ctx: Ctx, rows: BridgedChatRows) {
  const isChatRow = (t: string) => t === "m.reaction" || t === "m.sticker";
  const rawRedacts = contentOf(e).redacts;
  const target =
    e.type === "m.room.redaction"
      ? ctx.find(
          matrixEventJsonOf(e.json).redacts ??
            (typeof rawRedacts === "string" ? rawRedacts : "")
        )
      : e;
  if (!(target && isChatRow(target.type))) {
    return false;
  }
  const made = rowOf(target, ctx, target === e ? 0 : 1);
  if (made?.reaction) {
    rows.reactions.push(made.reaction);
  }
  if (made?.sticker) {
    rows.stickers.push(made.sticker);
  }
  return true;
}

/** An original's kind beside text: a GIF (or a looped video), a voice note, else none. */
function kindOf(
  content: DetailsContent,
  info: DetailsContent["info"]
): string | null {
  if (info?.["fi.mau.gif"] === true || info?.["fi.mau.loop"] === true) {
    return "gif";
  }
  return content["org.matrix.msc3245.voice"] ? "voice" : null;
}

/** An Instagram post shared with its picture: its own link and whole title (its message's text cuts it), as a link preview. */
const sharedPostOf = (c: DetailsContent) =>
  c.external_url !== undefined && instagramTitleOf(c.external_url) !== undefined
    ? {
        matched_url: c.external_url,
        "og:title": c["com.beeper.meta.full_post_title"],
      }
    : undefined;

/** A link preview as the details row keeps it (JSON), none without one. */
const previewOf = (
  link:
    | NonNullable<DetailsContent["com.beeper.linkpreviews"]>[number]
    | undefined
) =>
  link
    ? JSON.stringify({
        description: link["og:description"] ?? null,
        image: link["og:image"] ?? null,
        title: link["og:title"] ?? null,
        url: link.matched_url ?? link["og:url"] ?? null,
      })
    : null;

/**
 * A message version's details row, none when it carries none and is no edit.
 * `e` is the version's event, `original` the message's. An edit (`m.replace`) never repeats the reply or the kind, so
 * those come from the original only; its preview and thumbnail are its new content's.
 */
export function versionDetailsOf(
  e: MatrixEvent,
  original: MatrixEvent,
  content: DetailsContent,
  seenAt: string
): MessageDetail | undefined {
  const isEdit = e.id !== original.id;
  const shown = content["m.new_content"] ?? content;
  const info = shown.info ?? content.info;
  const replyTo = isEdit
    ? null
    : (content["m.relates_to"]?.["m.in_reply_to"]?.event_id ?? null);
  const kind = isEdit ? null : kindOf(content, info);
  const preview = previewOf(
    (shown["com.beeper.linkpreviews"] ??
      content["com.beeper.linkpreviews"])?.[0] ??
      sharedPostOf({ ...content, ...shown })
  );
  const thumbnail = info?.thumbnail_url ?? null;
  if (
    !isEdit &&
    (replyTo === null || replyTo === "") &&
    kind === null &&
    preview === null &&
    (thumbnail === null || thumbnail === "")
  ) {
    return undefined;
  }
  return {
    chat: original.room,
    editedAt: isEdit ? new Date(e.ts).toISOString() : null,
    key: original.id,
    kind,
    preview,
    replyTo,
    seenAt,
    stream: e.stream,
    thumbnail,
  };
}

export const matrixEventJsonSchema = z.object({
  content: z.record(z.string(), z.unknown()).optional(),
  redacts: z.string().optional(),
});

export const matrixEventJsonOf = (json: string) =>
  parseJsonWith(json, matrixEventJsonSchema, "matrix event json");
