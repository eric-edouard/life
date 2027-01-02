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
  if (typeof draft.reaction === "string" && draft.reaction !== "") {
    return "Not undone: remove the reaction from its message.";
  }
  return typeof draft.replacesMessage === "string" &&
    draft.replacesMessage !== ""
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
  return typeof draft.chat === "string" &&
    draft.chat !== "" &&
    !actUndoRefusalOf(draft)
    ? unsendingOf(draft, sources)?.unsendLine(draft.chat, sentAt, now)
    : undefined;
}

/**
 * Deletes the messages `eventIds` his answer sent with `draft` (its parts, in order), for everyone, once its chat allows
 * it now counted from `sentAt`, its first part's send (`unsendLineOf`); the last part first, so a failure leaves the
 * first one, the card's message. Parts in `deleted` (an earlier Undo's) are skipped. Resolves once its network confirmed
 * each; whenever any part went, `onDeleted` gets every part deleted so far (`deleted` included), on a failure before
 * it throws `not deleted: …`, so a retry deletes only the rest.
 */
export async function unsendDraft(
  draft: StoredDraft,
  {
    deleted = [],
    eventIds,
    onDeleted,
    sentAt,
  }: {
    deleted?: readonly string[];
    eventIds: readonly string[];
    onDeleted?: (deleted: string[]) => Promise<unknown>;
    sentAt: string;
  },
  sources = enabledSources()
) {
  refuseOutwardInCopy("a delete of a sent message");
  const refusal = actUndoRefusalOf(draft);
  if (refusal) {
    throw new Error(refusal);
  }
  const path = unsendingOf(draft, sources);
  const { chat } = draft;
  if (
    !(
      typeof chat === "string" &&
      chat !== "" &&
      path !== undefined &&
      (path.unsendLine(chat, sentAt, clock()) ?? "") !== ""
    )
  ) {
    throw notDeleted("this chat allows no delete now");
  }
  const gone = eventIds.filter((id) => deleted.includes(id));
  // A record that fails costs only a retry of parts already gone: never the network's own words.
  const record = async () => {
    if (gone.length > deleted.length) {
      await onDeleted?.(gone).catch((e: unknown) =>
        log("draft.send", {
          channel: draft.channel,
          error: e instanceof Error ? e.message : String(e),
          ok: false,
          outcome: "deleted-unrecorded",
        })
      );
    }
  };
  for (const eventId of eventIds.toReversed()) {
    if (gone.includes(eventId)) {
      continue;
    }
    await path.unsend(chat, eventId).catch(async (e: unknown) => {
      const why = refusalWordsOf(
        e instanceof Error ? e : new Error(String(e)),
        "not_deleted"
      );
      await record();
      throw notDeleted(
        `${why}${gone.length > 0 ? ` (${gone.length} of its ${eventIds.length} parts were deleted)` : ""}`
      );
    });
    gone.push(eventId);
    log("draft.send", {
      channel: draft.channel,
      id: eventId,
      ok: true,
      outcome: "deleted",
    });
  }
  await record();
}
