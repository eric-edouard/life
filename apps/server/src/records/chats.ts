import { z } from "zod";

export const Chat = z
  .object({
    // The chat's key: a network room id (`!…`) or, for a WhatsApp chat with no room, its id in Life's archive (`<id>@g.us`, `<phone>@s.whatsapp.net` or `<id>@lid`). Which projects a chat belongs to is in `Project.chats`.
    id: z.string().regex(/^!|@(g\.us|s\.whatsapp\.net|lid)$/),
    name: z.string(),
    // The WhatsApp id (in Life's archive) of a chat that also has a room id (`<phone>@s.whatsapp.net`, `<id>@g.us` or `<id>@lid`).
    whatsapp: z.string().optional(),
  })
  .strict();

export type Chat = z.infer<typeof Chat>;

export const ChatsFile = z
  .object({ chats: z.array(Chat), schemaVersion: z.literal(1) })
  .strict();
