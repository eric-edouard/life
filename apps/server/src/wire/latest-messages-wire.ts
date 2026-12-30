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

/** One phone or FaceTime call: who and how long, never what was said. */
export const LatestCall = z.object({
  app: z.string(),
  at: z.string(),
  /** He placed it, else it came in. */
  fromMe: z.boolean(),
  ref: z.string(),
  /** 0: not picked up. None while its end is not known. */
  seconds: z.number().min(0).optional(),
  video: z.boolean(),
  /** Their name in his contacts, else the number. */
  who: z.string(),
});
export type LatestCall = z.infer<typeof LatestCall>;

export const LatestMessages = z.object({
  calls: z.array(LatestCall),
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
