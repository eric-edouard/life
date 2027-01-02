import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { ChannelEvent, EventChannel } from "../../events/event-channels";
import { EVENT_CHANNELS, isOnOrAfter } from "../../events/event-channels";
import { matcherOf } from "../../events/event-match";
import { accessStepsOf } from "../../memory/asks/access";
import { readComputerHandoffs } from "../../memory/asks/computer-handoff";
import {
  accessOf,
  amountOf,
  HALF_CENT,
  isToPayee,
  payeeNamesOf,
} from "../../memory/asks/needs";
import type { LookForDone } from "../../memory/needs-owner/answer-owner-request";
import { recordDoneSeenIfOpen } from "../../memory/needs-owner/answer-owner-request";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import { fixesNow } from "../../memory/owner-requests/requests-for-owner";
import type {
  DoneSeen,
  SubmittedRequestForOwner,
} from "../../memory/owner-requests/submitted-request-events";
import { doneSeenByOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { dayStart, localDate } from "../../memory/time/zone-store";
import type { EventFilter } from "../../records/registered-agent";
import { readSignIns } from "../health/networks-to-sign-in";
import {
  clearComputerHandoff,
  clearComputerHandoffs,
  placeComputerHandoff,
  updateComputerHandoff,
} from "../platform/computer-handoffs";
import {
  messagesAutomationDetailOf,
  messagesAutomationStepsOf,
  readAccessNow,
} from "../platform/mac-access";

// Life seeing a card's step done itself (`doneSeenBy`, the asks contract): the card's filter, built from its needs, is
// tested by the one matcher (`matcherOf`) over the payments channel's events, never a second matcher (amendment 1). Two
// callers: his pick of the card's `looks` option (`lookForDone`, given to `answerSubmittedRequest`) and the watcher's look
// while a card is open (`lookForPaymentsDone`), which writes `seen` (or takes back a stale `maybe`): a statement imported days late still ends it.
// An access card is seen on the Mac instead (`lookAtMac`, `lookForAccessDone`): its steps all done.

/** How often the watcher looks while a payment card is open: the payments channel's own beat. */
const LOOK_EVERY = 5 * MIN;

const paymentsChannel = EVENT_CHANNELS.find((c) => c.name === "payments");
if (!paymentsChannel) {
  throw new Error("missing payments event channel");
}
const PAYMENTS: EventChannel = paymentsChannel;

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
      d.doneSeen?.state === "seen" &&
      d.doneSeen.eventId !== undefined &&
      d.doneSeen.eventId !== ""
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
    if (!seen) {
      continue;
    }
    claimed.add(seen.eventId);
    found.set(d.id, { eventId: seen.eventId, state: "seen" });
  }
  for (const d of cards.filter((c) => !found.has(c.id))) {
    const left = ofAmount.get(d.id)?.filter((e) => !claimed.has(e.eventId));
    const [only] = left ?? [];
    if (only && left?.length === 1) {
      const paidAt = only.at ?? only.day;
      found.set(d.id, {
        eventId: only.eventId,
        ...(paidAt !== "" ? { paidAt } : {}),
        ...(only.payee !== undefined && only.payee !== ""
          ? { payee: only.payee }
          : {}),
        state: "maybe",
      });
    }
  }
  return found;
}

/**
 * His "Show on my computer" on access card `d`: every step done, the card is seen and any menu-bar handoff cleared;
 * else its steps are placed in Life's menu bar (`place`, never opening permission prompts or System Settings by
 * itself) and nothing is seen: his answer is voided and the card stays open, ticking.
 */
export async function lookAtMac(
  d: Pick<SubmittedRequestForOwner, "id" | "needs"> & { title?: string },
  read = readAccessNow,
  place = placeComputerHandoff
): Promise<{ state: "seen" } | undefined> {
  const need = accessOf(d.needs);
  if (!need) {
    return undefined;
  }
  const steps = accessStepsOf(need.steps, await read());
  const next = steps.find((step) => step.status !== "done");
  if (!next) {
    clearComputerHandoff(d.id);
    return { state: "seen" as const };
  }
  await place({
    action: { check: next.check, kind: "access", status: next.status },
    detail: next.text,
    id: d.id,
    steps: steps.map(({ check, status, text }) => ({ check, status, text })),
    title: d.title ?? next.text,
  });
  return undefined;
}

/**
 * His answer's look: on an access card, his Mac (`lookAtMac`); else the payment that shows `d`'s step done. A `maybe`
 * is seen only when it is the one his card showed him (his tap is his yes to it); a new one is put to him first.
 */
export const lookForDone: LookForDone = async (d) => {
  if (doneSeenByOf(d) === "access") {
    return await lookAtMac(d);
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
    // Each line in the owner-requests turn, on a card still open then (`recordDoneSeenIfOpen`); one refused busy waits for the next look.
    await Promise.allSettled(
      open.flatMap(({ doneSeen: was, id }) => {
        const found = seenDone.get(id);
        if (!found) {
          // A `maybe` whose payment another card took (or that is no longer its only one) is taken back.
          return was?.state === "maybe"
            ? [recordDoneSeenIfOpen(id, { state: "not_found" })]
            : [];
        }
        // A `maybe` is put to him once, not every look.
        return was?.state === found.state && was.eventId === found.eventId
          ? []
          : [recordDoneSeenIfOpen(id, found)];
      })
    );
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "watch.done-seen" });
  } finally {
    looking = false;
  }
}

let accessLooking = false;

/** Whether a `fix:*` handoff id still belongs to an open fix card in `openFixRefs`. */
const isFixHandoffOpen = (id: string, openFixRefs: ReadonlySet<string>) =>
  openFixRefs.has(id) ||
  (id === "fix:messages-automation" &&
    [...openFixRefs].some((ref) => ref.startsWith("fix:messages-automation/")));

/**
 * The watcher's minute for computer handoffs and access cards:
 * 1. Clears any stale handoff whose underlying card is no longer open (lapsed, withdrawn, answered, deferred,
 *    fixed from the computer's own setup step, or carrying an outdated Messages automation build ref).
 * 2. When open access cards or Messages automation handoffs remain, reads permission statuses once (`read`),
 *    rewriting each active handoff's steps/detail/action as they change and marking access cards `seen` once all
 *    steps are done.
 */
export async function lookForAccessDone(read = readAccessNow, now = clock()) {
  const open = agentQuestionsNow(now).filter(
    (d) => d.state === "open" && doneSeenByOf(d) === "access"
  );
  const handoffs = readComputerHandoffs();
  if (accessLooking || (open.length === 0 && handoffs.length === 0)) {
    return;
  }
  accessLooking = true;
  try {
    const laterUntil = readLaterUntil(now);
    const openAccessIds = new Set(open.map((d) => d.id));
    const hasFixHandoff = handoffs.some((h) => h.id.startsWith("fix:"));
    const openFixRefs = hasFixHandoff
      ? new Set(
          fixesNow({ readSignIns }, localDate(now.toISOString())).map(
            (f) => f.ref
          )
        )
      : new Set<string>();
    const staleIds: string[] = [];
    const liveHandoffIds = new Set<string>();
    const liveMessagesHandoffIds: string[] = [];
    for (const h of handoffs) {
      const deferred = laterUntil(h.id) !== undefined;
      const isOpen = h.id.startsWith("fix:")
        ? !deferred && isFixHandoffOpen(h.id, openFixRefs)
        : !deferred && openAccessIds.has(h.id);
      if (!isOpen) {
        staleIds.push(h.id);
        continue;
      }
      liveHandoffIds.add(h.id);
      if (
        h.action.kind === "messages-automation" ||
        h.id === "fix:messages-automation" ||
        h.id.startsWith("fix:messages-automation/")
      ) {
        liveMessagesHandoffIds.push(h.id);
      }
    }
    clearComputerHandoffs(staleIds);
    if (open.length === 0 && liveMessagesHandoffIds.length === 0) {
      return;
    }
    const statuses = await read();
    await Promise.allSettled(
      open.flatMap((d) => {
        const need = accessOf(d.needs);
        if (need === undefined) {
          return [];
        }
        const steps = accessStepsOf(need.steps, statuses);
        const next = steps.find((step) => step.status !== "done");
        if (next === undefined) {
          clearComputerHandoff(d.id);
          return [recordDoneSeenIfOpen(d.id, { state: "seen" })];
        }
        if (liveHandoffIds.has(d.id)) {
          updateComputerHandoff(d.id, {
            action: { check: next.check, kind: "access", status: next.status },
            detail: next.text,
            steps: steps.map(({ check, status, text }) => ({
              check,
              status,
              text,
            })),
          });
        }
        return [];
      })
    );
    if (liveMessagesHandoffIds.length > 0) {
      const steps = messagesAutomationStepsOf(statuses);
      const detail = messagesAutomationDetailOf(steps);
      for (const id of liveMessagesHandoffIds) {
        updateComputerHandoff(id, {
          action: { kind: "messages-automation" },
          ...(detail !== undefined ? { detail } : {}),
          steps,
        });
      }
    }
  } finally {
    accessLooking = false;
  }
}
