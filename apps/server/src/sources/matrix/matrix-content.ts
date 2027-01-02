import { sizeWords } from "../../core/size-words";
import type {
  ChatTakes,
  FormattingFeature,
  Outgoing,
} from "../shared/chat-contract";
import { FORMATTING_FEATURES } from "../shared/chat-contract";
import { takesProblemOf } from "../shared/chat-takes";
import type { FormattingSyntax } from "../shared/format-message";
import { formatMatrixMessage } from "../shared/format-message";

// What a bridge's room takes, and a draft as the event it becomes (`matrixSend`, `sources/matrix/matrix-send.ts`): both pure.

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
const takesFull = (level?: number) => (level ?? 0) >= 2;
const LIST_FEATURES = new Set<FormattingFeature>([
  "unordered_list",
  "ordered_list",
]);

/**
 * Formatting features a room supports from its bridge's `com.beeper.room_features.formatting`: level >= 2 for rich
 * features (so WhatsApp's partial `headers: 1` and `inline_link: 1` degrade cleanly rather than claiming native
 * headings/hyperlinks), and level >= 1 for lists (Telegram's level 1 renders native bullet/numbered lists).
 */
export function roomFormattingOf(
  f?: RoomFeatures
): FormattingFeature[] | undefined {
  const fmt = f?.formatting;
  if (!fmt) {
    return undefined;
  }
  const out = FORMATTING_FEATURES.filter((key) =>
    LIST_FEATURES.has(key) ? takes(fmt[key]) : takesFull(fmt[key])
  );
  return out.length > 0 ? out : undefined;
}

/**
 * Live room features intersected with the formatting features approved on a draft.
 * Absent or empty `approved` is ALWAYS plain (`[]`) so a plain/unknown-room approval can never upgrade to rich HTML.
 */
export function effectiveFormattingOf(
  live?: RoomFeatures,
  approved?: readonly FormattingFeature[]
): FormattingFeature[] {
  if (!approved || approved.length === 0) {
    return [];
  }
  const current = roomFormattingOf(live) ?? [];
  const allowed = new Set(approved);
  return current.filter((key) => allowed.has(key));
}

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
  takes(level) && {
    ...(limits.maxAgeS === undefined ? {} : { maxAgeS: limits.maxAgeS }),
    ...(limits.maxCount === undefined ? {} : { maxCount: limits.maxCount }),
  };

/**
 * What a room takes besides text, from its features: none of it when its bridge never said. His typing and read
 * receipts reach only a room his account `isJoined`.
 */
export function chatTakesOf(f?: RoomFeatures, isJoined = false): ChatTakes {
  const formatting = roomFormattingOf(f);
  return {
    edit: windowOf(f?.edit, {
      maxAgeS: f?.edit_max_age,
      maxCount: f?.edit_max_count,
    }),
    file: Object.values(f?.file ?? {}).some((ff) =>
      Object.values(ff.mime_types ?? {}).some(takes)
    ),
    ...(formatting ? { formatting } : {}),
    mentions: takes(f?.formatting?.user_link),
    reaction:
      takes(f?.reaction) &&
      (f?.allowed_reactions !== undefined && f.allowed_reactions.length > 0
        ? f.allowed_reactions
        : true),
    readReceipts: isJoined && f?.read_receipts === true,
    reply: takes(f?.reply),
    typing: isJoined && f?.typing_notifications === true,
    unsend: windowOf(f?.delete, { maxAgeS: f?.delete_max_age }),
  };
}

/** What of a draft's files the room can't take: a kind, a size, words with the first (its caption). */
function fileProblemOf(
  d: Outgoing,
  f?: RoomFeatures
): `this chat ${string}` | undefined {
  for (const file of d.files ?? []) {
    const ff = f?.file?.[msgtypeOf(file.mime)];
    const types = ff?.mime_types ?? {};
    if (
      !(
        ff &&
        takes(
          types[file.mime] ??
            types[`${file.mime.split("/")[0]}/*`] ??
            types["*/*"]
        )
      )
    ) {
      return `this chat takes no ${file.mime} files`;
    }
    if (
      ff.max_size !== undefined &&
      ff.max_size > 0 &&
      file.size > ff.max_size
    ) {
      return `this chat takes files up to ${sizeWords(ff.max_size)}`;
    }
    if (
      file === d.files?.[0] &&
      d.text !== undefined &&
      d.text !== "" &&
      !takes(ff.caption)
    ) {
      return "this chat takes no caption on a file: send the text as its own card";
    }
  }
  return undefined;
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
  if (
    !f &&
    ((d.onMessage !== undefined && d.onMessage !== "") || d.files || d.mentions)
  ) {
    return "this chat takes text only: its bridge hasn't said what else it takes (a chat opened and used on the bridge does)";
  }
  return takesProblemOf(d, chatTakesOf(f)) ?? fileProblemOf(d, f);
}

/**
 * The event content one part of a draft becomes (`partsOf`): a reaction on `target`; else a text or a file (its caption
 * in `body`, its name in `filename`, uploaded as `mxc`), replying to `target` when it is one, with capability-gated
 * Matrix HTML in `formatted_body` (from live `features` intersected with approved `d.formatting`) and only visibly
 * matched `users` as links and in `m.mentions`.
 */
export function contentOf(
  d: Outgoing,
  {
    features,
    mxc,
    syntax = "markdown",
    target,
    users,
  }: {
    features?: RoomFeatures;
    mxc?: string;
    syntax?: FormattingSyntax;
    target?: string;
    users: string[];
  }
) {
  if (d.reaction !== undefined && d.reaction !== "") {
    return {
      "m.relates_to": {
        event_id: target,
        key: d.reaction,
        rel_type: "m.annotation",
      },
    };
  }
  const file = d.files?.[0];
  // Absent/empty approved formatting means the draft was approved as plain text (already normalized at ask time for
  // proposals, or verbatim for typed/forwarded/hand-edited): never re-parse as Markdown at delivery.
  const isApprovedPlain = !d.formatting || d.formatting.length === 0;
  const formatted =
    d.text !== undefined && d.text !== ""
      ? formatMatrixMessage(d.text, {
          features: effectiveFormattingOf(features, d.formatting),
          mentions: d.mentions,
          preserveLiteral: isApprovedPlain || (d.preserveLiteral ?? true),
          syntax,
          users,
        })
      : undefined;
  return {
    body: formatted ? formatted.body : file?.name,
    ...(file
      ? {
          filename: file.name,
          info: { mimetype: file.mime, size: file.size },
          msgtype: msgtypeOf(file.mime),
          url: mxc,
        }
      : { msgtype: "m.text" }),
    ...(formatted?.formattedBody !== undefined
      ? {
          format: "org.matrix.custom.html",
          formatted_body: formatted.formattedBody,
          ...(formatted.matchedUsers.length > 0
            ? { "m.mentions": { user_ids: formatted.matchedUsers } }
            : {}),
        }
      : {}),
    ...(target !== undefined && target !== ""
      ? { "m.relates_to": { "m.in_reply_to": { event_id: target } } }
      : {}),
  };
}

/**
 * The `m.replace` edit event content for `matrixSend.edit`: capability-gated `m.new_content` plus MSC2676 `* `
 * top-level fallback (`body` and optional `formatted_body`).
 */
export function editContentOf(
  text: string,
  event: string,
  {
    features,
    formatting,
    preserveLiteral = true,
    syntax = "markdown",
  }: {
    features?: RoomFeatures;
    formatting?: readonly FormattingFeature[];
    preserveLiteral?: boolean;
    syntax?: FormattingSyntax;
  }
) {
  const isApprovedPlain = !formatting || formatting.length === 0;
  const formatted = formatMatrixMessage(text, {
    features: effectiveFormattingOf(features, formatting),
    preserveLiteral: isApprovedPlain || preserveLiteral,
    syntax,
  });
  const newContent = {
    body: formatted.body,
    msgtype: "m.text" as const,
    ...(formatted.formattedBody !== undefined
      ? {
          format: "org.matrix.custom.html" as const,
          formatted_body: formatted.formattedBody,
        }
      : {}),
  };
  return {
    body: formatted.body,
    event: {
      body: `* ${formatted.body}`,
      ...(formatted.formattedBody !== undefined
        ? {
            format: "org.matrix.custom.html" as const,
            formatted_body: `* ${formatted.formattedBody}`,
          }
        : {}),
      "m.new_content": newContent,
      "m.relates_to": { event_id: event, rel_type: "m.replace" as const },
      msgtype: "m.text" as const,
    },
  };
}
