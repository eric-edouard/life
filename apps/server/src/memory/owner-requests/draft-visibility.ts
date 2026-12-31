import { clock } from "../../core/clock";
import { deliveryOf } from "./owner-request-delivery";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import { isOwnerComposedMessage } from "./submitted-request-events";
import { isHiddenByDeletion } from "./submitted-request-state";

// A draft's visibility (plan 2026-12-18-unified-draft, decision 4): whether he can answer a card (`isAnswerable`: Undo,
// deep links, answers) is apart from whether it shows on his screens now (`hiddenBy`, every reason it doesn't). One
// function names the reasons; each reader picks the ones it honours (`DRAFT_READERS`), so they converge in one place.
// Pure: its callers read the deletions, Laters and payment checks.

/** One reason a card's draft is not on his screens now. */
export type DraftHiddenBy =
  /** Answered, withdrawn, lapsed or ended: nothing left to answer. */
  | { why: "not open" }
  /** Approved and scheduled to send later (`send-scheduled`). */
  | { why: "scheduled" }
  /** Waiting on another asker's card that holds its chat (`contests`). */
  | { why: "waiting" }
  /** Not read by the gate yet (an agent's card, within its first minutes): past them it shows, pushed or not. */
  | { why: "pending" }
  /** A Face ID check his phone's Ask Life confirms inline, until `until`. No other hold hides a card: it delays the push alone. */
  | { until: string; why: "held" }
  /** The gate sent it back to its asker. */
  | { why: "sent back" }
  /** His Later, until `until`. */
  | { until: string; why: "later" }
  /** He deleted it, or the step it rests on. */
  | { why: "deleted" }
  /** An agent's payment card whose cited evidence no longer holds. */
  | { why: "unsafe" }
  /** His own message from the composer: a bubble of his in its chat, sending or not sent, never a draft to answer there. */
  | { why: "typed" };

export interface DraftVisibility {
  /** Every reason it is not on his screens now, in the order above; empty when it shows. */
  hiddenBy: DraftHiddenBy[];
  /** He can answer it now: open, and not deleted. */
  isAnswerable: boolean;
}

/** What `draftVisibilityOf` is told: his deletions now, his Later's end for this card (if any) and the payment check. */
export interface DraftVisibilityReads {
  deleted: ReadonlySet<string>;
  /** Whether an agent's payment card's evidence failed its live check (`readPaymentEvidenceProblem`). */
  isUnsafe?: boolean;
  /** When his Later on this card ends, while it stands (`readLaterUntil`). */
  laterUntil?: string | undefined;
  now?: Date;
}

/** Why card `d` is or isn't on his screens now, and whether he can answer it. */
export function draftVisibilityOf(
  d: Pick<
    SubmittedRequestForOwner,
    "agent" | "ask" | "at" | "delivered" | "id" | "origin" | "state" | "subject"
  >,
  { deleted, isUnsafe = false, laterUntil, now = clock() }: DraftVisibilityReads
): DraftVisibility {
  const hiddenBy: DraftHiddenBy[] = [];
  // A card the gate holds or sent back is not open either: its delivery below says which.
  if (d.state === "waiting") {
    hiddenBy.push({ why: "waiting" });
  } else if (d.state === "scheduled") {
    hiddenBy.push({ why: "scheduled" });
  } else if (
    d.state !== "open" &&
    d.state !== "held" &&
    d.state !== "sent_back"
  ) {
    hiddenBy.push({ why: "not open" });
  }
  // His own typed card is never gated.
  if (!isOwnerComposedMessage(d)) {
    const delivery = deliveryOf(d, now);
    if (delivery.state === "pending" && !delivery.visibleInLife) {
      hiddenBy.push({ why: "pending" });
    } else if (delivery.state === "held" && !delivery.visibleInLife) {
      hiddenBy.push({ until: delivery.until, why: "held" });
    } else if (delivery.state === "sent_back") {
      hiddenBy.push({ why: "sent back" });
    }
  }
  if (laterUntil !== undefined && !isOwnerComposedMessage(d)) {
    hiddenBy.push({ until: laterUntil, why: "later" });
  }
  const isDeleted = isHiddenByDeletion(deleted, d);
  if (isDeleted) {
    hiddenBy.push({ why: "deleted" });
  }
  if (isUnsafe) {
    hiddenBy.push({ why: "unsafe" });
  }
  if (isOwnerComposedMessage(d)) {
    hiddenBy.push({ why: "typed" });
  }
  return { hiddenBy, isAnswerable: d.state === "open" && !isDeleted };
}

/**
 * The reasons each reader hides a card for: one draft, shown wherever it should be (the owner's ruling of 18 Dec 2026).
 * Screens of what is in the chat hide what he put off; the places that list what he owes keep it and say when it comes
 * back. Where a reader stays quieter than a screen, its entry says why.
 */
export const DRAFT_READERS = {
  /** The chat page, the chat list and their stamps (`chat-draft-visibility.ts`). */
  chatPage: [
    "not open",
    "waiting",
    "pending",
    "held",
    "sent back",
    "later",
    "deleted",
    "unsafe",
    "typed",
  ],
  /** What Life may bring up first when he opens the app (`host/life-thread/first-message.ts`): only a card his screens show now, never one he put off. */
  firstMessage: [
    "not open",
    "scheduled",
    "waiting",
    "pending",
    "held",
    "sent back",
    "later",
    "deleted",
    "unsafe",
  ],
  /** `read_matter`'s `requestsForOwner` (`matter-tools.ts`): a card the gate has not read yet shows; Later and scheduled cards stay. */
  readMatter: ["not open", "waiting", "held", "sent back", "deleted", "unsafe"],
  /** A matter's row in his list (`openAgentQuestions` → `nextStepNow`, "waits on his answer"): what its page shows, so a row never says he owes a card its page doesn't have. */
  matterRow: [
    "not open",
    "scheduled",
    "waiting",
    "held",
    "sent back",
    "deleted",
    "unsafe",
  ],
  /**
   * The open requests (`readOpenRequests`: the badge, the status's `left`, the nightly, the thread's open asks): what he owes an
   * answer, so a card he put off stays, with when it comes back, and one the gate has not read yet counts (its asker
   * sees it there). The thread and pushes hide those themselves (`lifeThread`, `push`).
   */
  openRequests: [
    "not open",
    "scheduled",
    "waiting",
    "held",
    "sent back",
    "deleted",
    "unsafe",
  ],
  /**
   * Pushes (`owner-request-push.ts`): quieter than any screen. Never a card he put off (its notification goes), nor one
   * whose push the gate holds while it shows on his screens; that last one by its delivery (`notDelivered`), since `held`
   * here is only the hold that hides a card.
   */
  push: [
    "not open",
    "scheduled",
    "waiting",
    "pending",
    "held",
    "sent back",
    "later",
    "deleted",
    "unsafe",
  ],
  /**
   * His conversation with Life (`read_life_conversation`): his history too, so a closed card shows; a card he put off
   * stays as an ask with state `later`. Never one still waiting its turn or deleted (its step's too).
   */
  lifeThread: ["waiting", "pending", "held", "sent back", "deleted", "unsafe"],
} as const satisfies Record<string, readonly DraftHiddenBy["why"][]>;

/** Whether reader `reader` shows a card whose visibility is `v`. */
export const isShownTo = (
  reader: keyof typeof DRAFT_READERS,
  v: DraftVisibility
) => {
  const hides: readonly DraftHiddenBy["why"][] = DRAFT_READERS[reader];
  return !v.hiddenBy.some((h) => hides.includes(h.why));
};
