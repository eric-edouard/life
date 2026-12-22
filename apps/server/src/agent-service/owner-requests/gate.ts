import { z } from "zod";

import { sentBackCardIdsOf } from "../../agent-service-reads/agent-reads";
import {
  MAIN_ASK,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { lastTurnsOf } from "../../agent-service-reads/agent-service-turn-reads";
import { clock, daysBefore, HOUR, iso } from "../../core/clock";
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
import { decidingOf, effectOf } from "../../memory/matters/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { recordDeliveredIfPending } from "../../memory/needs-owner/checked-background-writes";
import { nextTimeOfDayAt } from "../../memory/owner-requests/later-time";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import { requestInstructionsOf } from "../../memory/owner-requests/owner-request-problems";
import { readSubmittedRequestEventsSinceSeq } from "../../memory/owner-requests/owner-request-store";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { DELIVERED_NOTE_MAX } from "../../memory/owner-requests/submitted-request-events";
import { CARD_FOLD } from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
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

const Level = z.enum(["low", "normal", "high"]);

type Instruction = ReturnType<typeof instructionsFor>[number];

// Deterministic delivery gate on every agent's card (retiring the routine second-model `agent-service-gate` judge):
// applies payment-evidence validation, his instructions (`interrupt`, `quiet`, `batch`), his current moment
// (`ownerMomentNow`), his reply hour, and the asker's `push` on the card (else a deadline within his longest hold).
// A card with no push asked, or on a sensitive subject, is delivered with no push (never a fail-open push).

/** His hold preferences (`cardMaxHoldHours`, `cardDeadlineMarginHours`, `notNowHoldHours`), in ms. */
interface CardHolds {
  deadlineMargin: number;
  maxHold: number;
  notNow: number;
}
/** `preferences` as the gate takes them. Pure. */
export const cardHoldsOf = (
  p: Pick<
    Required<Preferences>,
    "cardDeadlineMarginHours" | "cardMaxHoldHours" | "notNowHoldHours"
  >
): CardHolds => ({
  deadlineMargin: p.cardDeadlineMarginHours * HOUR,
  maxHold: p.cardMaxHoldHours * HOUR,
  notNow: p.notNowHoldHours * HOUR,
});
const DEFAULT_HOLDS = cardHoldsOf(PREFERENCE_DEFAULTS);

export const GateReadings = z.object({
  canActNow: z.boolean(),
  /** `strong`: the card shows what it rests on; `weak`: a guess. Delivery needs `strong` (Nod's evidence rule). */
  evidence: z.enum(["strong", "weak"]),
  goodMoment: z.boolean(),
  importance: Level,
  /** To the agent; a longer note is clipped to what its `delivered` line keeps, an empty one is none: never a reason to lose the readings. */
  sendBack: z
    .string()
    .nullable()
    .default(null)
    .transform((note) =>
      note?.trim() ? clip(note, DELIVERED_NOTE_MAX) : null
    ),
  sensitive: z.boolean().default(false),
  urgency: Level,
});
export type GateReadings = z.infer<typeof GateReadings>;

/** What code decides; `rules` are the limits and effects that decided it, kept as a record only. */
export type GateVerdict = { rules: string[] } & (
  | { silent?: true; verdict: "deliver" }
  | { until: string; verdict: "hold" }
  | { note: string; verdict: "send_back" }
);

/** What the verdict rests on beside the readings: the card's deadline and his instructions' effects on it. */
export interface GateFacts {
  /** When the card was asked: a hold ends `holds.maxHold` after it at most (now when left out). */
  askedAt?: number;
  /** Until when now is a bad moment for him (`ownerMomentNow`), when it is: holds a card even when the call failed. */
  badUntil?: number;
  /** The next of his `batch` moments, when one holds on it. */
  batchAt?: number;
  deadline: string;
  /** `interrupt` (pass) or `quiet` (hold) in force on it, by the one precedence (`effectOf`). */
  effect?: "interrupt" | "quiet";
  /** His hold preferences (`cardHoldsOf`); his defaults when left out. */
  holds?: CardHolds;
  /** Life's app is open in his hand (`ownerMomentNow`'s `appOpenSince`): now is free, never "not now". */
  isAppOpen?: boolean;
  /** He marked its matter not useful (his bad mark on one of its cards). */
  isNotUseful?: boolean;
  now: Date;
  /** Null: no push asked (`readingsOf`): only his instructions and a bad moment hold it, else it goes through with no push. */
  readings: GateReadings | null;
  /** A draft's: the next of his usual reply hours in its chat (`replyAtOf`), when he answers it in batches. */
  replyAt?: number;
  /** A card of the same work was already sent back once: never again. */
  wasSentBack: boolean;
}

const WEAK_NOTE =
  "Say what this rests on (who said it, where, when) so he can tell it is true, or don't ask.";

/**
 * Deliver, hold or send back, the one rule (pure). A send-back (asked for, a sensitive subject, or weak evidence) only
 * once per piece of work; after it a sensitive card is delivered with no push. His `interrupt` delivers. A weakly
 * supported card, one of low importance, or one on a matter he marked not useful, is delivered with no push; a high urgency delivers unless he said `quiet`.
 * Then the holds: his `quiet`, a `batch` moment ahead, a bad moment (`badUntil`), his usual reply hour in a draft's chat
 * within his longest hold, or not a good moment (or not one he can act in, and Life's app not open). No push asked (no
 * readings) skips the readings' steps: only his instructions and a bad moment hold it, else it is delivered with no push
 * (his `interrupt` still pushes). A hold lasts
 * his longest hold at most (or to the batch moment), never into his margin before the deadline (`holds`, his preferences:
 * 12 and 3 hours by default); one that would end now delivers,
 * with no push while a bad moment lasts.
 */
export function gateVerdictOf(f: GateFacts): GateVerdict {
  const r = f.readings;
  const early = r
    ? readingsVerdictOf(r, f)
    : f.effect === "interrupt" && {
        rules: ["interrupt"],
        verdict: "deliver" as const,
      };
  if (early) {
    return early;
  }
  const now = f.now.getTime();
  const holds = f.holds ?? DEFAULT_HOLDS;
  const latest = Date.parse(f.deadline) - holds.deadlineMargin;
  const wanted = holdsWantedOf(f, r);
  if (wanted.length === 0) {
    return r
      ? { rules: ["good moment"], verdict: "deliver" }
      : { rules: ["no push asked"], silent: true, verdict: "deliver" };
  }
  // His longest hold at most, or to his next batch moment when one holds on it.
  const cap = Math.max((f.askedAt ?? now) + holds.maxHold, f.batchAt ?? 0);
  const until = Math.min(Math.max(...wanted.map((w) => w.at)), cap, latest);
  const rules = [...(r ? [] : ["no push asked"]), ...wanted.map((w) => w.rule)];
  if (until > now) {
    return { rules, until: iso(until), verdict: "hold" };
  }
  // Past its longest hold or near its deadline: delivered, with no push while a bad moment lasts (or none was asked).
  const isBad = wanted.some((w) => w.rule === "bad moment");
  return {
    rules: [...rules, until === latest ? "deadline near" : "longest hold"],
    verdict: "deliver",
    ...(r && !isBad ? {} : { silent: true as const }),
  };
}

/** What decides before any hold: a send-back once, his `interrupt`, a silent delivery, an urgent one; none, the holds decide. */
function readingsVerdictOf(
  r: GateReadings,
  f: GateFacts
): GateVerdict | undefined {
  const note =
    r.sendBack ??
    (r.sensitive
      ? "This touches a subject he asked never to be brought up: leave it out, or don't ask."
      : null) ??
    (r.evidence === "weak" ? WEAK_NOTE : null);
  if (note && !f.wasSentBack) {
    return { note, rules: ["sent back once"], verdict: "send_back" };
  }
  if (r.sensitive) {
    return { rules: ["sensitive: no push"], silent: true, verdict: "deliver" };
  }
  if (f.effect === "interrupt") {
    return { rules: ["interrupt"], verdict: "deliver" };
  }
  const silent = [
    ...(r.evidence === "weak" ? ["weak evidence: no push"] : []),
    ...(r.importance === "low" ? ["low importance: no push"] : []),
    ...(f.isNotUseful ? ["not useful: no push"] : []),
  ];
  if (silent.length > 0) {
    return { rules: silent, silent: true, verdict: "deliver" };
  }
  // His `quiet` beats the asker's urgency: only a near deadline lets such a card through. A bad moment (a meeting, Focus,
  // a call) or his next `batch` moment only for a deadline before it (Nod's interruption rule).
  const deadline = Date.parse(f.deadline);
  if (
    r.urgency === "high" &&
    f.effect !== "quiet" &&
    [f.badUntil, f.batchAt].every((t) => t === undefined || deadline < t)
  ) {
    return { rules: ["urgent"], verdict: "deliver" };
  }
  return undefined;
}

/** The holds a card's facts ask for, each to when (none: a good moment); with no readings, only his and a bad moment's. */
function holdsWantedOf(f: GateFacts, r: GateReadings | null) {
  const now = f.now.getTime();
  const { maxHold, notNow } = f.holds ?? DEFAULT_HOLDS;
  // Low urgency waits his longest hold; the rest his "not now" (high only under his `quiet`).
  const holdFor = { high: notNow, low: maxHold, normal: notNow } as const;
  return [
    ...(f.batchAt === undefined ? [] : [{ at: f.batchAt, rule: "batch" }]),
    ...(f.effect === "quiet" ? [{ at: now + maxHold, rule: "quiet" }] : []),
    ...(f.badUntil === undefined
      ? []
      : [{ at: f.badUntil, rule: "bad moment" }]),
    ...(r && f.replyAt !== undefined && f.replyAt - now <= maxHold
      ? [{ at: f.replyAt, rule: "reply time" }]
      : []),
    // A bad moment read from his signals replaces the model's own "not now", never stacks on it.
    ...(!r ||
    (r.goodMoment && r.canActNow) ||
    f.isAppOpen ||
    f.badUntil !== undefined
      ? []
      : [{ at: now + holdFor[r.urgency], rule: "not now" }]),
  ];
}

/** What of his instructions in force on a card the gate's code enforces, by the one precedence (`decidingOf`): `interrupt` or `quiet`, and the next `batch` moment. */
export function effectsOf(
  list: readonly Instruction[],
  now: Date
): Pick<GateFacts, "batchAt" | "effect"> {
  const interrupt = effectOf(list, "interrupt", "quiet");
  // Of the batch lines the precedence leaves, the most restrained: the latest next moment.
  const batches = decidingOf(list, ["batch"]).flatMap(
    (b) => nextTimeOfDayAt(b.effect?.times ?? [], now) ?? []
  );
  return {
    batchAt: batches.length > 0 ? Math.max(...batches) : undefined,
    ...(interrupt === undefined
      ? {}
      : { effect: interrupt ? "interrupt" : "quiet" }),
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
/** The turns whose cards follow what he just did (his answer, his question, his ask): never gated. */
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

/** One agent can handle many unrelated, subjectless chats. */
export const sentBackKeyOf = (
  { subject }: Pick<SubmittedRequestForOwner, "subject">,
  assignment: string | null
): string => JSON.stringify(["subject", subject, assignment]);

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

/** The keys (`sentBackKeyOf`) of the cards sent back that `pending`'s owners asked: the unsettled ones and those their queues heard. */
const sentBackKeysOf = (
  db: AgentService["db"],
  cards: TickCards,
  pending: readonly SubmittedRequestForOwner[],
  now: Date
): Set<string> => {
  const unsettled = cards.all.filter(
    (o) => deliveryOf(o, now).state === "sent_back"
  );
  const unsettledIds = new Set(unsettled.map((o) => o.id));
  const heard = sentBackCardIdsOf(
    db,
    pending.flatMap((d) => cards.owners.get(d.id) ?? []),
    SENT_BACK
  ).filter((r) => !unsettledIds.has(r.id));
  const read = new Map(
    readSubmittedRequestsByIds(
      heard.map((r) => r.id),
      now
    ).map((d) => [d.id, d] as const)
  );
  return new Set([
    ...unsettled.map((o) => sentBackKeyOf(o, cards.owners.get(o.id) ?? null)),
    ...heard.flatMap((r) => {
      const o = read.get(r.id);
      return o && deliveryOf(o, now).state === "sent_back"
        ? [sentBackKeyOf(o, r.assignment)]
        : [];
    }),
  ]);
};

/**
 * The gate's step of the agent service's tick: queues any newly sent-back card into its agent's queue (`SENT_BACK`, facts only),
 * then gives each agent's card not gated yet (`deliveryOf` pending) its verdict, one `delivered` line
 * (`recordDelivered`); a follow-up to what he just did is delivered unread. A hold ends by itself at its time
 * (`deliveryOf`). Every pending card at once, each call within 5 seconds, his moment read once: a burst is gated in
 * one tick, never let through by `PENDING_FOR`. The cards are the tick's (`tickCardsOf`), never the whole fold.
 */
export async function checkPendingOwnerRequests(
  agentService: AgentService,
  now = clock()
) {
  const cards = tickCardsOf(agentService.db, now);
  queueSentBacks(agentService, cards);
  const { all, owners } = cards;
  const pending = all.filter(
    (d) => d.state === "open" && deliveryOf(d, now).state === "pending"
  );
  if (pending.length === 0) {
    return;
  }
  const sentBackKeys = sentBackKeysOf(agentService.db, cards, pending, now);
  const followUps = followUpsOf(agentService.db, pending, owners);
  const moment = await ownerMomentNow(now);
  for (const d of pending) {
    try {
      await gateCard(
        d,
        owners.get(d.id) ?? null,
        followUps.has(d.id),
        sentBackKeys,
        moment,
        now
      );
    } catch (error: unknown) {
      // One card that fails never holds the others, nor itself: it goes through, with no push.
      log("agent-service.gate", {
        ...errorOf(error),
        ok: false,
        requestForOwner: d.id,
      });
      await recordDeliveredIfPending(
        d.id,
        { rules: ["gate failed"], silent: true, verdict: "deliver" },
        now
      ).catch((e: unknown) =>
        log("agent-service.gate", {
          ...errorOf(e),
          ok: false,
          requestForOwner: d.id,
        })
      );
    }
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

/** What the asker's `push` reads as: `none` is low importance (delivered with no push), `now` urgent. */
const PUSH_READINGS = {
  good_moment: { importance: "normal", urgency: "normal" },
  none: { importance: "low", urgency: "normal" },
  now: { importance: "high", urgency: "high" },
} as const;

/**
 * A card's readings: those stored at its hold, read against the moment now; else its `push`'s; none on a sensitive
 * subject or with no push.
 */
const readingsOf = (
  storedReadings: GateReadings | undefined,
  moment: Awaited<ReturnType<typeof ownerMomentNow>>,
  push: SubmittedRequestForOwner["push"],
  isSensitive: boolean
): GateReadings | null => {
  if (storedReadings) {
    return {
      ...storedReadings,
      canActNow: storedReadings.canActNow || moment.badUntil === undefined,
      goodMoment: moment.badUntil === undefined,
      sensitive: storedReadings.sensitive || isSensitive,
    };
  }
  if (push === undefined || isSensitive) {
    return null;
  }
  return {
    canActNow: true,
    evidence: "strong",
    goodMoment: moment.badUntil === undefined,
    sendBack: null,
    sensitive: false,
    ...PUSH_READINGS[push],
  };
};

/**
 * Deterministic gate on one pending card `d` (no routine second-model judge): validates payment evidence, delivers
 * follow-ups directly, applies instructions (`interrupt`, `quiet`, `batch`), bad moment, and reply-hour holds, and
 * delivers with no push when no push was asked or the subject is sensitive.
 */
async function gateCard(
  d: SubmittedRequestForOwner,
  assignment: string | null,
  isFollowUp: boolean,
  sentBackKeys: ReadonlySet<string>,
  moment: Awaited<ReturnType<typeof ownerMomentNow>>,
  now: Date
) {
  if (await didSendBackInvalidPaymentCard(d, now)) {
    return;
  }
  if (isFollowUp) {
    await recordDeliveredIfPending(
      d.id,
      { rules: ["follow-up"], verdict: "deliver" },
      now
    );
    return;
  }
  const instructions = requestInstructionsOf({
    draft: d.draft,
    matter: d.matter,
    project: d.project,
  });
  const isReadAgain = d.delivered?.verdict === "hold";
  const isSensitive = instructions.some((i) => i.effect.kind === "sensitive");
  const holds = cardHoldsOf(readPreferences());
  const isDueSoon = Date.parse(d.deadline) - now.getTime() <= holds.maxHold;
  const readings = readingsOf(
    GateReadings.safeParse(d.delivered?.readings).data,
    moment,
    // None asked: a card due within his longest hold pushes now.
    d.push ?? (isDueSoon ? "now" : undefined),
    isSensitive
  );
  const wasSentBack = sentBackKeys.has(sentBackKeyOf(d, assignment));
  const replyAt = isReadAgain ? undefined : replyAtOf(d.draft, now);
  const v = gateVerdictOf({
    ...(moment.badUntil === undefined ? {} : { badUntil: moment.badUntil }),
    askedAt: Date.parse(d.at),
    deadline: d.deadline,
    holds,
    isAppOpen: moment.appOpenSince !== undefined,
    isNotUseful:
      d.matter !== undefined &&
      readMatterById(readMergedInto()(d.matter))?.feedback === "not_useful",
    now: clock(),
    ...(replyAt === undefined ? {} : { replyAt }),
    readings,
    wasSentBack,
    ...(isReadAgain ? {} : effectsOf(instructions, now)),
  });
  const { verdict: _, ...line } = v;
  await recordDeliveredIfPending(
    d.id,
    { ...line, ...(readings ? { readings } : {}), verdict: v.verdict },
    now
  );
  log("agent-service.gate", {
    requestForOwner: d.id,
    rules: v.rules,
    verdict: v.verdict,
  });
}
