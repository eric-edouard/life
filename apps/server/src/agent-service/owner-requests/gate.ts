import { z } from "zod";
import { sentBackCardIdsOf } from "../../agent-service-reads/agent-reads";
import {
  lastTurnsOf,
  MAIN_ASK,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { clock, daysBefore, HOUR, iso } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MAIN_QUESTION } from "../../events/events";
import { ownerMomentNow } from "../../host/owner-requests/owner-state";
import type { StoredDraft } from "../../memory/asks/draft";
import { draftWords, shownRecipientOf } from "../../memory/asks/draft";
import { OWNER } from "../../memory/identity/read-truth";
import type { instructionsFor } from "../../memory/ledger/instructions";
import { decidingOf, effectOf } from "../../memory/ledger/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import {
  deliveryOf,
  recordDelivered,
} from "../../memory/owner-requests/owner-request-delivery";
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
import { begin, readsOf } from "../../memory/runs/run";
import { dayNow, dayStart, zoneNow } from "../../memory/time/zone-store";
import { clip } from "../../memory/units/units";
import type { AgentService } from "../store/agent-service-writes";
import { queue, saveCursor } from "../store/agent-service-writes";
import type { TickCards } from "./owner-request-asks";
import { tickCardsOf } from "./owner-request-asks";

const Level = z.enum(["low", "normal", "high"]);

type Instruction = ReturnType<typeof instructionsFor>[number];

// The gate on every agent's card (the v4 plan, verdict 1, bundle E): one model call with no tools, on the agents' own
// model, reads the card as he would see it with what he is doing now (`ownerMomentNow`) and returns five readings;
// code alone turns them into deliver, hold or send back, inside fixed limits (`gateVerdictOf`). Those limits, and a
// failed call delivering with no push, are the safety: a model can't talk a card past them, nor its failure push one.

export const GATE_PROMPT = "desk-gate.v3";
/** A call that takes longer delivers the card with no push; each call's time is on its `desk.gate` line (`ms`). */
const GATE_WITHIN_MS = 5000;
/** The longest hold, and how near its deadline a card is never held. */
const MAX_HOLD = 12 * HOUR;
const DEADLINE_MARGIN = 3 * HOUR;
/** How long a card is held for a better moment, by its urgency (high waits only under his `quiet`). */
const HOLD_FOR = { high: 3 * HOUR, low: MAX_HOLD, normal: 3 * HOUR } as const;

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
  /** When the card was asked: a hold ends 12 hours after it at most (now when left out). */
  askedAt?: number;
  /** Until when now is a bad moment for him (`ownerMomentNow`), when it is: holds a card even when the call failed. */
  badUntil?: number;
  /** The next of his `batch` moments, when one holds on it. */
  batchAt?: number;
  deadline: string;
  /** `interrupt` (pass) or `quiet` (hold) in force on it, by the one precedence (`effectOf`). */
  effect?: "interrupt" | "quiet";
  /** Life's app is open in his hand (`ownerMomentNow`'s `appOpenSince`): now is free, never "not now". */
  isAppOpen?: boolean;
  /** He marked its matter not useful (his bad mark on one of its cards). */
  isNotUseful?: boolean;
  now: Date;
  /** Null: the call failed or was late: only his instructions and a bad moment hold it, else it goes through. */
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
 * within 12 hours, or not a good moment (or not one he can act in, and Life's app not open). A failed call (no
 * readings) skips the readings' steps: only his instructions and a bad moment hold it, else it is delivered with no push
 * (never a fail-open push; his `interrupt` still pushes). A hold lasts
 * 12 hours at most (or to the batch moment), never into the 3 hours before the deadline; one that would end now delivers,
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
  const latest = Date.parse(f.deadline) - DEADLINE_MARGIN;
  const wanted = holdsWantedOf(f, r);
  if (wanted.length === 0) {
    return r
      ? { rules: ["good moment"], verdict: "deliver" }
      : { rules: ["failed: no push"], silent: true, verdict: "deliver" };
  }
  // 12 hours at most, or to his next batch moment when one holds on it.
  const cap = Math.max((f.askedAt ?? now) + MAX_HOLD, f.batchAt ?? 0);
  const until = Math.min(Math.max(...wanted.map((w) => w.at)), cap, latest);
  const rules = [...(r ? [] : ["failed"]), ...wanted.map((w) => w.rule)];
  if (until > now) {
    return { rules, until: iso(until), verdict: "hold" };
  }
  // Past its longest hold or near its deadline: delivered, with no push while a bad moment lasts (or the call failed).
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
  // His `quiet` beats the model's urgency: only a near deadline lets such a card through. A bad moment (a meeting, Focus,
  // sleep) only for a deadline before it ends (Nod's interruption rule); evidence is strong here, weak went silent above.
  if (
    r.urgency === "high" &&
    f.effect !== "quiet" &&
    (f.badUntil === undefined || Date.parse(f.deadline) < f.badUntil)
  ) {
    return { rules: ["urgent"], verdict: "deliver" };
  }
  return undefined;
}

/** The holds a card's facts ask for, each to when (none: a good moment); with no readings, only his and a bad moment's. */
function holdsWantedOf(f: GateFacts, r: GateReadings | null) {
  const now = f.now.getTime();
  return [
    ...(f.batchAt === undefined ? [] : [{ at: f.batchAt, rule: "batch" }]),
    ...(f.effect === "quiet" ? [{ at: now + MAX_HOLD, rule: "quiet" }] : []),
    ...(f.badUntil === undefined
      ? []
      : [{ at: f.badUntil, rule: "bad moment" }]),
    ...(r && f.replyAt !== undefined && f.replyAt - now <= MAX_HOLD
      ? [{ at: f.replyAt, rule: "reply time" }]
      : []),
    // A bad moment read from his signals replaces the model's own "not now", never stacks on it.
    ...(!r ||
    (r.goodMoment && r.canActNow) ||
    f.isAppOpen ||
    f.badUntil !== undefined
      ? []
      : [{ at: now + HOLD_FOR[r.urgency], rule: "not now" }]),
  ];
}

const HM = /\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/g;

/** The next of the moments a `batch` instruction names ("9:00 and 18:00") after `now`, in his zone; none named, none. */
export function nextBatchAtOf(text: string, now: Date, zone = zoneNow()) {
  const moments = [...text.matchAll(HM)].map(
    ([, h = "0", m = "0"]) => `${h.padStart(2, "0")}:${m}`
  );
  const today = dayNow(now);
  const at = [today, daysBefore(today, -1)]
    .flatMap((day) => moments.map((hm) => dayStart(day, zone, hm).getTime()))
    .filter((t) => t > now.getTime());
  return at.length > 0 ? Math.min(...at) : undefined;
}

/** What of his instructions in force on a card the gate's code enforces, by the one precedence (`decidingOf`): `interrupt` or `quiet`, and the next `batch` moment. */
export function effectsOf(
  list: readonly Instruction[],
  now: Date
): Pick<GateFacts, "batchAt" | "effect"> {
  const interrupt = effectOf(list, "interrupt", "quiet");
  // Of the batch lines the precedence leaves, the most restrained: the latest next moment.
  const batches = decidingOf(list, ["batch"]).flatMap(
    (b) => nextBatchAtOf(b.text, now) ?? []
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

/** A card as the gate reads it: what his phone shows of it. */
export interface RequestGateResult {
  ask?: string;
  context: string;
  deadline: string;
  draft?: { text?: string; to: string };
  id: string;
  options: { id: string; label: string }[];
  question: string;
  recommended?: string;
  title: string;
}

/** The five readings of `card` now, with what he is doing (`state`), or null when the call failed or took over 5 seconds. */
export async function readGate(
  card: RequestGateResult,
  instructions: readonly Instruction[],
  waiting: number,
  state: string
): Promise<GateReadings | null> {
  let step: Awaited<ReturnType<typeof begin>> | undefined;
  try {
    step = await begin("desk-gate", "instant", { decision: card.id });
    const run = step;
    const input = {
      card: {
        ask: card.ask,
        context: card.context.slice(0, 1200),
        deadline: card.deadline,
        draft: card.draft,
        options: card.options.map((o) => o.label),
        question: card.question,
        recommended: card.options.find((o) => o.id === card.recommended)?.label,
        title: card.title,
      },
      instructions: instructions.map((i) => ({
        effect: i.effect ?? null,
        text: i.text,
      })),
      now: clock().toISOString(),
      state,
      waiting,
    };
    const reply = await Promise.race([
      run.ask({
        dir: run.dir,
        input,
        prompt: GATE_PROMPT,
        reads: readsOf([{ source: "memory", unit: card.id }]),
      }),
      Bun.sleep(GATE_WITHIN_MS).then(() => {
        throw new Error("the gate took over 5 seconds");
      }),
    ]);
    step.end({ ok: 1 });
    return GateReadings.parse(reply);
  } catch (e) {
    log("run.error", { ...errorOf(e), card: card.id, step: "desk.gate" });
    // Its run is closed too (a late call still logs its own `model.run` line when it ends).
    step?.end({ ok: 0 });
    return null;
  }
}

/** The event a card sent back wakes its agent with: the card's id only; the agent reads the gate's note at its agent tool server. */
export const SENT_BACK = "decision.sent_back";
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

/** Key matching a prior `sent_back` card on the same subject and assignment (preserving `undefined` subjects and null assignments). */
const sentBackKeyOf = (
  subject: string | undefined,
  assignment: string | null
) => JSON.stringify([subject ?? null, subject === undefined, assignment]);

/** The card as his phone shows it. */
const gateCardOf = (d: SubmittedRequestForOwner): RequestGateResult => ({
  ask: d.ask,
  context: d.context,
  deadline: d.deadline,
  ...(d.draft
    ? {
        draft: {
          text: draftWords(d.draft).join("\n"),
          to: shownRecipientOf(d.draft),
        },
      }
    : {}),
  id: d.id,
  options: d.options,
  question: d.question,
  recommended: d.recommended,
  title: d.title,
});

/** How far the gate queued sent-back cards: the card index's position (`decision_lines` seq) and its epoch. */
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
      ? [{ assignment, eventId: `${d.id}.${SENT_BACK}`, payload: { id: d.id } }]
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
    ...unsettled.map((o) =>
      sentBackKeyOf(o.subject, cards.owners.get(o.id) ?? null)
    ),
    ...heard.flatMap((r) => {
      const o = read.get(r.id);
      return o && deliveryOf(o, now).state === "sent_back"
        ? [sentBackKeyOf(o.subject, r.assignment)]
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
  const waiting = all.filter(
    (d) => d.state === "open" && deliveryOf(d, now).state === "delivered"
  ).length;
  const sentBackKeys = sentBackKeysOf(agentService.db, cards, pending, now);
  const followUps = followUpsOf(agentService.db, pending, owners);
  const moment = await ownerMomentNow(now);
  // ponytail: one call per pending card at once; a burst of hundreds would want a pool.
  await Promise.all(
    pending.map((d) =>
      gateCard(
        d,
        owners.get(d.id) ?? null,
        followUps.has(d.id),
        sentBackKeys,
        waiting,
        moment,
        now
      ).catch((error: unknown) => {
        // One card that fails never holds the others, nor itself: it goes through, with no push.
        log("desk.gate", { ...errorOf(error), decision: d.id, ok: false });
        recordDelivered(d.id, {
          rules: ["gate failed"],
          silent: true,
          verdict: "deliver",
        });
      })
    )
  );
}

/**
 * A hold that ended, read again: code only, on the readings it had (`deliveryOf`), never a second call; their moment
 * readings were of the moment it was held in, so only `ownerMomentNow` says now. None stored (a failed call): none.
 */
function momentReadAgainOf(stored: unknown): GateReadings | null {
  const r = GateReadings.safeParse(stored).data;
  return r ? { ...r, canActNow: true, goodMoment: true } : null;
}

/** The gate on one pending card `d`: its verdict, one `delivered` line, and a send-back's wake. */
async function gateCard(
  d: SubmittedRequestForOwner,
  assignment: string | null,
  isFollowUp: boolean,
  sentBackKeys: ReadonlySet<string>,
  waiting: number,
  moment: Awaited<ReturnType<typeof ownerMomentNow>>,
  now: Date
) {
  if (isFollowUp) {
    recordDelivered(d.id, { rules: ["follow-up"], verdict: "deliver" });
    return;
  }
  const instructions = requestInstructionsOf({
    draft: d.draft,
    matter: d.matter,
    project: d.project,
  });
  // A hold that ended is checked against the moment now only: its own rule (a batch moment, a reply hour, his `quiet`)
  // would hold it again for good.
  const isReadAgain = d.delivered?.verdict === "hold";
  const asked = performance.now();
  const readings = isReadAgain
    ? momentReadAgainOf(d.delivered?.readings)
    : await readGate(gateCardOf(d), instructions, waiting, moment.line);
  const ms = isReadAgain ? undefined : Math.round(performance.now() - asked);
  const wasSentBack = sentBackKeys.has(sentBackKeyOf(d.subject, assignment));
  const replyAt = isReadAgain ? undefined : replyAtOf(d.draft, now);
  const v = gateVerdictOf({
    ...(moment.badUntil === undefined ? {} : { badUntil: moment.badUntil }),
    askedAt: Date.parse(d.at),
    deadline: d.deadline,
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
  recordDelivered(
    d.id,
    { ...line, ...(readings ? { readings } : {}), verdict: v.verdict },
    clock()
  );
  log("desk.gate", {
    decision: d.id,
    ...(ms === undefined ? {} : { ms }),
    rules: v.rules,
    verdict: v.verdict,
  });
}
