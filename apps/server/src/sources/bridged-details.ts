import type { Database, SQLQueryBindings } from "bun:sqlite";
import { insertAll, insertDetails } from "./archived";
import { OWNER } from "./matrix-homeserver";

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
  "com.beeper.linkpreviews"?: {
    matched_url?: string;
    "og:description"?: string;
    "og:image"?: string;
    "og:title"?: string;
    "og:url"?: string;
  }[];
  info?: {
    "fi.mau.gif"?: boolean;
    "fi.mau.loop"?: boolean;
    thumbnail_url?: string;
  };
  "m.new_content"?: Omit<DetailsContent, "m.new_content" | "m.relates_to">;
  "m.relates_to"?: { "m.in_reply_to"?: { event_id?: string } };
  "org.matrix.msc3245.voice"?: object;
}

/** The rows one copy pass writes beside messages, each in its table's column order. */
export interface ChatRows {
  details: SQLQueryBindings[][];
  reactions: SQLQueryBindings[][];
  stickers: SQLQueryBindings[][];
}

export const noChatRows = (): ChatRows => ({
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

const contentOf = (e: MatrixEvent) =>
  ((JSON.parse(e.json) as { content?: object }).content ?? {}) as Record<
    string,
    unknown
  >;

/** A chat reaction's or sticker's row from its event, `removed` 1 for its redaction's; none for the bridge's own room. */
function rowOf(e: MatrixEvent, ctx: Ctx, removed: number) {
  if (e.sender === ctx.bot || !ctx.isChat(e.room)) {
    return;
  }
  const c = contentOf(e);
  const head = [e.room, e.id];
  const who = [
    bridgedHandleOf(storedSenderOf(e.sender, ctx.self), ctx.prefix),
    ctx.mine.has(e.sender) ? 1 : 0,
  ];
  const at = new Date(e.ts).toISOString();
  if (e.type === "m.reaction") {
    const on = c["m.relates_to"] as
      | { event_id?: string; key?: string }
      | undefined;
    return on?.event_id && on.key
      ? {
          row: [...head, on.event_id, ...who, on.key, at, removed, ctx.seenAt],
          table: "reactions" as const,
        }
      : undefined;
  }
  const info = (c.info ?? {}) as Record<string, unknown>;
  const file = {
    h: info.h ?? null,
    mime: info.mimetype ?? null,
    name: c.filename ?? null,
    size: info.size ?? null,
    url: c.url ?? null,
    w: info.w ?? null,
  };
  return {
    row: [
      ...[
        ...head,
        e.stream,
        ...who,
        at,
        (c.body as string | undefined) ?? null,
      ],
      ...[JSON.stringify(file), removed, ctx.seenAt],
    ],
    table: "stickers" as const,
  };
}

/**
 * Adds a chat reaction or sticker event (or its redaction, as its row with `removed` 1) to `rows`; whether `e` was one,
 * so the copier never reads it as a message.
 */
export function addChatRowOf(e: MatrixEvent, ctx: Ctx, rows: ChatRows) {
  const isChatRow = (t: string) => t === "m.reaction" || t === "m.sticker";
  const target =
    e.type === "m.room.redaction"
      ? ctx.find(
          (JSON.parse(e.json) as { redacts?: string }).redacts ??
            (contentOf(e).redacts as string | undefined) ??
            ""
        )
      : e;
  if (!(target && isChatRow(target.type))) {
    return false;
  }
  const made = rowOf(target, ctx, target === e ? 0 : 1);
  if (made) {
    rows[made.table].push(made.row);
  }
  return true;
}

/** An original's kind beside text: a GIF (or a looped video), a voice note, else none. */
function kindOf(
  content: DetailsContent,
  info: DetailsContent["info"]
): string | null {
  if (info?.["fi.mau.gif"] || info?.["fi.mau.loop"]) {
    return "gif";
  }
  return content["org.matrix.msc3245.voice"] ? "voice" : null;
}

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
 * A message version's details row (`messageDetailsOf("eventId")`'s columns), none when it carries none and is no edit.
 * `e` is the version's event, `original` the message's. An edit (`m.replace`) never repeats the reply or the kind, so
 * those come from the original only; its preview and thumbnail are its new content's.
 */
export function versionDetailsOf(
  e: MatrixEvent,
  original: MatrixEvent,
  content: DetailsContent,
  seenAt: string
): SQLQueryBindings[] | undefined {
  const isEdit = e.id !== original.id;
  const shown = content["m.new_content"] ?? content;
  const info = shown.info ?? content.info;
  const replyTo = isEdit
    ? null
    : (content["m.relates_to"]?.["m.in_reply_to"]?.event_id ?? null);
  const kind = isEdit ? null : kindOf(content, info);
  const preview = previewOf(
    (shown["com.beeper.linkpreviews"] ??
      content["com.beeper.linkpreviews"])?.[0]
  );
  const thumbnail = info?.thumbnail_url ?? null;
  if (!(isEdit || replyTo || kind || preview || thumbnail)) {
    return;
  }
  return [
    ...[original.room, original.id, e.stream],
    isEdit ? new Date(e.ts).toISOString() : null,
    ...[replyTo, kind, preview, thumbnail, seenAt],
  ];
}

/** Writes a pass's chat rows (inside the copier's transaction): reactions and stickers by their unique keys, details deduped. How many were new. */
export function insertChatRows(archive: Database, rows: ChatRows) {
  return (
    insertAll(
      archive,
      `insert or ignore into reactions (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rows.reactions
    ) +
    insertAll(
      archive,
      `insert or ignore into stickers (chat, eventId, stream, sender, fromMe, at, alt, file, removed, seenAt)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rows.stickers
    ) +
    insertDetails(archive, "eventId", rows.details)
  );
}
