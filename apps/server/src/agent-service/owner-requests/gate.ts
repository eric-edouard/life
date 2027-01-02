import { isDeepStrictEqual } from "node:util";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import { lastTurnsOf } from "../../agent-service-reads/agent-service-turn-reads";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import {
  HELD_FOR,
  holdingTurnStart,
} from "../../agent-service-reads/main-turn-hold";
import { clock, daysBefore, iso, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readPreferences } from "../../core/settings";
import { SENT_BACK } from "../../events/events";
import { ownerMomentNow } from "../../host/owner-requests/owner-state";
import type { StoredDraft } from "../../memory/asks/draft";
import { OWNER } from "../../memory/identity/read-truth";
import { readPaymentEvidenceProblem } from "../../memory/lookups/payment-evidence";
import { instructionsNow } from "../../memory/matters/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { recordDeliveredIfPending } from "../../memory/needs-owner/answer-owner-request";
import type { GateVerdict } from "../../memory/owner-requests/gate-verdict";
import {
  effectsOf,
  gateVerdictOf,
} from "../../memory/owner-requests/gate-verdict";
import {
  deliveryOf,
  isFaceIdInlineHold,
  isPushToCome,
  isStandingSendHold,
  STANDING_SEND,
} from "../../memory/owner-requests/owner-request-delivery";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { readSubmittedRequestEventsSinceSeq } from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { DELIVERED_NOTE_MAX } from "../../memory/owner-requests/submitted-request-events";
import { CARD_FOLD } from "../../memory/owner-requests/submitted-request-state";
import {
  readExchangeCounts,
  replyHourOf,
} from "../../memory/people/exchange-counts";
import { readPeople } from "../../memory/people/read-people";
import { dayNow, dayStart, zoneNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import { queue } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor } from "../store/agent-service-writes";
import { hisAskOf, isStandingAskCard, settleCardResults } from "./answered-ask";
import type { TickCards } from "./owner-request-asks";
import { FOLLOW_UP_CAUSES, tickCardsOf } from "./owner-request-asks";

// Deterministic delivery gate on every agent's card, code alone. It decides one thing, when the card pushes: from its
// asker's `push`, his interruption level (`minInterruptImpact`), the ask of his it answers, his instructions (`interrupt`, `quiet`, `batch`) and his
// moment (`ownerMomentNow`). A hold delays the push only: the card is in the open requests from the first look (`deliveryOf`).

/**
 * The next instant of his usual reply hour (`replyHourOf`) in a draft's 1:1 chat, after `now`, where he is; none for a
 * group, a new chat, or a person he answers at once. The person is the other sender of its last messages.
 */
export function replyAtOf(
  draft: StoredDraft | undefined,
  now: Date,
  // Read only for a 1:1 draft: the file is a few MB.
  counted = readExchangeCounts
) {
  const ref =
    draft && (draft.people === undefined || draft.people === 0)
      ? draft.recent?.find((m) => m.sender.ref !== OWNER)?.sender.ref
      : undefined;
  const hour =
    typeof ref === "string" && ref !== ""
      ? replyHourOf(counted()?.people[ref] ?? [], now)
      : undefined;
  if (hour === undefined) {
    return undefined;
  }
  const hm = `${String(hour).padStart(2, "0")}:00`;
  const today = dayNow(now);
  return [today, daysBefore(today, -1)]
    .map((day) => dayStart(day, zoneNow(), hm).getTime())
    .find((t) => t > now.getTime());
}

// A held cursor can replay a pre-upgrade delivery. Its deduplication ID is permanent.
const sentBackEventIdOf = (id: string): string => `${id}.decision.sent_back`;
/** How many of each owner's last turns `followUpsOf` reads: enough to find the one running when its card was asked. */
const FOLLOW_UP_TURNS = 20;

/** The cards of `pending` asked in a turn that follows what he just did (their assignment's turn running when each was asked), from the last turns of the assignment that asked it (its matter may have another now), read in one query. */
const followUpsOf = (
  db: AgentService["db"],
  pending: readonly SubmittedRequestForOwner[],
  owners: ReadonlyMap<string, string>
): Set<string> => {
  const askedOn = (d: SubmittedRequestForOwner) =>
    d.assignment ?? owners.get(d.id);
  const turns = lastTurnsOf(
    db,
    pending.flatMap((d) => askedOn(d) ?? []),
    FOLLOW_UP_TURNS
  );
  return new Set(
    pending.flatMap((d) => {
      const turn = turns
        .get(askedOn(d) ?? "")
        ?.find(
          (t) =>
            t.started_at <= d.at &&
            ((t.ended_at ?? "") === "" || (t.ended_at ?? "") >= d.at)
        );
      return turn !== undefined && FOLLOW_UP_CAUSES.has(turn.cause)
        ? [d.id]
        : [];
    })
  );
};

/** How far the gate queued sent-back cards: the card index's position (`owner_request_lines` seq) and its epoch. */
const SENT_BACK_CURSOR = "gate:sent_back";
/** The tick cards each store last queued sent-back cards through, all of them owned: an unchanged tick reads nothing. */
const queuedThrough = new WeakMap<AgentService["db"], TickCards["all"]>();

/**
 * Queues each card sent back since the cursor (`SENT_BACK_CURSOR`) into its assignment's queue (idempotent by `eventId`),
 * the cursor advanced in the same transaction: a crash after `recordDelivered` leaves the line past the cursor, queued
 * next tick. A card whose owner does not resolve keeps the cursor before it, retried next tick; one settled since
 * (withdrawn, answered) wakes no one.
 */
export const queueSentBacks = (
  { db }: AgentService,
  cards: TickCards
): void => {
  if (queuedThrough.get(db) === cards.all) {
    return;
  }
  // `<epoch> <seq>`: the epoch names the index's copy of the log (a rebuilt one starts again from its first line).
  const [epoch = "", seq = "0"] = (
    readCursor(db, SENT_BACK_CURSOR) ?? ""
  ).split(" ");
  const read = readSubmittedRequestEventsSinceSeq(
    Number(seq),
    epoch,
    CARD_FOLD
  );
  const sentBack = new Set(
    read.rows.flatMap((l) =>
      l.kind === "delivered" && l.verdict === "send_back" ? [l.id] : []
    )
  );
  let isOwned = true;
  const events: {
    assignment: string;
    eventId: string;
    payload: { id: string };
  }[] = [];
  for (const d of cards.all) {
    if (!sentBack.has(d.id) || d.state !== "sent_back") {
      continue;
    }
    const assignment = cards.owners.get(d.id);
    if (assignment === undefined || assignment === "") {
      isOwned = false;
      continue;
    }
    events.push({
      assignment,
      eventId: sentBackEventIdOf(d.id),
      payload: { id: d.id },
    });
  }
  db.transaction(() => {
    if (events.length > 0) {
      queue(db, SENT_BACK, events);
    }
    if (isOwned) {
      saveCursor(db, SENT_BACK_CURSOR, `${read.epoch} ${read.lastSeq}`);
    }
  })();
  if (isOwned) {
    queuedThrough.set(db, cards.all);
  }
};

/** Card `d` dated for the gate by when it was asked: a draft's revision keeps the old card's `at`, which names an earlier turn (any other's `at` is its own). */
const askedNowOf = (d: SubmittedRequestForOwner): SubmittedRequestForOwner =>
  d.draft !== undefined && d.revises !== undefined && d.shownAt !== undefined
    ? { ...d, at: d.shownAt }
    : d;

/** How long a card whose gating failed waits before the next try. */
const RETRY_AFTER = 15 * MIN;

/** What every hold was last read on, by store: another reads the held cards again. */
const heldReadOn = new WeakMap<AgentService["db"], string>();
/** What his words and settings say now of every card: his instructions in force (one that ended leaves it), his level and his margin; and the cards finished work left to tell him (`settleCardResults`). */
const standingStampOf = (now: Date, telling: readonly string[]) =>
  JSON.stringify([
    telling,
    readPreferences().minInterruptImpact,
    readPreferences().cardDeadlineMarginHours,
    instructionsNow(now).map((i) => i.id),
  ]);

/**
 * The gate's step of the agent service's tick: queues any newly sent-back card into its agent's queue (`SENT_BACK`, facts only),
 * then gives each agent's card whose push is to decide (`deliveryOf` pending: not read yet, or its hold ended) its
 * verdict, one `delivered` line. When his instructions or his level changed since (or at the helper's start), the held
 * cards are read again too, so "stop" holds a waiting push and its end releases it. Every such card at once, his moment
 * read once: a burst is gated in one tick. The cards are the tick's (`tickCardsOf`), never the whole fold.
 */
export async function checkPendingOwnerRequests(
  agentService: AgentService,
  now = clock()
) {
  const { db } = agentService;
  const cards = tickCardsOf(db, now);
  queueSentBacks(agentService, cards);
  const telling = settleCardResults(agentService, now);
  const toCome = cards.all.filter(
    // His hand edit is his own answer to its moment: its push is never the gate's.
    (d) =>
      d.state === "open" &&
      d.handEditedAt === undefined &&
      isPushToCome(d, now) &&
      // On its way by itself: nothing to decide until its hold ends.
      !(isStandingSendHold(d.delivered) && deliveryOf(d, now).state === "held")
  );
  if (toCome.length === 0) {
    return;
  }
  const standing = standingStampOf(now, telling);
  const due = (
    heldReadOn.get(db) === standing
      ? toCome.filter((d) => deliveryOf(d, now).state === "pending")
      : toCome
  ).map(askedNowOf);
  let isEachRecorded = true;
  if (due.length > 0) {
    const followUps = followUpsOf(db, due, cards.owners);
    const moment = await ownerMomentNow(now);
    const isMainHolding = holdingTurnStart(db, now) !== null;
    const main = isMainHolding ? agentInRole(db, "main")?.id : undefined;
    for (const d of due) {
      const isRecorded = await gateCardOrRetry(
        d,
        {
          isFollowUp: followUps.has(d.id),
          readHisAsk: () => hisAskOf(agentService, d),
          isStandingAsk: () => isStandingAskCard(db, d),
          mayWait: d.agent !== main && isMainHolding,
        },
        moment,
        now
      );
      isEachRecorded &&= isRecorded;
    }
  }
  // A card left as it was is read again next tick: a release is never missed.
  if (isEachRecorded) {
    heldReadOn.set(db, standing);
  }
}

/** `gateCard`; one that fails never holds the others, nor loses its push: it shows, and is read again (`RETRY_AFTER`). False when even that could not be written. */
async function gateCardOrRetry(
  ...[d, asked, moment, now]: Parameters<typeof gateCard>
) {
  try {
    await gateCard(d, asked, moment, now);
    return true;
  } catch (error: unknown) {
    const onError = (e: unknown) =>
      log("agent-service.gate", {
        ...errorOf(e),
        ok: false,
        requestForOwner: d.id,
      });
    onError(error);
    return await recordDeliveredIfPending(
      d.id,
      {
        rules: ["gate failed"],
        until: iso(now.getTime() + RETRY_AFTER),
        verdict: "hold",
      },
      now
    ).then(
      () => true,
      (error_: unknown) => {
        onError(error_);
        return false;
      }
    );
  }
}

/** Sends back a payment card whose cited evidence became deleted or unreadable before gating; returns true if sent back. */
const didSendBackInvalidPaymentCard = async (
  d: SubmittedRequestForOwner,
  now: Date
): Promise<boolean> => {
  const paymentProblem = readPaymentEvidenceProblem(d);
  if (paymentProblem === undefined) {
    return false;
  }
  await recordDeliveredIfPending(
    d.id,
    {
      note: clip(paymentProblem, DELIVERED_NOTE_MAX),
      rules: ["payment evidence"],
      verdict: "send_back",
    },
    now
  );
  log("agent-service.gate", {
    requestForOwner: d.id,
    rules: ["payment evidence"],
    verdict: "send_back",
  });
  return true;
};

/** Whether `v` only repeats the hold `d` is already under, for the same instructions: nothing to write, it is read again when that one ends. */
const isSameHold = (d: SubmittedRequestForOwner, v: GateVerdict, now: Date) =>
  v.verdict === "hold" &&
  d.delivered?.until !== undefined &&
  deliveryOf(d, now).state === "held" &&
  isDeepStrictEqual(d.delivered.rules, v.rules) &&
  isDeepStrictEqual(d.delivered.decidedBy, v.decidedBy) &&
  Date.parse(d.delivered.until) <= Date.parse(v.until);

/**
 * Whether card `d`'s first look can wait for the main session's running turn, which keeps it out of his thread meanwhile
 * (`deliveryOf`: it shows by itself 10 minutes after it was asked). Not a new version of a card he may already see, nor
 * one whose time would run out first.
 */
const isFirstLookToWait = (d: SubmittedRequestForOwner, now: Date) =>
  d.delivered === undefined &&
  d.revises === undefined &&
  Date.parse(d.deadline) - now.getTime() > HELD_FOR;

/**
 * The gate on one card `d`, from the card, his words, his level and his moment as they are now, never from what an
 * earlier look stored: a payment card whose evidence went is sent back, any other gets `gateVerdictOf`'s verdict.
 */
async function gateCard(
  d: SubmittedRequestForOwner,
  asked: {
    isFollowUp: boolean;
    readHisAsk: () => ReturnType<typeof hisAskOf>;
    isStandingAsk: () => boolean;
    /** The main session is answering him, and this card is not its own. */
    mayWait: boolean;
  },
  moment: Awaited<ReturnType<typeof ownerMomentNow>>,
  now: Date
) {
  if (await didSendBackInvalidPaymentCard(d, now)) {
    return;
  }
  // A message he let go by itself that did not: he hears it at any level, as a scheduled one's failure. Before any read
  // that may fail: a retry's line would lose the rule.
  if (isStandingSendHold(d.delivered)) {
    await recordDeliveredIfPending(
      d.id,
      { rules: [STANDING_SEND], verdict: "deliver" },
      now
    );
    return;
  }
  const instructions = requestInstructionsOf(
    withDraftPerson(await readPeople(), {
      draft: d.draft,
      matter: d.matter,
      project: d.project,
    })
  );
  const preferences = readPreferences();
  const askedAt = new Date(d.at);
  const effects = effectsOf(instructions, askedAt);
  if (
    asked.mayWait &&
    isFirstLookToWait(d, now) &&
    effects.effect !== "interrupt"
  ) {
    return;
  }
  const replyAt = replyAtOf(d.draft, askedAt);
  const hisAsk = asked.readHisAsk();
  const isHisAsk =
    hisAsk === "owed" || (hisAsk === undefined && asked.isStandingAsk());
  // An inline Face ID check he left: its asker waits in the turn, so it pushes as one asked outside Ask Life does.
  const v: GateVerdict = isFaceIdInlineHold(d.delivered)
    ? { rules: ["face id"], verdict: "deliver" }
    : gateVerdictOf({
        askedAt: askedAt.getTime(),
        ...(d.badMomentSince === undefined
          ? {}
          : { badSince: Date.parse(d.badMomentSince) }),
        ...(moment.badUntil === undefined ? {} : { badUntil: moment.badUntil }),
        deadline: d.deadline,
        isFollowUp: asked.isFollowUp,
        isAlreadyTold: hisAsk === "told",
        isHisAsk,
        isNotUseful:
          d.matter !== undefined &&
          readMatterById(readMergedInto()(d.matter))?.feedback === "not_useful",
        level: preferences.minInterruptImpact,
        marginHours: preferences.cardDeadlineMarginHours,
        now: clock(),
        ...(d.push === undefined ? {} : { push: d.push }),
        ...(replyAt === undefined ? {} : { replyAt }),
        ...effects,
      });
  if (isSameHold(d, v, now)) {
    return;
  }
  await recordDeliveredIfPending(d.id, { ...v, isHisAsk }, now);
  log("agent-service.gate", {
    requestForOwner: d.id,
    rules: v.rules,
    verdict: v.verdict,
  });
}
