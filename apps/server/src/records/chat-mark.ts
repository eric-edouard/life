import { z } from "zod";
import { SourceName } from "../core/names";
import { ChatCursor } from "../wire/chat-message";
import { isoDateTime } from "./fields";

// Chat marks (glossary): Life-only state of a chat, a person or a network, "Only in Life", never the network's own marks
// and never memory. `chat-marks.json` and `chat-read-through.json` in the state folder, both written whole by their one
// writer, `changeChatMarks` (`host/messaging/chat-marks.ts`). Keys are chat refs as written (`chat:<source>|<chat key>`), folded
// through their source's `readChatKeyOf` when read.

/** How many messages one chat may hide (delete for me). */
export const HIDDEN_MAX = 500;
/** How many `changed` entries `chat-marks.json` keeps for the held poll. */
export const CHANGED_KEPT = 200;

/** How a chat, person or network notifies (§8 of the Messaging spec): every message, quietly, or not at all. */
export const ChatNotify = z.enum(["on", "quiet", "off"]);
export type ChatNotify = z.infer<typeof ChatNotify>;

/** A chat's marks, each absent while unset: `pinned` is an order (1 the top), `mutedUntil` an instant or `"always"`. */
export const ChatMarks = z
  .object({
    archived: z.literal(true).optional(),
    hidden: z.array(z.string()).min(1).max(HIDDEN_MAX).optional(),
    markedUnread: z.literal(true).optional(),
    mutedUntil: z.union([isoDateTime, z.literal("always")]).optional(),
    notify: ChatNotify.optional(),
    pinned: z.int().min(1).optional(),
  })
  .strict();
export type ChatMarks = z.infer<typeof ChatMarks>;

const NotifyOnly = z.object({ notify: ChatNotify }).strict();

/** `chat-marks.json`: the marks, `seq` raised by each write, and the last `CHANGED_KEPT` scopes written. */
export const ChatMarksFile = z
  .object({
    changed: z
      .array(z.object({ scope: z.string(), seq: z.int().min(1) }).strict())
      .max(CHANGED_KEPT),
    chats: z.record(z.string(), ChatMarks),
    people: z.record(z.string(), NotifyOnly),
    seq: z.int().min(0),
    sources: z.partialRecord(SourceName, NotifyOnly),
  })
  .strict();
export type ChatMarksFile = z.infer<typeof ChatMarksFile>;

/** `chat-read-through.json`: where Life read each chat through, kept only where that is past the network's own. */
export const ChatReadThroughFile = z
  .object({
    chats: z.record(z.string(), ChatCursor),
    seq: z.int().min(0),
  })
  .strict();
export type ChatReadThroughFile = z.infer<typeof ChatReadThroughFile>;

/**
 * One change of chat marks (`change_chat_marks`): exactly one scope, `chats`, `person` or `source`. Each field applies to
 * every chat listed but `readInLifeThrough` (a `msg:` ref), which each chat carries; `null` clears a pin, a mute or a
 * notify (back to the default: a chat's person's, then its network's, then `on`).
 */
export const ChatMarksChange = z
  .object({
    archived: z.boolean().optional(),
    chats: z
      .array(
        z
          .object({
            chat: z.string().startsWith("chat:"),
            readInLifeThrough: z.string().startsWith("msg:").nullish(),
          })
          .strict()
      )
      .min(1)
      .nullish(),
    hide: z.array(z.string().startsWith("msg:")).optional(),
    markedUnread: z.boolean().optional(),
    mutedUntil: z.union([isoDateTime, z.literal("always")]).nullish(),
    notify: ChatNotify.nullish(),
    person: z.string().startsWith("person:").nullish(),
    pinned: z.int().min(1).nullish(),
    source: SourceName.nullish(),
    unhide: z.array(z.string().startsWith("msg:")).optional(),
  })
  .strict();
export type ChatMarksChange = z.infer<typeof ChatMarksChange>;
