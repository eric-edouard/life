import { takesProblemOf } from "./chat-takes";
import type { ChatTakes, Outgoing } from "./contract";

// What a bridge's room takes, and a draft as the event it becomes (`matrixSend`, `sources/matrix-send.ts`): both pure.

/**
 * What a room takes, as its bridge states it in the room's `com.beeper.room_features` event (mautrix's `RoomFeatures`,
 * `event/capabilities.go`): a level of 1 or more is supported. The bridge is the one place that knows, per room.
 */
export interface RoomFeatures {
  allowed_reactions?: string[];
  /** Whether a message may be deleted for everyone, and up to how old, in seconds (none: any age). */
  delete?: number;
  delete_max_age?: number;
  /** Whether his message may be edited, up to how old (seconds) and how many times. */
  edit?: number;
  edit_max_age?: number;
  edit_max_count?: number;
  /** By the message type a file goes as (`msgtypeOf`). */
  file?: Record<
    string,
    {
      caption?: number;
      max_size?: number;
      /** By mime type; a wildcard (`image` of any subtype, then any type) counts too. */
      mime_types?: Record<string, number>;
    }
  >;
  formatting?: Record<string, number>;
  reaction?: number;
  read_receipts?: boolean;
  reply?: number;
  typing_notifications?: boolean;
}

const takes = (level?: number) => (level ?? 0) >= 1;

/** The message type a file goes as. */
export function msgtypeOf(mime: string) {
  const [kind] = mime.split("/");
  return kind === "image" || kind === "video" || kind === "audio"
    ? `m.${kind}`
    : "m.file";
}

/** An act on his sent message (`ChatTakes.edit`, `unsend`): false unless `level` takes it, else its limits given. */
const windowOf = (
  level: number | undefined,
  limits: { maxAgeS?: number; maxCount?: number }
) =>
  takes(level) &&
  (Object.fromEntries(
    Object.entries(limits).filter(([, v]) => v !== undefined)
  ) as typeof limits);

/**
 * What a room takes besides text, from its features: none of it when its bridge never said. His typing and read
 * receipts reach only a room his account `isJoined`.
 */
export function chatTakesOf(f?: RoomFeatures, isJoined = false): ChatTakes {
  return {
    edit: windowOf(f?.edit, {
      maxAgeS: f?.edit_max_age,
      maxCount: f?.edit_max_count,
    }),
    file: Object.values(f?.file ?? {}).some((ff) =>
      Object.values(ff.mime_types ?? {}).some(takes)
    ),
    mentions: takes(f?.formatting?.user_link),
    reaction:
      takes(f?.reaction) &&
      (f?.allowed_reactions?.length ? f.allowed_reactions : true),
    readReceipts: isJoined && f?.read_receipts === true,
    reply: takes(f?.reply),
    typing: isJoined && f?.typing_notifications === true,
    unsend: windowOf(f?.delete, { maxAgeS: f?.delete_max_age }),
  };
}

/** What of a draft's files the room can't take: a kind, a size, words with the first (its caption). */
function fileProblemOf(d: Outgoing, f?: RoomFeatures) {
  for (const file of d.files ?? []) {
    const ff = f?.file?.[msgtypeOf(file.mime)];
    const types = ff?.mime_types ?? {};
    const level =
      types[file.mime] ?? types[`${file.mime.split("/")[0]}/*`] ?? types["*/*"];
    if (!(ff && takes(level))) {
      return `this chat takes no ${file.mime} files`;
    }
    if (ff.max_size && file.bytes.length > ff.max_size) {
      return `this chat takes files up to ${ff.max_size} bytes`;
    }
    if (file === d.files?.[0] && d.text && !takes(ff.caption)) {
      return "this chat takes no caption on a file: send the text as its own card";
    }
  }
}

/**
 * The messages a draft goes as, in order: its text (its reply, its mentions) with its first file, as its caption; then
 * each next file alone.
 */
export const partsOf = (d: Outgoing): Outgoing[] => [
  { ...d, ...(d.files ? { files: d.files.slice(0, 1) } : {}) },
  ...(d.files ?? []).slice(1).map((f) => ({ chat: d.chat, files: [f] })),
];

/** What of a draft the room can't take, in words for the asking agent; none when it takes all of it. */
export function featureProblemOf(d: Outgoing, f?: RoomFeatures) {
  if (!f && (d.onMessage || d.files || d.mentions)) {
    return "this chat takes text only: its bridge hasn't said what else it takes (a chat opened and used on the bridge does)";
  }
  return takesProblemOf(d, chatTakesOf(f)) ?? fileProblemOf(d, f);
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Where each mention's `@name` stands in `text`, in order: each searched after the one before, and a name only whole
 * (`@Ann` isn't in `@Anna`). A mention with none is missing from the end of the list. The one place that finds them:
 * the rules and the message sent both use it, so they never disagree.
 */
export function mentionsAt(text: string, mentions: { name: string }[]) {
  const found: { at: number; length: number }[] = [];
  let from = 0;
  for (const m of mentions) {
    const tag = `@${m.name}`;
    let at = text.indexOf(tag, from);
    while (at >= 0 && WORD_CHAR.test(text[at + tag.length] ?? "")) {
      at = text.indexOf(tag, at + 1);
    }
    if (at < 0) {
      break;
    }
    found.push({ at, length: tag.length });
    from = at + tag.length;
  }
  return found;
}

const escaped = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("\n", "<br>");

/** `text` as HTML with each mention's `@name` (found by `mentionsAt`) a link to its Matrix user, the rest escaped. */
function htmlOf(text: string, mentions: { name: string }[], users: string[]) {
  let at = 0;
  let html = "";
  mentionsAt(text, mentions).forEach((m, i) => {
    html += `${escaped(text.slice(at, m.at))}<a href="https://matrix.to/#/${escaped(users[i] ?? "")}">${escaped(text.slice(m.at, m.at + m.length))}</a>`;
    at = m.at + m.length;
  });
  return html + escaped(text.slice(at));
}

/**
 * The event content one part of a draft becomes (`partsOf`): a reaction on `target`; else a text or a file (its caption in `body`, its name in
 * `filename`, uploaded as `mxc`), replying to `target` when it is one, with its `users` (the Matrix users mentioned)
 * as links in `formatted_body` and in `m.mentions`.
 */
export function contentOf(
  d: Outgoing,
  { mxc, target, users }: { mxc?: string; target?: string; users: string[] }
) {
  if (d.reaction) {
    return {
      "m.relates_to": {
        event_id: target,
        key: d.reaction,
        rel_type: "m.annotation",
      },
    };
  }
  const file = d.files?.[0];
  return {
    body: d.text ?? file?.name,
    ...(file
      ? {
          filename: file.name,
          info: { mimetype: file.mime, size: file.bytes.length },
          msgtype: msgtypeOf(file.mime),
          url: mxc,
        }
      : { msgtype: "m.text" }),
    ...(d.text && d.mentions
      ? {
          format: "org.matrix.custom.html",
          formatted_body: htmlOf(d.text, d.mentions, users),
          "m.mentions": { user_ids: users },
        }
      : {}),
    ...(target
      ? { "m.relates_to": { "m.in_reply_to": { event_id: target } } }
      : {}),
  };
}
