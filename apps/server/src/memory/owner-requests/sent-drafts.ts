import type { StoredDraft } from "../asks/draft";
import { bubblesOf } from "../asks/draft";
import { draftKeyOf } from "../communication-styles/style-samples";

// The drafts Life sent for him that are not his words: what no style learns from (`ReadSentDrafts`).

/** A card as `sentDraftsOf` reads it (the requests’ `SubmittedRequestForOwner`): its draft, how it was sent and edited. */
export interface SentCard {
  /** His hand edit's bubbles in his own words, by index (`draft-edited`): the others are still Life's. */
  bubblesByOwner?: readonly number[];
  changed?: readonly string[];
  draft?: StoredDraft;
  id: string;
  origin?: string;
  send?: unknown;
  withdrawn?: { replacedBy?: string };
}

/**
 * The bubbles Life sent for him that are not his words, each keyed as his message coming back from the chat is: every
 * bubble of an agent's card; of a card he edited by hand, the bubbles not his (`bubblesByOwner`; on an older edit's copy,
 * the bubbles left as the card he edited had them); of his typed
 * card, all of a translated one (Apple's or the model's words). His typed and hand-edited bubbles teach his style.
 */
export function sentDraftsOf(
  list: readonly SentCard[],
  canonicalChatOf?: (source: string, chat: string) => string
) {
  const editedFrom = new Map(
    list.flatMap((d) =>
      d.withdrawn?.replacedBy === undefined
        ? []
        : [[d.withdrawn.replacedBy, d] as const]
    )
  );
  return new Set(
    list.flatMap((d) => {
      const x = d.draft;
      const isSent = Boolean(d.send);
      const { channel = "", chat = "" } = x ?? {};
      if (!x || !isSent || chat === "" || channel === "") {
        return [];
      }
      const canonical = canonicalChatOf?.(channel, chat);
      const notHis = notHisBubblesOf(d, x, editedFrom.get(d.id)?.draft);
      return notHis.flatMap((b) =>
        canonical !== undefined && canonical !== chat
          ? [draftKeyOf(channel, chat, b), draftKeyOf(channel, canonical, b)]
          : [draftKeyOf(channel, chat, b)]
      );
    })
  );
}

function notHisBubblesOf(
  d: SentCard,
  x: StoredDraft,
  before: StoredDraft | undefined
) {
  const bubbles = bubblesOf(x);
  if (d.origin === "typed") {
    return Boolean(x.translation) || Boolean(x.translations) ? bubbles : [];
  }
  if (d.bubblesByOwner) {
    const his = new Set(d.bubblesByOwner);
    return bubbles.filter((_, i) => !his.has(i));
  }
  if (d.changed?.includes("edit:hand") === true) {
    const kept = new Set(
      (before ? bubblesOf(before) : []).map((b) => b.trim())
    );
    return bubbles.filter((b) => kept.has(b.trim()));
  }
  return bubbles;
}
