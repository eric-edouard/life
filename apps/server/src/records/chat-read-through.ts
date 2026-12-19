import { z } from "zod";

import { ChatCursor } from "../wire/chat-message";

/** `chat-read-through.json`: where Life read each chat through, kept only where that is past the network's own. */
export const ChatReadThroughFile = z
  .object({
    chats: z.record(z.string(), ChatCursor),
    seq: z.int().min(0),
  })
  .strict();

export type ChatReadThroughFile = z.infer<typeof ChatReadThroughFile>;
