import { settings } from "../../core/settings";
import type { AccessStatuses } from "../../memory/asks/access";
import { bubblesOf } from "../../memory/asks/draft";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import { withoutUnsafePaymentDetails } from "../../memory/lookups/payment-evidence";
import { isMoveEndBack } from "../../memory/matters/matter-controls";
import type { MoveEnded } from "../../memory/matters/matter-direct";
import { shownMoveEndsOf } from "../../memory/matters/matter-direct";
import { agentQuestionCheckOf } from "../../memory/needs-owner/owner-request-model";
import type { rateOffersOf } from "../../memory/owner-requests/owner-request-after-answer";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  isOwnerComposedMessage,
  readSentRefsOf,
  shownOutcomeOf,
} from "../../memory/owner-requests/submitted-request-events";
import {
  actOutcomeOf,
  isHiddenByDeletion,
} from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
import { withNetworkIdentity } from "../../memory/people/read-people";
import type { readPeople } from "../../memory/people/read-people";
import { shownCardOf } from "../../memory/refs/refs";
import { readEventZone } from "../../memory/time/zone-store";
import type { Correction } from "../../records/correction";
import { answerIconOf } from "../../wire/answer-icon";
import { requestWithEventZones } from "../open-requests/open-requests";
import { undoOf } from "../owner-requests/answer-undo";

/** When his answer's send ended with the draft sent; null when it sent nothing. */
export const sentAtOf = (d: SubmittedRequestForOwner) =>
  actOutcomeOf(d, "send")?.kind === "sent" ? { at: d.send?.at } : null;

/** When a multi-message send stopped partway: how many went, out of how many, and the short reason. */
const stoppedOf = (d: SubmittedRequestForOwner) => {
  const send = actOutcomeOf(d, "send");
  return send?.kind === "send-failed" && send.stopped
    ? {
        of: send.stopped.of,
        sent: send.stopped.sent,
        why: send.stopped.why,
      }
    : null;
};

/** What every closed card of one thread read is drawn with, read once. */
export interface ClosedCardReads {
  access: AccessStatuses;
  offers: ReturnType<typeof rateOffersOf>;
  people: Awaited<ReturnType<typeof readPeople>>;
  /** His own message in place of each draft it withdrew, by the draft card's id (`readOwnMessagesOf`). */
  ownMessages: ReadonlyMap<string, OwnMessage>;
}

/** His own message in the chat, which took a draft's place: when it went, and whether that is sure. */
interface OwnMessage {
  at: string;
  isSent: boolean;
  /** Its bubbles; null when he wrote it in the network's app, deleted it, or it had none (a file). */
  words: string[] | null;
}

/**
 * His own message in place of each of `closed`, his apps alone (`typed-card-readers.test.ts`): the typed card that
 * withdrew a draft, or the message Life saw him write in its chat. Only for a draft he was shown. Its words go with a
 * deletion of the card or of any message it sent; where those can't be told, with any deletion since.
 */
export function readOwnMessagesOf(
  closed: readonly SubmittedRequestForOwner[],
  { gone, now }: { gone: ReadonlySet<string>; now: Date }
): Map<string, OwnMessage> {
  const drafts = closed.filter(
    (d) => Boolean(d.withdrawn && d.draft) && d.shownAt !== undefined
  );
  const typed = new Map(
    readSubmittedRequestsByIds(
      [...new Set(drafts.flatMap((d) => d.withdrawn?.replacedBy ?? []))],
      now,
      { includeOwnerComposedMessages: true }
    )
      .filter((t) => isOwnerComposedMessage(t) && Boolean(t.answer && t.send))
      .map((t) => [t.id, t] as const)
  );
  const found = new Map<string, OwnMessage>();
  for (const { id, withdrawn } of drafts) {
    const own = typed.get(withdrawn?.replacedBy ?? "");
    if (own?.answer && own.send && own.draft) {
      const { isTraced, refs } = readSentRefsOf(own);
      const isSent = own.send.kind === "sent";
      // One that may have gone names no message, or only its first ones: what landed since his Send can't be told.
      const isGone =
        isHiddenByDeletion(gone, own) ||
        refs.some((r) => gone.has(r)) ||
        (!(isTraced && isSent) && hasDeletedSince(new Date(own.answer.at)));
      const words = bubblesOf(own.draft).filter((b) => b.trim() !== "");
      found.set(id, {
        at: own.send.at,
        isSent,
        words: isGone || words.length === 0 ? null : words,
      });
    } else if (withdrawn?.answeredInChatAt !== undefined) {
      found.set(id, {
        at: withdrawn.answeredInChatAt,
        isSent: true,
        words: null,
      });
    }
  }
  return found;
}

/** Why a card closed without his answer, and the card that took its place when one did: withdrawn, or past its deadline with a newer card in its place (`supersededBy`). */
const closedWhyOf = (
  d: SubmittedRequestForOwner,
  ownMessages: ClosedCardReads["ownMessages"]
) => {
  if (d.withdrawn) {
    const ownMessage = ownMessages.get(d.id);
    return {
      ...(ownMessage ? { ownMessage } : {}),
      replacedBy: d.withdrawn.replacedBy ?? null,
      why: d.withdrawn.why,
    };
  }
  return d.supersededBy !== undefined && d.supersededBy.length > 0
    ? { replacedBy: d.supersededBy, why: "Replaced by a newer card" }
    : null;
};

/** An admin command's end as his card says it: its last line, never its whole output. */
const ranItemOf = (ran: SubmittedRequestForOwner["ran"]) =>
  ran
    ? {
        at: ran.at,
        error: ran.error ?? null,
        lastLine: ran.lastLine ?? null,
        result: ran.result,
      }
    : null;

/** A card he no longer needs to answer, as the thread shows it: the card as he was asked it (`agentQuestionCheckOf`, its chat's head and who it goes to), then his answer and what came of it, and his Undo while there is one. */
export const closedCardOf = (
  d: SubmittedRequestForOwner,
  { access, offers, ownMessages, people }: ClosedCardReads
) => {
  const safe = withoutUnsafePaymentDetails(d);
  const card = withNetworkIdentity(
    requestWithEventZones({
      ...agentQuestionCheckOf(safe, access, settings().payments?.payWith),
      confirm: [],
    }),
    new Map(),
    people
  );
  return {
    ...shownCardOf(card),
    /** What his answer's `adds` option made, as the answer's proof says them (`ownerRequestResult`); only of the answer that stands: one a `not sent:` or his Undo voided made nothing shown. */
    added: d.answer ? (shownOutcomeOf(d.added, "eventId") ?? null) : null,
    /** His "Run once": how the admin command ended (`unknown`: no result yet); null while it runs, or for any other card. */
    ...(d.answer?.purchase
      ? { purchaseResult: d.purchaseResult ?? { outcome: "unknown" } }
      : {}),
    ran: d.answer ? ranItemOf(d.ran) : null,
    answer: d.answer
      ? {
          at: d.answer.at,
          note: d.answer.note ?? null,
          options: d.answer.options,
          via: d.answer.via,
        }
      : null,
    /** "How am I doing?" on it (`rateOffersOf`): his mark so far, null when none; null when not asked. */
    rate: offers.has(d.id) ? { mark: offers.get(d.id)?.mark ?? null } : null,
    sent: sentAtOf(d),
    ...(d.runtimeApproval === undefined
      ? {}
      : { runtimeApproval: d.runtimeApproval }),
    ...(d.continuedAt === undefined ? {} : { continuedAt: d.continuedAt }),
    ...(stoppedOf(d) ? { stopped: stoppedOf(d) } : {}),
    undo: undoOf(d),
    withdrawn: closedWhyOf(d, ownMessages),
  };
};

/** His your move card he ended (`move-ended`), settled: its title, context and the line that raised it as he saw them. */
const endedMoveItemOf = (e: MoveEnded) => ({
  at: e.at,
  isOpen: false,
  kind: "ask" as const,
  later: null,
  ref: e.ref,
  requestForOwner: {
    answer: {
      at: e.at,
      note: e.note ?? null,
      options: [e.dropped ? "drop" : "done"],
    },
    ask: null,
    context: e.context ?? null,
    options: LIFE_OWNER_REQUESTS["your move"].options
      .filter((o) => "ends" in o)
      .map((o) => ({ icon: answerIconOf(o), id: o.id, label: o.label })),
    question: e.title,
    rate: null,
    said: e.said ?? null,
    sent: null,
    title: e.title,
    undo: { line: null },
    withdrawn: null,
  },
  state: "settled" as const,
  timeZone: readEventZone(e.at),
});

/** His your move cards he ended, settled while their Undo shows (`shownMoveEndsOf`). */
export function endedMoveItemsOf(
  corrections: readonly Correction[],
  now: Date,
  gone: ReadonlySet<string>
) {
  // ponytail: any deletion from when its words were read hides its stored words (`said`, `context`); match its refs if that hides too much.
  const lastDeleted = Date.parse(
    corrections.findLast((c) => c.kind === "deleted")?.at ?? ""
  );
  return shownMoveEndsOf(corrections, now, isMoveEndBack, gone).map((e) =>
    endedMoveItemOf(
      lastDeleted >= Date.parse(e.wordsReadAt ?? e.at)
        ? { ...e, context: null, said: null }
        : e
    )
  );
}
