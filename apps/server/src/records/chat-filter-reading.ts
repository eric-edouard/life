import { z } from "zod";

import { ChatCursor } from "../wire/chat-message";
import { isoDateTime } from "./fields";

// Chat filter readings (glossary): what a model made of each chat against his chat filters (`ChatFilter`,
// `records/chat-mark.ts`), in `chat-filter-readings.json` in the state folder, written whole by `host/messaging/chat-filters.ts`
// alone. Rebuildable: without the file every chat is listed and read again.

/** One filter a chat matches, and the reason he sees. */
export const FilterMatch = z
  .object({ filter: z.string(), why: z.string().min(1).max(200) })
  .strict();
export type FilterMatch = z.infer<typeof FilterMatch>;

export const FilterReading = z
  .object({
    /** Each filter asked, by id, with the digest of its words then: other words make it a filter not asked yet. */
    asked: z.record(z.string(), z.string()),
    at: isoDateTime,
    /** Life listed the chat again by itself: news waited too long for a new reading. The matches hold no more. */
    letGo: z.literal(true).optional(),
    matches: z.array(FilterMatch),
    /** The read ids of the messages shown, kept only with a match: one deleted or hidden since takes the match with it. */
    messages: z.array(z.string()).optional(),
    /** The chat's newest message when the call was put together; anything later is news. */
    through: ChatCursor,
  })
  .strict();
export type FilterReading = z.infer<typeof FilterReading>;

export const FilterReadingsFile = z
  .object({
    /** When each model call of the last hour started. */
    calls: z.array(isoDateTime),
    chats: z.record(z.string(), FilterReading),
  })
  .strict();
export type FilterReadingsFile = z.infer<typeof FilterReadingsFile>;
