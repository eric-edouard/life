import { z } from "zod";

// Wire shapes for `POST /latest-messages` between the gateway (`host/messaging/latest-messages.ts`) and the agent
// service (`main-session-digest.ts`, `running-matters-call.ts`).

export const LatestMessage = z.object({
  at: z.string(),
  deleted: z.boolean().optional(),
  fromMe: z.boolean().optional(),
  text: z.string(),
  who: z.string(),
});
export type LatestMessage = z.infer<typeof LatestMessage>;

export const LatestChat = z.object({
  app: z.string(),
  isGroup: z.boolean(),
  lastAt: z.string(),
  messages: z.array(LatestMessage),
  name: z.string(),
  ref: z.string(),
  unread: z.number().int().min(0),
  who: z.enum(["person", "organization", "unknown"]),
});
export type LatestChat = z.infer<typeof LatestChat>;

export const LatestMessages = z.object({
  chats: z.array(LatestChat),
  more: z.number().int().min(0),
  seen: z.record(z.string(), z.string()),
});
export type LatestMessages = z.infer<typeof LatestMessages>;

export const LatestMessagesQuery = z
  .object({
    known: z.record(z.string(), z.string()).optional(),
  })
  .strict();
