import { z } from "zod";

const isoDateTime = z.iso.datetime({ offset: true });

// What a chat source's messaging reads give (`MessagingReads`, sources/shared/chat-contract.ts; glossary "chat message"): one chat's
// messages as its chat page shows them, a chat's summary for the list, and where it was read up to. Ids are the ids
// `read` gives (one id rule): the host makes them `msg:` refs, people refs and file tokens.

/** A keyset position in one chat: a message's instant and its read id. */
export const ChatCursor = z
  .object({ at: isoDateTime, id: z.string() })
  .strict();
export type ChatCursor = z.infer<typeof ChatCursor>;

/**
 * A message's file as the chat page serves it (glossary "chat file token"). `present: false`: Life does not hold it
 * (iCloud keeps it, or WhatsApp's copy never had it); a bridged file's `present` is not checked. `path` never leaves the Mac.
 */
export const ChatFile = z
  .object({
    height: z.int().optional(),
    kind: z.enum(["photo", "video", "voice", "gif", "sticker", "file"]),
    mime: z.string(),
    name: z.string().optional(),
    path: z.string().optional(),
    present: z.boolean(),
    ref: z.string(),
    size: z.int().optional(),
    width: z.int().optional(),
  })
  .strict();
export type ChatFile = z.infer<typeof ChatFile>;

/** What a chat message is, as its page draws it. */
export const ChatMessageKind = z.enum([
  "text",
  "photo",
  "video",
  "voice",
  "sticker",
  "gif",
  "file",
  "link",
  "call",
  "system",
]);
export type ChatMessageKind = z.infer<typeof ChatMessageKind>;

/**
 * Content only its own app can show (glossary "unavailable content"): what it is, as far as the network says
 * (`message` when it doesn't), and why. `view-once`: opened once, there. `expired`: the network dropped the file before
 * Life got it. `undecryptable`: it came encrypted and could not be read. `withheld`: the network gives it to his phone
 * alone. `unsupported`: a kind the bridge or Life can't read. `failed`: its file did not reach Life.
 */
export const UnavailableContent = z
  .object({
    kind: z.enum([
      "photo",
      "video",
      "voice",
      "sticker",
      "file",
      "location",
      "message",
    ]),
    reason: z.enum([
      "view-once",
      "expired",
      "undecryptable",
      "withheld",
      "unsupported",
      "failed",
    ]),
  })
  .strict();
export type UnavailableContent = z.infer<typeof UnavailableContent>;

/** How the phone renders a sticker (`form`, §4.4): a still or animated image, a WebM loop, or a Lottie. */
export const StickerFormat = z.enum(["image", "video", "lottie", "unknown"]);
export type StickerFormat = z.infer<typeof StickerFormat>;

const LOTTIE = /\.(tgs|was|lottie)$/i;

/** A sticker file's format, from its own type (never guessed on the phone): `.tgs`/`.was`/`.lottie` Lottie, WebM video, else an image. */
export const stickerFormatOf = (
  mime: string | null | undefined,
  name: string | null | undefined
): StickerFormat => {
  if (LOTTIE.test(name ?? "") || mime === "application/x-tgsticker") {
    return "lottie";
  }
  if (mime === "video/webm") {
    return "video";
  }
  return mime?.startsWith("image/") === true ? "image" : "unknown";
};

/** One chat reaction (glossary): an emoji someone put on a message on its network. Not Life's `reaction`. */
export const ChatReaction = z
  .object({ fromMe: z.boolean(), key: z.string(), sender: z.string() })
  .strict();
export type ChatReaction = z.infer<typeof ChatReaction>;

/** A message as its chat page shows it (glossary "chat message"). Not a `SourceEvent`. */
export const ChatMessage = z
  .object({
    at: isoDateTime,
    call: z
      .object({
        missed: z.boolean(),
        // null: the call's length is not known here (still ringing, or picked up on another device).
        seconds: z.int().min(0).nullable(),
        video: z.boolean(),
      })
      .strict()
      .nullable(),
    // The chat's canonical key (`readChatKeyOf`); `id` keeps the key the row was stored under.
    chat: z.string(),
    // Its sender deleted it for everyone; `text` is what the archive kept (an iMessage unsend: empty).
    deleted: z.object({ at: isoDateTime }).strict().nullable(),
    delivery: z.enum(["sent", "delivered", "read"]).nullable(),
    edited: z
      .object({
        approximate: z.boolean(),
        at: isoDateTime,
        versions: z.int().min(2),
      })
      .strict()
      .nullable(),
    files: z.array(ChatFile),
    fromMe: z.boolean(),
    id: z.string(),
    kind: ChatMessageKind,
    link: z
      .object({
        description: z.string().nullable(),
        // Its image is served as the "preview" file part.
        hasImage: z.boolean(),
        title: z.string().nullable(),
        url: z.string().nullable(),
      })
      .strict()
      .nullable(),
    reactions: z.array(ChatReaction),
    // The read id of the message it replies to.
    replyTo: z.string().nullable(),
    // The sender's handle as `read` gives it ("me" for his own).
    sender: z.string(),
    senderName: z.string().nullable(),
    sticker: z
      .object({
        alt: z.string().nullable(),
        animated: z.boolean(),
        format: StickerFormat,
      })
      .strict()
      .nullable(),
    // `read`'s text for the same id, byte for byte (a deletion's cut is offsets on it).
    text: z.string(),
    // Set when only its own app can show it: `text` is then the bridge's sentence or empty, never the sender's words.
    unavailable: UnavailableContent.optional(),
  })
  .strict();
export type ChatMessage = z.infer<typeof ChatMessage>;

/**
 * A received message in his language (glossary "message translation"), as its chat page carries it: its words in `into`
 * (a BCP 47 code), or `pending` while they are being made. None on a message he reads as it is.
 */
export const MessageTranslation = z.union([
  z.object({ into: z.string(), text: z.string() }).strict(),
  z.object({ into: z.string(), pending: z.literal(true) }).strict(),
]);
export type MessageTranslation = z.infer<typeof MessageTranslation>;

/** A message's voice note: its file of kind voice, if any (one rule for the page and its words). */
export const voiceNoteOf = (m: ChatMessage) =>
  m.files.find((f) => f.kind === "voice");

/** Someone else's chat reaction on a message of his, for the chat list: when it came, and `on`, his message's read id. */
export const ReactionToHim = ChatReaction.omit({ fromMe: true })
  .extend({
    at: isoDateTime,
    on: z.string(),
    // The network's own name for who reacted; null where its reader has none.
    senderName: z.string().nullable(),
  })
  .strict();
export type ReactionToHim = z.infer<typeof ReactionToHim>;

/** One chat for the chat list: its newest message, its newest from someone else (receipts from the list), who is in it. */
export const ChatSummary = z
  .object({
    chat: z.string(),
    isGroup: z.boolean(),
    last: ChatMessage,
    lastIncoming: ChatCursor.nullable(),
    // The other people's handles, as `read` gives senders.
    members: z.array(z.string()),
    name: z.string().nullable(),
    // Those still standing that came after `last`, newest first.
    reactionsToHim: z.array(ReactionToHim),
  })
  .strict();
export type ChatSummary = z.infer<typeof ChatSummary>;

/** The network's own marks on a chat (pinned, muted, archived, marked unread); null where its reader can't see one. */
export const NetworkMarks = z
  .object({
    archived: z.boolean().nullable(),
    markedUnread: z.boolean().nullable(),
    mutedUntil: z.union([isoDateTime, z.literal("always")]).nullable(),
    // Its order among his pinned chats on the network (smaller first).
    pinned: z.number().nullable(),
  })
  .strict();
export type NetworkMarks = z.infer<typeof NetworkMarks>;

export const NO_NETWORK_MARKS: NetworkMarks = {
  archived: null,
  markedUnread: null,
  mutedUntil: null,
  pinned: null,
};

/**
 * Where a chat was read up to, as the network keeps it (glossary "read through"): his unread count and read point,
 * theirs (the newest of his messages the other side read, and received; 1:1 only), and the network's marks.
 */
export const ReadThrough = z
  .object({
    delivered: z.string().nullable(),
    mine: ChatCursor.nullable(),
    network: NetworkMarks,
    theirs: z.string().nullable(),
    unread: z.int().min(0).nullable(),
  })
  .strict();
export type ReadThrough = z.infer<typeof ReadThrough>;

/** How far `changed` read each of a store's tables (their rowids), so the next call reads only rows past it. */
export const ChangeCursor = z.record(z.string(), z.int().min(0));
export type ChangeCursor = z.infer<typeof ChangeCursor>;
