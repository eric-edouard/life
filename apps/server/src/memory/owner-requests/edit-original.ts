import { redact } from "../../core/redact";
import { windowProblemOf } from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import { isChatMessageTouched } from "../corrections/chat-deletions";
import { deletionsNow } from "../corrections/corrections";
import { findMessageIn } from "../units/message-by-id";

// Resolve the same message at proposal and handoff. A preview must never hide a difference.
export function readEditOriginal(
  s: Descriptor,
  chat: string,
  id: string,
  now: Date
): string {
  const found = findMessageIn(s, id);
  const event = found.found && !found.isSticker ? found.event : undefined;
  if (
    event?.fromMe !== true ||
    event.chat !== chat ||
    event.deleted === true ||
    event.at > now.toISOString() ||
    isChatMessageTouched(s.name, id, deletionsNow())
  ) {
    throw new Error("The target isn't a message of his still in this chat.");
  }
  const live = s.messaging
    ?.page(chat, { around: id }, 1)
    .find((m) => m.id === id);
  if (
    (s.messaging &&
      (!live ||
        !live.fromMe ||
        live.deleted ||
        live.files.length ||
        live.kind === "call" ||
        live.kind === "system" ||
        live.sticker)) ||
    event.phoneCall ||
    (event.files?.length ?? 0) > 0 ||
    event.reaction
  ) {
    throw new Error(
      "Only an existing text message without attachments can be edited."
    );
  }
  const text = live?.text ?? event.text;
  if (text.trim() === "" || redact(text) !== text || !s.send) {
    throw new Error("Life can't show the full original text for approval.");
  }
  const problem = windowProblemOf(
    s.send.takes(chat),
    "edit",
    live?.at ?? event.at,
    now,
    (live?.edited?.versions ?? 1) - 1
  );
  if (problem !== undefined) throw new Error(problem);
  return text;
}
