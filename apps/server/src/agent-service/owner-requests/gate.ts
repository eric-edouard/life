import { isDeepStrictEqual } from "node:util";

import {
  MAIN_ASK,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { lastTurnsOf } from "../../agent-service-reads/agent-service-turn-reads";
import { clock, daysBefore, HOUR, iso, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Preferences } from "../../core/preferences";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import { MAIN_QUESTION, SENT_BACK } from "../../events/events";
import { ownerMomentNow } from "../../host/owner-requests/owner-state";
import type { StoredDraft } from "../../memory/asks/draft";
import { OWNER } from "../../memory/identity/read-truth";
import { readPaymentEvidenceProblem } from "../../memory/lookups/payment-evidence";
import type { instructionsFor } from "../../memory/matters/instructions";
import {
  decidingBetween,
  decidingOf,
  instructionsNow,
} from "../../memory/matters/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { recordDeliveredIfPending } from "../../memory/needs-owner/checked-background-writes";
import { nextTimeOfDayAt } from "../../memory/owner-requests/later-time";
import {
  BAD_MOMENT,
  deliveryOf,
  isFaceIdInlineHold,
  isPushToCome,
} from "../../memory/owner-requests/owner-request-delivery";
import { requestInstructionsOf } from "../../memory/owner-requests/owner-request-problems";
import { readSubmittedRequestEventsSinceSeq } from "../../memory/owner-requests/owner-request-store";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { DELIVERED_NOTE_MAX } from "../../memory/owner-requests/submitted-request-events";
import { CARD_FOLD } from "../../memory/owner-requests/submitted-request-state";
import {
  readExchangeCounts,
  replyHourOf,
} from "../../memory/people/exchange-counts";
import { dayNow, dayStart, zoneNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import type { AgentService } from "../store/agent-service-writes";
import { queue, saveCursor } from "../store/agent-service-writes";
import type { TickCards } from "./owner-request-asks";
import { tickCardsOf } from "./owner-request-asks";

type Instruction = ReturnType<typeof instructionsFor>[number];

// Deterministic delivery gate on every agent's card, code alone. It decides one thing, when the card pushes: from its
// asker's `push`, his interruption level (`minInterruptImpact`), his instructions (`interrupt`, `quiet`, `batch`) and his
// moment (`ownerMomentNow`). A hold delays the push only: the card is in his inbox from the first look (`deliveryOf`).

/** His hold preferences (`cardMaxHoldHours`, `cardDeadlineMarginHours`), in ms. */
interface CardHolds {
  deadlineMargin: number;
  maxHold: number;
}
/** `preferences` as the gate takes them. Pure. */
export const cardHoldsOf = (
  p: Pick<Required<Preferences>, "cardDeadlineMarginHours" | "cardMaxHoldHours">
): CardHolds => ({
  deadlineMargin: p.cardDeadlineMarginHours * HOUR,
  maxHold: p.cardMaxHoldHours * HOUR,
});
/** A margin of 0 still pushes before the deadline, never once it passed. */
const LEAST_MARGIN = 5 * MIN;
const DEFAULT_HOLDS = cardHoldsOf(PREFERENCE_DEFAULTS);

/** What code decides; `rules` are the limits and effects that decided it, `decidedBy` his instructions behind them. */
export type GateVerdict = { decidedBy?: string[]; rules: string[] } & (
  | { silent?: true; verdict: "deliver" }
  | { until: string; verdict: "hold" }
);

/** What the verdict rests on: the card, his level, his instructions' effects on it and his moment. */
export interface GateFacts {
  /** When the card was asked (now when left out). */
  askedAt?: number;
  /** Since when a bad moment has held it, when one does (`badMomentSince`). */
  badSince?: number;
  /** Until when now is a bad moment for him (`ownerMomentNow`), when it is. */
  badUntil?: number;
  /** His `batch` moment for it (`effectsOf`), when one holds on it. */
  batchAt?: number;
  deadline: string;
  /** His instructions behind each rule that rests on them, by its name (`effectsOf`). */
  decidedBy?: Readonly<Record<string, string[]>>;
  /** `interrupt` or `quiet` in force on it, by the one precedence (`effectOf`). */
  effect?: "interrupt" | "quiet";
  /** His hold preferences (`cardHoldsOf`); his defaults when left out. */
  holds?: CardHolds;
  /** It follows what he just did (`followUpsOf`). */
  isFollowUp?: boolean;
  /** He marked its matter not useful (his bad mark on one of its cards). */
  isNotUseful?: boolean;
  isSensitive?: boolean;
  /** His interruption level; the default when left out. */
  level?: Preferences["minInterruptImpact"];
  now: Date;
  /** The asker's; none asked: `now` when due within his longest hold, else `none`. */
  push?: SubmittedRequestForOwner["push"];
  /** When the `quiet` holding it ends, when his words named a time. */
  quietUntil?: number;
  /** A draft's: his first usual reply hour in its chat after the ask (`replyAtOf`), when he answers it in batches. */
  replyAt?: number;
}

/** The card's verdict, with his instructions behind the rule that decided it (the last one named). Pure. */
export function gateVerdictOf(f: GateFacts): GateVerdict {
  const v = verdictOf(f);
  const ids = f.decidedBy?.[v.rules.at(-1) ?? ""];
  return ids ? { ...v, decidedBy: ids } : v;
}

/**
 * When a card pushes, the one rule (pure), strongest first. Never: a sensitive subject, a deadline already passed, a
 * matter he marked not useful (but by his `interrupt` or on a follow-up). His `quiet` holds it as long as it lasts, its deadline included. His `interrupt` pushes
 * it. A follow-up to what he just did pushes at any level and moment, but one asked `none`. Then the asker's `push` at his level: `none` never pushes, but at Everything, where it reads as
 * `good_moment`; `good_moment` waits for its deadline's margin at Urgent only. What is left waits for his `batch` moment, a
 * bad moment (`maxHold` at most) and, but for `now`, his reply hour; `now` waits for none that its deadline comes before.
 * No wait but `quiet` goes past the margin before its deadline: there it pushes, even in a bad moment.
 */
function verdictOf(f: GateFacts): GateVerdict {
  const now = f.now.getTime();
  const deadline = Date.parse(f.deadline);
  const { deadlineMargin, maxHold } = f.holds ?? DEFAULT_HOLDS;
  const isFollowUp = f.isFollowUp === true && f.push !== "none";
  const never = neverPushedOf(f, isFollowUp, deadline <= now);
  if (never) {
    return { rules: [never], silent: true, verdict: "deliver" };
  }
  if (f.effect === "quiet") {
    return {
      rules: ["quiet"],
      until: iso(Math.min(f.quietUntil ?? deadline, deadline)),
      verdict: "hold",
    };
  }
  if (f.effect === "interrupt" || isFollowUp) {
    return {
      rules: [f.effect === "interrupt" ? "interrupt" : "follow-up"],
      verdict: "deliver",
    };
  }
  const level = f.level ?? PREFERENCE_DEFAULTS.minInterruptImpact;
  const asked = f.push ?? (deadline - now <= maxHold ? "now" : "none");
  if (asked === "none" && level !== "low") {
    return {
      rules: [f.push ? "inbox only" : "no push asked"],
      silent: true,
      verdict: "deliver",
    };
  }
  const isUrgent = asked === "now";
  const margin = deadline - Math.max(deadlineMargin, LEAST_MARGIN);
  const [wait] = waitsOf(f, {
    deadline,
    isUrgent,
    level,
    margin,
    maxHold,
    now,
  });
  if (!wait) {
    return { rules: [isUrgent ? "urgent" : "good moment"], verdict: "deliver" };
  }
  const until = Math.min(wait.at, margin);
  return until > now
    ? { rules: [wait.rule], until: iso(until), verdict: "hold" }
    : { rules: [wait.rule, "deadline near"], verdict: "deliver" };
}

/** The rule of a card on a subject he keeps off his lock screen. */
const SENSITIVE = "sensitive: no push";

/** Why a card never pushes, whatever his level; undefined when it may. */
const neverPushedOf = (
  f: GateFacts,
  isFollowUp: boolean,
  isPastDeadline: boolean
) => {
  if (f.isSensitive) {
    return SENSITIVE;
  }
  if (isPastDeadline) {
    return "deadline passed: no push";
  }
  return f.isNotUseful === true && f.effect !== "interrupt" && !isFollowUp
    ? "not useful: no push"
    : undefined;
};

/** What a card's push waits for still, each to when, the longest first: none, it pushes now. */
function waitsOf(
  f: GateFacts,
  c: {
    deadline: number;
    isUrgent: boolean;
    level: Preferences["minInterruptImpact"];
    margin: number;
    maxHold: number;
    now: number;
  }
) {
  const isWaiting = (at: number | undefined): at is number =>
    at !== undefined && at > c.now && !(c.isUrgent && c.deadline < at);
  const badEnds = (f.badSince ?? c.now) + c.maxHold;
  return [
    ...(isWaiting(f.batchAt) ? [{ at: f.batchAt, rule: "batch" }] : []),
    ...(isWaiting(f.badUntil) && badEnds > c.now
      ? [{ at: Math.min(f.badUntil, badEnds), rule: BAD_MOMENT }]
      : []),
    ...(c.level === "high" && !c.isUrgent
      ? [{ at: c.margin, rule: "urgent only" }]
      : []),
    ...(!c.isUrgent &&
    isWaiting(f.replyAt) &&
    f.replyAt - (f.askedAt ?? c.now) <= c.maxHold
      ? [{ at: f.replyAt, rule: "reply time" }]
      : []),
  ].toSorted((a, b) => b.at - a.at);
}

/**
 * What of his instructions in force on a card the gate's code enforces, by the one precedence (`decidingOf`): `interrupt`
 * or `quiet` (with when it ends), and his `batch` moment. A batch counts from the later of the ask and his words, so a
 * card whose moment came is never held for the next one. `decidedBy`: which of them each rule rests on.
 */
export function effectsOf(
  list: readonly Instruction[],
  askedAt: Date
): Pick<
  GateFacts,
  "batchAt" | "decidedBy" | "effect" | "isSensitive" | "quietUntil"
> {
  const deciding = decidingBetween(list, "interrupt", "quiet");
  // Across the lines left a refusal beats a grant.
  const quiets = deciding.filter((i) => i.effect.kind === "quiet");
  // The first to end: the card is read again then, on what is left.
  const quietEnds = quiets.flatMap((i) =>
    i.until ? [Date.parse(i.until)] : []
  );
  const batches = decidingOf(list, ["batch"]).flatMap((b) => {
    const at = nextTimeOfDayAt(
      b.effect.times ?? [],
      new Date(Math.max(askedAt.getTime(), Date.parse(b.at)))
    );
    return at === undefined ? [] : [{ at, id: b.id }];
  });
  // Of the batch lines the precedence leaves, the most restrained: the latest moment.
  const batchAt = Math.max(...batches.map((b) => b.at));
  const sensitive = list.filter((i) => i.effect.kind === "sensitive");
  const effect = quiets.length > 0 ? "quiet" : "interrupt";
  const decidedBy = {
    ...(batches.length > 0 && {
      batch: batches.filter((b) => b.at === batchAt).map((b) => b.id),
    }),
    ...(deciding.length > 0 && {
      [effect]: (quiets.length > 0 ? quiets : deciding).map((i) => i.id),
    }),
    ...(sensitive.length > 0 && { [SENSITIVE]: sensitive.map((i) => i.id) }),
  };
  return {
    ...(batches.length > 0 ? { batchAt } : {}),
    ...(Object.keys(decidedBy).length > 0 ? { decidedBy } : {}),
    ...(deciding.length > 0 ? { effect } : {}),
    ...(sensitive.length > 0 ? { isSensitive: true } : {}),
    ...(quietEnds.length > 0 ? { quietUntil: Math.min(...quietEnds) } : {}),
  };
}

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
    draft && !draft.people
      ? draft.recent?.find((m) => m.sender.ref !== OWNER)?.sender.ref
      : undefined;
  const hour = ref ? replyHourOf(counted()?.people[ref] ?? [], now) : undefined;
  if (hour === undefined) {
    return;
  }
  const hm = `${String(hour).padStart(2, "0")}:00`;
  const today = dayNow(now);
  return [today, daysBefore(today, -1)]
    .map((day) => dayStart(day, zoneNow(), hm).getTime())
    .find((t) => t > now.getTime());
}

// A held cursor can replay a pre-upgrade delivery. Its deduplication ID is permanent.
const sentBackEventIdOf = (id: string): string => `${id}.decision.sent_back`;
/** The turns whose cards follow what he just did (his answer, his question, his ask): his level and moment never hold them. */
const FOLLOW_UP_CAUSES = new Set(["answer", MAIN_QUESTION, MAIN_ASK]);

/** How many of each owner's last turns `followUpsOf` reads: enough to find the one running when its card was asked. */
const FOLLOW_UP_TURNS = 20;

/** The cards of `pending` asked in a turn that follows what he just did (their assignment's turn running when each was asked), from each owner's last turns read in one query. */
const followUpsOf = (
  db: AgentService["db"],
  pending: readonly SubmittedRequestForOwner[],
  owners: ReadonlyMap<string, string>
): Set<string> => {
  const turns = lastTurnsOf(
    db,
    pending.flatMap((d) => owners.get(d.id) ?? []),
    FOLLOW_UP_TURNS
  );
  return new Set(
    pending.flatMap((d) => {
      const turn = turns
        .get(owners.get(d.id) ?? "")
        ?.find(
          (t) => t.started_at <= d.at && (!t.ended_at || t.ended_at >= d.at)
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
  const events = cards.all.flatMap((d) => {
    if (!sentBack.has(d.id) || d.state !== "sent_back") {
      return [];
    }
    const assignment = cards.owners.get(d.id);
    isOwned &&= assignment !== undefined;
    return assignment
      ? [
          {
            assignment,
            eventId: sentBackEventIdOf(d.id),
            payload: { id: d.id },
          },
        ]
      : [];
  });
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

/** How long a card whose gating failed waits before the next try. */
const RETRY_AFTER = 15 * MIN;

/** What every hold was last read on, by store: another reads the held cards again. */
const heldReadOn = new WeakMap<AgentService["db"], string>();
/** What his words and settings say now of every card: his instructions in force (one that ended leaves it), his level and his holds. */
const standingStampOf = (now: Date) =>
  JSON.stringify([
    readPreferences().minInterruptImpact,
    cardHoldsOf(readPreferences()),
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
  const toCome = cards.all.filter(
    // His hand edit is his own answer to its moment: its push is never the gate's.
    (d) =>
      d.state === "open" && d.handEditedAt === undefined && isPushToCome(d, now)
  );
  if (toCome.length === 0) {
    return;
  }
  const standing = standingStampOf(now);
  const due =
    heldReadOn.get(db) === standing
      ? toCome.filter((d) => deliveryOf(d, now).state === "pending")
      : toCome;
  let isEachRecorded = true;
  if (due.length > 0) {
    const followUps = followUpsOf(db, due, cards.owners);
    const moment = await ownerMomentNow(now);
    for (const d of due) {
      const isRecorded = await gateCardOrRetry(
        d,
        followUps.has(d.id),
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
  ...[d, isFollowUp, moment, now]: Parameters<typeof gateCard>
) {
  try {
    await gateCard(d, isFollowUp, moment, now);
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
 * The gate on one card `d`, from the card, his words, his level and his moment as they are now, never from what an
 * earlier look stored: a payment card whose evidence went is sent back, any other gets `gateVerdictOf`'s verdict.
 */
async function gateCard(
  d: SubmittedRequestForOwner,
  isFollowUp: boolean,
  moment: Awaited<ReturnType<typeof ownerMomentNow>>,
  now: Date
) {
  if (await didSendBackInvalidPaymentCard(d, now)) {
    return;
  }
  const instructions = requestInstructionsOf({
    draft: d.draft,
    matter: d.matter,
    project: d.project,
  });
  const preferences = readPreferences();
  const askedAt = new Date(d.at);
  const replyAt = replyAtOf(d.draft, askedAt);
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
        holds: cardHoldsOf(preferences),
        isFollowUp,
        isNotUseful:
          d.matter !== undefined &&
          readMatterById(readMergedInto()(d.matter))?.feedback === "not_useful",
        level: preferences.minInterruptImpact,
        now: clock(),
        ...(d.push === undefined ? {} : { push: d.push }),
        ...(replyAt === undefined ? {} : { replyAt }),
        ...effectsOf(instructions, askedAt),
      });
  if (isSameHold(d, v, now)) {
    return;
  }
  await recordDeliveredIfPending(d.id, v, now);
  log("agent-service.gate", {
    requestForOwner: d.id,
    rules: v.rules,
    verdict: v.verdict,
  });
}
