import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { ChannelEvent, EventChannel } from "../../events/event-channels";
import { EVENT_CHANNELS, isOnOrAfter } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import { nextAccessStepOf } from "../../memory/asks/access";
import {
  accessOf,
  amountOf,
  HALF_CENT,
  isToPayee,
  payeeNamesOf,
} from "../../memory/asks/needs";
import type { LookForDone } from "../../memory/owner-requests/answer-submitted-request";
import { recordDoneSeen } from "../../memory/owner-requests/answer-submitted-request";
import type {
  DoneSeen,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import { doneSeenByOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { dayStart, localDate } from "../../memory/time/zone-store";
import type { EventFilter } from "../../records/registered-agent";
import { readAccessNow, showAccessStepOnMac } from "../setup/mac-access";

// Life seeing a card's step done itself (`doneSeenBy`, the asks contract): the card's filter, built from its needs, is
// tested by the one matcher (`matcherOf`) over the payments channel's events, never a second matcher (amendment 1). Two
// callers: his pick of the card's `looks` option (`lookForDone`, given to `answerSubmittedRequest`) and the watcher's look
// while a card is open (`lookForPaymentsDone`), which writes `seen` (or takes back a stale `maybe`): a statement imported days late still ends it.
// An access card is seen on the Mac instead (`lookAtMac`, `lookForAccessDone`): its steps all done.

/** How often the watcher looks while a payment card is open: the payments channel's own beat. */
const LOOK_EVERY = 5 * MIN;

const PAYMENTS = EVENT_CHANNELS.find(
  (c) => c.name === "payments"
) as EventChannel;

/** The filter that sees `d`'s payment by its amount: money out of exactly its `amount` need, in its own currency. */
function doneSeenFilterOf(
  d: Pick<SubmittedRequestForOwner, "needs">
): EventFilter | undefined {
  const amount = amountOf(d.needs);
  return (
    amount && {
      above: amount.value - HALF_CENT,
      below: amount.value + HALF_CENT,
      channels: [PAYMENTS.name],
      quantity: `${amount.currency.toLowerCase()}_out`,
    }
  );
}

/**
 * Whether `e` may be `d`'s payment: its amount by the one matcher, paid in the card's own currency (`eur_out` also
 * holds every payment's EUR value), booked on or after the card's day. Whether it is to its payee is `isToPayee`'s.
 */
function amountTestOf(d: Omit<SubmittedRequestForOwner, "state">) {
  const filter = doneSeenFilterOf(d);
  const isMatch = filter && matcherOf(filter);
  const currency = amountOf(d.needs)?.currency;
  const since = dayStart(localDate(d.at)).toISOString();
  return (
    isMatch &&
    ((e: ChannelEvent) =>
      isMatch(e.matchable) &&
      e.payload.currency === currency &&
      isOnOrAfter(e, since))
  );
}

/** What a look finds for one card: `seen`, or a `maybe` to put to him. */
export type PaymentSeen = Pick<
  DoneSeen,
  "eventId" | "paidAt" | "payee" | "state"
>;

/**
 * Each card's payment, from one read of `channel`: `seen`, its amount (`amountTestOf`) to its payee by the bank's
 * name of it alone (`ChannelEvent.payee`, never his note); else a `maybe` when exactly one payment of its amount is
 * left, its payee's name not the card's (a Thai bank's own script, a cut, no name at all). One payment settles one
 * card: every card's `seen` is found before any `maybe`, so no card is asked about a payment another's is.
 */
export async function readSeenDone(
  cards: Omit<SubmittedRequestForOwner, "state">[],
  now = clock().getTime(),
  channel = PAYMENTS
) {
  const events = await channel.read(now);
  const claimed = new Set(
    agentQuestionsNow().flatMap((d) =>
      d.doneSeen?.state === "seen" && d.doneSeen.eventId
        ? [d.doneSeen.eventId]
        : []
    )
  );
  const found = new Map<string, PaymentSeen>();
  const ofAmount = new Map(
    cards.map((d) => {
      const isAmount = amountTestOf(d);
      return [d.id, isAmount ? events.filter(isAmount) : []] as const;
    })
  );
  for (const d of cards) {
    const names = payeeNamesOf(d.needs);
    const seen = ofAmount
      .get(d.id)
      ?.find((e) => !claimed.has(e.eventId) && isToPayee(e.payee ?? "", names));
    if (seen) {
      claimed.add(seen.eventId);
      found.set(d.id, { eventId: seen.eventId, state: "seen" });
    }
  }
  for (const d of cards.filter((c) => !found.has(c.id))) {
    const left = ofAmount.get(d.id)?.filter((e) => !claimed.has(e.eventId));
    const [only] = left ?? [];
    if (only && left?.length === 1) {
      found.set(d.id, {
        eventId: only.eventId,
        ...(only.at || only.day ? { paidAt: only.at ?? only.day } : {}),
        ...(only.payee ? { payee: only.payee } : {}),
        state: "maybe",
      });
    }
  }
  return found;
}

/**
 * His "I'm at my Mac" on access card `d`: every step done, the card is seen; else its first step not done is shown
 * on his Mac (`showAccessStepOnMac`) and nothing is seen: his answer is voided and the card stays open, ticking.
 */
export async function lookAtMac(
  d: Pick<SubmittedRequestForOwner, "id" | "needs">,
  read = readAccessNow,
  show = showAccessStepOnMac
): Promise<{ state: "seen" } | undefined> {
  const need = accessOf(d.needs);
  if (!need) {
    return undefined;
  }
  const next = nextAccessStepOf(need.steps, await read());
  if (!next) {
    return { state: "seen" as const };
  }
  await show(next.check, next.status);
  return undefined;
}

/**
 * His answer's look: on an access card, his Mac (`lookAtMac`); else the payment that shows `d`'s step done. A `maybe`
 * is seen only when it is the one his card showed him (his tap is his yes to it); a new one is put to him first.
 */
export const lookForDone: LookForDone = async (d) => {
  if (doneSeenByOf(d) === "access") {
    return lookAtMac(d);
  }
  // Every open payment card is read with it, so another card's own payment is never put to him as a `maybe` here.
  const open = agentQuestionsNow().filter(
    (x) => x.id !== d.id && x.state === "open" && doneSeenByOf(x) === "payment"
  );
  const found = (await readSeenDone([d, ...open])).get(d.id);
  const isShown =
    found?.state === "maybe" &&
    d.doneSeen?.state === "maybe" &&
    d.doneSeen.eventId === found.eventId;
  return isShown ? { eventId: found.eventId, state: "seen" } : found;
};

let lookedAt = Number.NEGATIVE_INFINITY;
let looking = false;

/**
 * The watcher's minute: at most every `LOOK_EVERY`, one at a time, one read for every open payment card (none open:
 * nothing read), a `seen` line for each card whose payment is in, and a `maybe` for one whose only payment of its amount
 * names someone else (`readSeenDone`), once. Nothing found writes nothing, the card stays, but over a `maybe` it showed:
 * that is now `not_found`, so a payment another card took is no longer put to him.
 */
export async function lookForPaymentsDone(now = clock().getTime()) {
  if (looking || now - lookedAt < LOOK_EVERY) {
    return;
  }
  const open = agentQuestionsNow().filter(
    (d) => d.state === "open" && doneSeenByOf(d) === "payment"
  );
  if (open.length === 0) {
    return;
  }
  looking = true;
  lookedAt = now;
  try {
    const seenDone = await readSeenDone(open, now);
    for (const { doneSeen: was, id } of open) {
      const found = seenDone.get(id);
      if (!found) {
        // A `maybe` whose payment another card took (or that is no longer its only one) is taken back.
        if (was?.state === "maybe") {
          recordDoneSeen(id, { state: "not_found" });
        }
      } else if (
        !(was?.state === found.state && was.eventId === found.eventId)
      ) {
        // A `maybe` is put to him once, not every look.
        recordDoneSeen(id, found);
      }
    }
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "watch.done-seen" });
  } finally {
    looking = false;
  }
}

let accessLooking = false;

/**
 * The watcher's minute for access cards: while one is open, one read of the Mac (`readAccessNow`, which also keeps the
 * statuses the cards show), and a `seen` line for each card whose steps are all done. A step refused or ignored
 * writes nothing: the card stays asked, never chased.
 */
export async function lookForAccessDone(read = readAccessNow) {
  const open = agentQuestionsNow().filter(
    (d) => d.state === "open" && doneSeenByOf(d) === "access"
  );
  if (accessLooking || open.length === 0) {
    return;
  }
  accessLooking = true;
  try {
    const statuses = await read();
    for (const d of open) {
      const need = accessOf(d.needs);
      if (need && !nextAccessStepOf(need.steps, statuses)) {
        recordDoneSeen(d.id, { state: "seen" });
      }
    }
  } finally {
    accessLooking = false;
  }
}
