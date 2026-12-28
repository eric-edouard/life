import {
  formatPlainText,
  syntaxOfChannel,
} from "../../sources/shared/format-message";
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

const sentBodiesOf = (send: unknown): readonly (string | null)[] => {
  if (typeof send !== "object" || send === null || !("sentBodies" in send)) {
    return [];
  }
  const bodies = (send as { sentBodies?: unknown }).sentBodies;
  return Array.isArray(bodies)
    ? bodies.map((b) => (typeof b === "string" ? b : null))
    : [];
};

/**
 * The bubbles Life sent for him that are not his words, each keyed as his message coming back from the chat is: every
 * bubble of an agent's card; of a card he edited by hand, the bubbles not his (`bubblesByOwner`; on an older edit's copy,
 * the bubbles left as the card he edited had them); of his typed
 * card, all of a translated one (Apple's or the model's words). His typed and hand-edited bubbles teach his style.
 * Each non-owner bubble is keyed under its stored text, its recorded wire `sentBodies[i]` (covering live capability
 * narrowing at send time), and its plain-text degradation fallback for older cards.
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
      const bodies = sentBodiesOf(d.send);
      const syntax = syntaxOfChannel(channel);
      const notHis = notHisBubbleEntriesOf(d, x, editedFrom.get(d.id)?.draft);
      return notHis.flatMap(({ index, text }) => {
        const variants = new Set([
          text,
          formatPlainText(text, syntax),
          ...(typeof bodies[index] === "string" ? [bodies[index]] : []),
        ]);
        return [...variants].flatMap((b) =>
          canonical !== undefined && canonical !== chat
            ? [draftKeyOf(channel, chat, b), draftKeyOf(channel, canonical, b)]
            : [draftKeyOf(channel, chat, b)]
        );
      });
    })
  );
}

function notHisBubbleEntriesOf(
  d: SentCard,
  x: StoredDraft,
  before: StoredDraft | undefined
): { index: number; text: string }[] {
  const entries = bubblesOf(x).map((text, index) => ({ index, text }));
  if (d.origin === "typed") {
    return Boolean(x.translation) || Boolean(x.translations) ? entries : [];
  }
  if (d.bubblesByOwner) {
    const his = new Set(d.bubblesByOwner);
    return entries.filter(({ index }) => !his.has(index));
  }
  if (d.changed?.includes("edit:hand") === true) {
    const kept = new Set(
      (before ? bubblesOf(before) : []).map((b) => b.trim())
    );
    return entries.filter(({ text }) => kept.has(text.trim()));
  }
  return entries;
}
