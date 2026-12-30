import { z } from "zod";

import { NotificationSound } from "../core/notification-sound";
import { SourceName } from "../core/source-name";
import { isoDateTime } from "./fields";

// Chat marks (glossary): Life-only state of a chat, a person or a network, "Only in Life", never the network's own marks
// and never memory. `chat-marks.json` and `chat-read-through.json` in the state folder, both written whole by their one
// writer, `changeLocalChatState` (`host/messaging/chat-marks.ts`); a filter's catch raises `seq` there too (`recordFilterReadings`). Keys are chat refs as written (`chat:<source>|<chat key>`), folded
// through their source's `readChatKeyOf` when read.

/** How many messages one chat may hide (delete for me). */
export const HIDDEN_MAX = 500;

/** How many `changed` entries `chat-marks.json` keeps for the held poll. */
export const CHANGED_KEPT = 200;

/** How a chat, person or network notifies (§8 of the Messaging spec): every message, quietly, or not at all. */
export const ChatNotify = z.enum(["on", "quiet", "off"]);

export type ChatNotify = z.infer<typeof ChatNotify>;

/** How many chat filters he can keep, and how long one's words may be. */
export const CHAT_FILTERS_MAX = 10;
export const FILTER_WORDS_MAX = 300;

/**
 * A chat filter (glossary): what he does not want in his chat list, in his own words, and whether it is on. A model
 * judges each chat against the words (`chat-filter-readings.json`); code never reads a meaning into them.
 */
export const ChatFilter = z
  .object({
    id: z.string().startsWith("cf_"),
    on: z.boolean(),
    words: z.string().trim().min(1).max(FILTER_WORDS_MAX),
  })
  .strict();

export type ChatFilter = z.infer<typeof ChatFilter>;

/** The filters of a Life whose owner has changed none (the owner's pick of 17 Dec 2026: hide ads, never businesses). */
export const DEFAULT_CHAT_FILTERS: readonly ChatFilter[] = [
  { id: "cf_ads", on: true, words: "Ads, promotions and marketing" },
];

/**
 * A chat's marks, each absent while unset: `pinned` is an order (1 the top), `mutedUntil` an instant or `"always"`;
 * `archived` true when he archived it, false when he unarchived it (which beats every filter), absent otherwise.
 */
export const ChatMarks = z
  .object({
    archived: z.boolean().optional(),
    hidden: z.array(z.string()).min(1).max(HIDDEN_MAX).optional(),
    hiddenInLife: z.literal(true).optional(),
    markedUnread: z.literal(true).optional(),
    mutedUntil: z.union([isoDateTime, z.literal("always")]).optional(),
    notify: ChatNotify.optional(),
    pinned: z.int().min(1).optional(),
    sound: NotificationSound.optional(),
  })
  .strict();

export type ChatMarks = z.infer<typeof ChatMarks>;

/** A network's marks: `notify`, its drafts' level alone, and `sound`, what a message there plays. */
const SourceMarks = z
  .object({
    notify: ChatNotify.optional(),
    sound: NotificationSound.optional(),
  })
  .strict();

/** A person's Life-only marks: independent notification level and sound, and reversible visibility hide. */
export const PersonMarks = z
  .object({
    hiddenInLife: z.literal(true).optional(),
    notify: ChatNotify.optional(),
    sound: NotificationSound.optional(),
  })
  .strict();

export type PersonMarks = z.infer<typeof PersonMarks>;

/** A Matter's Life-only marks: reversible visibility hide. */
export const MatterMarks = z
  .object({
    hiddenInLife: z.literal(true).optional(),
  })
  .strict();

export type MatterMarks = z.infer<typeof MatterMarks>;

/**
 * `chat-marks.json`: the marks, `seq` raised by each write, and the last `CHANGED_KEPT` scopes written; `filters`
 * his chat filters once he changed one (absent: `DEFAULT_CHAT_FILTERS`; empty: he removed them all).
 */
export const ChatMarksFile = z
  .object({
    changed: z
      .array(z.object({ scope: z.string(), seq: z.int().min(1) }).strict())
      .max(CHANGED_KEPT),
    chats: z.record(z.string(), ChatMarks),
    filters: z.array(ChatFilter).max(CHAT_FILTERS_MAX).optional(),
    matters: z.record(z.string(), MatterMarks).optional(),
    people: z.record(z.string(), PersonMarks),
    seq: z.int().min(0),
    sources: z.partialRecord(SourceName, SourceMarks),
  })
  .strict();

export type ChatMarksFile = z.infer<typeof ChatMarksFile>;
