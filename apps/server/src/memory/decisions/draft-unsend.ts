import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { notDeleted, refusalWordsOf } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import type { Descriptor } from "../../sources/shared/contract";
import type { StoredDraft } from "../asks/draft";
import { enabledSources } from "../units/sources";

// His Undo of a sent draft (`answer-undo.ts`): what the other side will see, and the delete of its messages for
// everyone, through its send path's own `unsend`.

/** The send path of `draft`'s channel, when it can delete what it sent (`SendPath.unsend`). */
const unsendingOf = (draft: StoredDraft, sources: Descriptor[]) => {
  const path = sources.find((x) => x.name === draft.channel)?.send;
  return path?.unsend && path.unsendLine
    ? { unsend: path.unsend, unsendLine: path.unsendLine }
    : undefined;
};

/**
 * Why his Undo can't take back his answer to an act on a message: a reaction card's send is the reaction (removed by
 * his unreact), an edit card's the edit (the message stays, edited); none for a card that sent messages.
 */
export const actUndoRefusalOf = (draft: StoredDraft) => {
  if (draft.reaction) {
    return "Not undone: remove the reaction from its message.";
  }
  return draft.replacesMessage
    ? "Not undone: edit the message again."
    : undefined;
};

/** What the other side will see when his Undo deletes the message `eventId`, sent at `sentAt`, now; none when its chat allows no delete now. */
export function unsendLineOf(
  draft: StoredDraft,
  sentAt: string,
  now = clock(),
  sources = enabledSources()
) {
  return draft.chat && !actUndoRefusalOf(draft)
    ? unsendingOf(draft, sources)?.unsendLine(draft.chat, sentAt, now)
    : undefined;
}

/** Deletes the messages `eventIds` his answer sent with `draft` (its parts, in order), for everyone, once its chat allows it now (`unsendLineOf`); the last part first, so a failure leaves the first one, the card's message; resolves once its network confirmed each. Throws `not deleted: …`. */
export async function unsendDraft(
  draft: StoredDraft,
  eventIds: readonly string[],
  sentAt: string,
  sources = enabledSources()
) {
  refuseOutwardInCopy("a delete of a sent message");
  const refusal = actUndoRefusalOf(draft);
  if (refusal) {
    throw new Error(refusal);
  }
  const path = unsendingOf(draft, sources);
  const { chat } = draft;
  if (!(chat && path?.unsendLine(chat, sentAt, clock()))) {
    throw notDeleted("this chat allows no delete now");
  }
  for (const [i, eventId] of eventIds.entries().toArray().reverse()) {
    // biome-ignore lint/performance/noAwaitInLoops: one at a time, the last part first
    await path.unsend(chat, eventId).catch((e: Error) => {
      const why = refusalWordsOf(e, "not_deleted");
      const done = eventIds.length - 1 - i;
      throw notDeleted(
        `${why}${done > 0 ? ` (${done} of its ${eventIds.length} parts were deleted)` : ""}`
      );
    });
    log("draft.send", {
      channel: draft.channel,
      id: eventId,
      ok: true,
      outcome: "deleted",
    });
  }
}
