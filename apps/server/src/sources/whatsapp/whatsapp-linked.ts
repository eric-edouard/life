import { z } from "zod";

import { clock } from "../../core/clock";
import { withWhatsappArchive } from "../archive/archive-store";
import { ARCHIVE } from "../archive/archived";
import { isWhatsappBridgeWriting } from "./whatsapp-bridge";

const person = /^\d+@(?:s\.whatsapp\.net|lid)$/u;
const linked = z.object({
  at: z.iso.datetime(),
  chat: z
    .string()
    .max(128)
    .regex(/^(?:\d+@(?:s\.whatsapp\.net|lid)|\d+(?:-\d+)?@g\.us)$/u),
  fromMe: z.boolean(),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u),
  sender: z.string().max(128).regex(person),
  senderName: z.string().max(512).optional(),
  text: z.string().min(1).max(131_072),
  type: z.literal("message"),
});

// Only the archive process writes linked texts. No edits or media arrive from the Windows reader. Once the bridge writes
// the archive this stores nothing: the two may name one chat differently, and a message would be kept twice.
export function appendLinkedWhatsapp(value: unknown, archive = ARCHIVE) {
  if (isWhatsappBridgeWriting(archive)) {
    return false;
  }
  const result = linked.safeParse(value);
  if (!result.success) {
    return false;
  }
  const m = result.data;
  if (!m.fromMe && !m.chat.endsWith("@g.us") && m.chat !== m.sender) {
    return false;
  }
  return withWhatsappArchive(
    archive,
    (db) =>
      db.appendMessages(
        [
          {
            at: new Date(m.at).toISOString(),
            chat: m.chat,
            chatName: null,
            fromMe: Number(m.fromMe),
            id: m.id,
            media: "",
            seenAt: clock().toISOString(),
            sender: m.sender,
            senderName: m.fromMe ? null : (m.senderName ?? null),
            shared: 0,
            text: m.text,
            type: 0,
          },
        ],
        true
      ) > 0
  );
}
