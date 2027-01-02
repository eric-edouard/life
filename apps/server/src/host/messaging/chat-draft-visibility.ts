import { readPaymentEvidenceProblem } from "../../memory/lookups/payment-evidence";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import {
  CONTEST_WAIT,
  openCardsByChat,
} from "../../memory/owner-requests/draft-contest";
import { deliveryTransitionsOf } from "../../memory/owner-requests/owner-request-delivery";
import {
  draftVisibilityOf,
  isShownTo,
} from "../../memory/owner-requests/requests-for-owner";
import { isOwnerComposedMessage } from "../../memory/owner-requests/submitted-request-events";
import {
  actEndsAtOf,
  isActiveReply,
  isSendingOf,
  sendBlockOf,
} from "../../memory/owner-requests/submitted-request-state";
import type { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { chatRefOf } from "../../memory/refs/refs";

const chatRefOfKey = (key: string): string => {
  const at = key.indexOf(" ");
  return chatRefOf(key.slice(0, at), key.slice(at + 1));
};

const cardWithStopped = (
  c: ChatDraftCard,
  stopped: ReadonlyMap<string, string>
): ChatDraftCard => {
  const why =
    c.remainderOf !== undefined && c.remainderOf !== ""
      ? stopped.get(c.remainderOf)
      : undefined;
  return why !== undefined && why !== "" ? { ...c, stoppedWhy: why } : c;
};

/** Whether `c` is an agent's payment draft whose cited evidence no longer holds (`readPaymentEvidenceProblem`, at once for a card with no payment details). */
const isUnsafeCard = (c: ChatDraftCard) =>
  !isOwnerComposedMessage(c) && readPaymentEvidenceProblem(c) !== undefined;

/**
 * `cards` without an agent's payment draft whose cited evidence stopped holding since they were read: a source deletes
 * its message (WhatsApp's delete for everyone, a mail deleted) with no line of Life's, so a warm fold re-checks
 * what it keeps. The same map when none fails, so the stamp moves only on a drop.
 */
export const withoutUnsafeCardsOf = (
  cards: Map<string, ChatDraftCard[]>
): Map<string, ChatDraftCard[]> => {
  let kept: Map<string, ChatDraftCard[]> | undefined;
  for (const [ref, list] of cards) {
    const safe = list.filter((c) => !isUnsafeCard(c));
    if (safe.length !== list.length) {
      kept ??= new Map(cards);
      if (safe.length > 0) {
        kept.set(ref, safe);
      } else {
        kept.delete(ref);
      }
    }
  }
  return kept ?? cards;
};

/** Each open card the chat page shows (`draftVisibilityOf`, its `chatPage` reasons, an unsafe payment draft's included), by its chat ref (`openCardsByChat`'s key is already folded, `chatKeyOf`: a WhatsApp draft to a `@lid` lands on its phone-JID row); a remainder card carries why its original stopped. */
const cardsByRef = (
  cards: ChatDraftCard[],
  now: Date,
  deleted: ReadonlySet<string>,
  laterOf: (c: ChatDraftCard) => string | undefined
): Map<string, ChatDraftCard[]> => {
  const stopped = new Map(
    cards.flatMap((c) =>
      c.send?.kind === "send-failed" && c.send.stopped
        ? [[c.id, c.send.stopped.why] as const]
        : []
    )
  );
  const byRef = new Map<string, ChatDraftCard[]>();
  for (const [key, list] of openCardsByChat(cards)) {
    const visible = list.filter(
      (c) =>
        (c.reviewFiles?.length ?? 0) === 0 &&
        isShownTo(
          "chatPage",
          draftVisibilityOf(c, {
            deleted,
            // An agent's payment draft whose cited evidence no longer holds (a message he deleted) never shows, nor sends.
            isUnsafe: isUnsafeCard(c),
            laterUntil: laterOf(c),
            now,
          })
        )
    );
    if (visible.length > 0) {
      byRef.set(
        chatRefOfKey(key),
        visible.map((c): ChatDraftCard => cardWithStopped(c, stopped))
      );
    }
  }
  return byRef;
};

const cardTransitionsOf = (c: ChatDraftCard): number[] => {
  const transitions = deliveryTransitionsOf(c);
  // An agent's card waits behind one he asked for until that one's deadline.
  transitions.push(Date.parse(c.deadline));
  if (c.contests !== undefined && c.contests !== "" && c.at !== "") {
    transitions.push(Date.parse(c.at) + CONTEST_WAIT);
  }
  if (c.sendAt !== undefined && c.sendAt !== "") {
    transitions.push(Date.parse(c.sendAt));
  }
  if (isSendingOf(c)) {
    const end = actEndsAtOf(c);
    if (end !== undefined) {
      transitions.push(end);
    }
  }
  return transitions;
};

/** Earliest future clock instant when any chat-draft card's delivery, contest or in-flight send visibility can change without a file write. */
const cardsNextTransitionOf = (
  cards: readonly ChatDraftCard[],
  time: number
): number => {
  let until = Number.POSITIVE_INFINITY;
  for (const c of cards) {
    if (
      c.draft?.chat !== undefined &&
      c.draft.chat !== "" &&
      (isActiveReply(c) || c.state === "scheduled")
    ) {
      for (const next of cardTransitionsOf(c)) {
        if (Number.isFinite(next) && next > time) {
          until = Math.min(until, next);
        }
      }
    }
  }
  return until;
};

/** A card as the fold keeps it: a remainder card with `stoppedWhy`, why its original's bubbles stopped (`SendFailed.stopped`). */
export type ChatDraftCard = ReturnType<typeof agentQuestionsNow>[number] & {
  stoppedWhy?: string;
};

export interface VisibleCards {
  cards: Map<string, ChatDraftCard[]>;
  /** Next clock instant that can change visible chat drafts without a file append. */
  cardsUntil: number;
}

// Later hides an open proposal without releasing its chat for a second one.
export const readVisibleCards = (
  all: ChatDraftCard[],
  now: Date,
  deleted: ReadonlySet<string>
): VisibleCards => {
  let cardsUntil = cardsNextTransitionOf(all, now.getTime());
  let later: ReturnType<typeof readLaterUntil> | undefined;
  // His Later on an open agent draft, read only when one is open; its end is the next instant the page can change.
  const laterOf = (c: ChatDraftCard) => {
    if (c.state !== "open" || isOwnerComposedMessage(c)) {
      return undefined;
    }
    later ??= readLaterUntil(now);
    const until = later(c.id, c.deadline);
    if (until !== undefined) {
      cardsUntil = Math.min(cardsUntil, Date.parse(until));
    }
    return until;
  };
  const cards = cardsByRef(all, now, deleted, laterOf);
  return { cards, cardsUntil };
};

/** Card visibility summary appended to the fold stamp only when open cards exist. */
export const cardsStampOf = (fold: {
  cards: ReadonlyMap<
    string,
    readonly Pick<
      ChatDraftCard,
      | "bubblesByOwner"
      | "handEditedAt"
      | "id"
      | "notSent"
      | "remainderOf"
      | "schedule"
      | "sendAt"
      | "voided"
    >[]
  >;
}): unknown[] => {
  if (fold.cards.size === 0) {
    return [];
  }
  const visible: [string, string[]][] = [];
  for (const [ref, list] of fold.cards) {
    // His hand edit or a message that stopped its send changes a card in place, and its version: its stamp moves with
    // them, so open pages redraw it.
    visible.push([
      ref,
      list.map((c): string =>
        JSON.stringify([
          c.id,
          c.handEditedAt,
          sendBlockOf(c),
          c.schedule?.sendAt,
          c.sendAt,
        ])
      ),
    ]);
  }
  return [visible];
};
