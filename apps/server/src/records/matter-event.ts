import { z } from "zod";

import { digest } from "../core/digest";
import type { SourceName } from "../core/source-name";
import { MatterId } from "../wire/matter-id";
import { isoDate, isoDateTime, PersonRef, slug } from "./fields";
import { GoalText, NextStep } from "./matter";
import {
  EventFilter,
  WaitSchedule,
  WaitScheduleZone,
} from "./registered-agent";

// A matter as its events (docs/SCHEMA.md, `matter-log.jsonl`; #2443): one narrow, append-only line per change, folded
// into `MatterNow` (`projectMatterEvents`, `memory/matters/matter-events.ts`).

const text = (max: number) => z.string().trim().min(1).max(max);

/** A card's link prefix (`life:<ref>`). */
export const LIFE_LINK = /^life:/;

export const MatterImpact = z.enum(["low", "medium", "high"]);
export type MatterImpact = z.infer<typeof MatterImpact>;
export const MatterEvidence = z.enum(["strong", "uncertain"]);
export type MatterEvidence = z.infer<typeof MatterEvidence>;

export const MatterDelivery = z.enum(["private", "offer"]);
export type MatterDelivery = z.infer<typeof MatterDelivery>;
export const MaterialChange = z.enum([
  "none",
  "deadline_advanced",
  "condition_changed",
  "new_option",
]);
export type MaterialChange = z.infer<typeof MaterialChange>;

/**
 * Why Life follows a matter (glossary "followed for"): his standing instruction, or one of the four a miss
 * costs him (`money`, `legal`, `health`, `promise`), which win over the others; `none`, judged and only optional.
 */
export const MatterFollowedFor = z.enum([
  "instruction",
  "money",
  "legal",
  "health",
  "promise",
  "none",
]);
export type MatterFollowedFor = z.infer<typeof MatterFollowedFor>;

export const MatterFeedback = z.enum(["useful", "not_useful"]);
export type MatterFeedback = z.infer<typeof MatterFeedback>;
export const MatterStepKind = z.enum([
  "to_do",
  "promise",
  "waiting_on_someone",
  "todo_item",
  "episode",
  "news",
]);
export type MatterStepKind = z.infer<typeof MatterStepKind>;

/** Deterministic `matter_<12 hex>` id of a new matter: its primary source and `matterKey` (Nod's identity). */
export const matterIdOf = (matterKey: string, primary: string) =>
  `matter_${digest("sha256", `${primary}\0${matterKey.trim().toLowerCase()}`, 12)}`;

/** Who wrote an event: his word, a model's reading, or code (a narrow watch match, a ticked item, his send). */
export const MatterEventBy = z.enum(["owner", "model", "code"]);
export type MatterEventBy = z.infer<typeof MatterEventBy>;
/** Where a matter stands: `closing` is an indirect clue surfaced to him, never a close. */
export const MatterLifecycle = z.enum(["open", "closing", "closed"]);
export type MatterLifecycle = z.infer<typeof MatterLifecycle>;
/** Owner action applied to a matter. */
export const MatterControl = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("handled") }).strict(),
  z
    .object({
      /** What closed it when not his tap: his standing rule's id (`ins_…`), kept as its `closingRefs`. */
      by: z.string().min(1).optional(),
      kind: z.literal("dismiss"),
    })
    .strict(),
  z.object({ kind: z.literal("snooze"), until: isoDateTime }).strict(),
  z.object({ kind: z.literal("defer") }).strict(),
  /** His mark on whether it was worth his attention, or null to take it back: what the observer and the gate read. */
  z
    .object({
      feedback: MatterFeedback.nullable(),
      kind: z.literal("feedback"),
    })
    .strict(),
  /** He holds it (`control: "owner"` + `heldSince`): his "I'm handling it", or his own send. */
  z.object({ kind: z.literal("take") }).strict(),
  /** He gives it back to Life: the only way control returns. */
  z.object({ kind: z.literal("hand_back") }).strict(),
  /** His Reopen of a closed matter: whatever closed it (`closingRefs`) never closes it again. */
  z.object({ kind: z.literal("reopen") }).strict(),
]);
export type MatterControl = z.infer<typeof MatterControl>;

/** Who moves it next: Life, or he holds it (his take, his send) until his hand-back. */
export const MatterControlAxis = z.enum(["life", "owner"]);
export type MatterControlAxis = z.infer<typeof MatterControlAxis>;

/** How it or a step ended: reached, or no longer needed. */
export const MatterEnding = z.enum(["done", "dropped"]);
export type MatterEnding = z.infer<typeof MatterEnding>;

/** What proved a close: the closing event's `by` (code's ending match, a model on a person's own raw line, his word). */
export type MatterClosureProof = MatterEventBy;

/** Why a matter exists: his ask (words kept separately from the goal), an agent on his words, or an obligation inferred from raw evidence. */
export const MatterOrigin = z.enum(["ask", "agent", "inferred"]);

/**
 * A record cited with its instant: a message, a voice turn, a payment, a to-do key; on a step or a reading, also Life's
 * (an observation, an episode). With its channel, someone's own words from it (`quote`, verified when written) and,
 * for a message, its sender (`by`).
 */
export const RawRef = z
  .object({
    at: isoDateTime,
    /** A message's sender (`messageSenderOf`: his ref, else `unknown:<sender>`), read from it when written, never a model's. */
    by: text(400).optional(),
    channel: text(120).optional(),
    quote: text(300).optional(),
    ref: text(400).transform((r) => r.replace(LIFE_LINK, "")),
  })
  .strict();
export type RawRef = z.infer<typeof RawRef>;

const refs = z.array(RawRef).max(6).default([]);

/** A 16-hex digest: the rules a reading was made under (`policyHash`), the source versions shown (`versions`). */
const digest16 = z.string().regex(/^[0-9a-f]{16}$/);

/**
 * How Life reads a matter beside its goal (#2443, E2b-1): its name, how strong its evidence is, how much it matters,
 * whether it may be offered, its deadline; since E2b-2 also its key (with its primary, its identity), what changed
 * since the reading before (`materialChange`), the rules it was read under (`policyHash`) and its next look. On its opening and on
 * each `revised`; absent on lines before them.
 */
const READING = {
  /** Model-chosen return time for when Life should ask again on this matter (strictly before any future deadline). */
  askAgainAt: isoDateTime.nullable().optional(),
  /** The matter's durable working Markdown document (replaces assignment notebooks and nightly matter situations). */
  body: z.string().trim().min(1).max(20_000).optional(),
  deadline: isoDateTime.nullable().optional(),
  delivery: MatterDelivery.optional(),
  evidence: MatterEvidence.optional(),
  followedFor: MatterFollowedFor.optional(),
  impact: MatterImpact.optional(),
  /** When the night's sweep last looked at it: what keeps a passed `until` from coming due again each night. */
  lookedAt: isoDateTime.optional(),
  materialChange: MaterialChange.optional(),
  matterKey: text(200).optional(),
  /** When the night's sweep next looks at it, privately (`dueAtOf`): its recheck, never a reason to tell him. */
  nextLook: isoDateTime.nullable().optional(),
  policyHash: digest16.optional(),
  title: text(160).optional(),
};

/**
 * Whether a match of `f` is the ending itself: a payment's amount within bounds, or a person's or chat's message whose
 * text matches the ending's words (`text_matches`). A sender alone (any reply of theirs) only wakes a reread.
 */
const isEndingFilter = (f: EventFilter) =>
  f.meaning === undefined &&
  ((Boolean(f.channels?.includes("payments")) &&
    Boolean(f.quantity) &&
    f.above !== undefined &&
    f.below !== undefined) ||
    (((f.person !== undefined && f.person !== "") ||
      (f.chat !== undefined && f.chat !== "")) &&
      isEndingText(f.text_matches)));

/** Whether `pattern` names ending words: not blank, and not matching any text (a pattern that matches "" does). */
function isEndingText(pattern: string | undefined) {
  if (pattern === undefined || pattern.trim() === "") {
    return false;
  }
  try {
    return !new RegExp(pattern, "i").test("");
  } catch {
    return false;
  }
}

/** An event's id: minted by code (`newId("mev")`). */
export const MatterEventId = z.string().regex(/^mev_[0-9a-f]{12}$/);

const MAX_WATCH_TRIGGERS = 20;

/**
 * A matter or step's complete wait (docs/glossary.md, "matter watch"): expected fact, triggers (up to 20), portable
 * evidence cursor (`afterRef` / `effectiveAt`), optional `until` + `fallbackReason`, standing/inferred origin,
 * optional `stepId`, and narrow `ends` code-close flag.
 */
export const MatterWatch = z
  .object({
    afterRef: z.string().min(1).max(400).optional(),
    effectiveAt: isoDateTime.optional(),
    ends: z.boolean().default(false),
    expects: text(200),
    fallbackReason: text(200).optional(),
    firedUntil: isoDateTime.optional(),
    origin: z.enum(["standing", "inferred"]).optional(),
    schedule: WaitSchedule.optional(),
    scheduleZone: WaitScheduleZone.optional(),
    standingTriggers: z.array(EventFilter).max(MAX_WATCH_TRIGGERS).optional(),
    stepId: MatterEventId.optional(),
    triggers: z.array(EventFilter).max(MAX_WATCH_TRIGGERS).default([]),
    until: isoDateTime.optional(),
    who: text(120).optional(),
  })
  .strict()
  .refine(
    (w) => w.triggers.length > 0 || w.until !== undefined,
    "a matter's watch needs at least one trigger or an `until` fallback"
  )
  .refine(
    (w) =>
      !w.ends || (w.triggers.length > 0 && w.triggers.every(isEndingFilter)),
    "`ends: true` needs each trigger to be a payment's amount with `above` and `below`, or a person's or chat's `text_matches`"
  );
export type MatterWatch = z.infer<typeof MatterWatch>;

const head = {
  at: isoDateTime,
  by: MatterEventBy,
  id: MatterEventId,
  matterId: MatterId,
  /** Optional idempotency key: retrying the same operation on a matter is a safe no-op once accepted. */
  opId: text(160).optional(),
  /** His words, verbatim, when `by` is `owner` and he spoke them. */
  said: text(2000).optional(),
};

const MatterEventKinds = z.discriminatedUnion("kind", [
  z
    .object({
      ...head,
      goal: GoalText,
      kind: z.literal("opened"),
      origin: MatterOrigin,
      people: z.array(PersonRef).default([]),
      primary: RawRef,
      projects: z.array(slug).default([]),
      ...READING,
    })
    .strict(),
  z
    .object({
      ...head,
      /** Model-chosen return time for when Life should ask again on this step (strictly before any future deadline). */
      askAgainAt: isoDateTime.optional(),
      due: isoDate.optional(),
      kind: z.literal("step"),
      owes: z.enum(["owner", "life"]),
      refs,
      /** What it is (a to-do, a promise, a to-do item…); absent on lines before E2b-1, read as a to-do. */
      stepKind: MatterStepKind.optional(),
      text: text(200),
    })
    .strict(),
  // Life's newer reading of the matter (`READING`, including its working Markdown `body`, areas, next step and open
  // premises) and the records it rests on (`refs`, its sources): each field given replaces the one before.
  z
    .object({
      ...head,
      areas: z.array(slug).optional(),
      /** The ending, when what happened changed it; absent on lines before 23 Dec 2026, which kept their opening's. */
      goal: GoalText.optional(),
      kind: z.literal("revised"),
      nextStep: NextStep.optional(),
      refs: z.array(RawRef).max(6).default([]),
      unknowns: z.array(text(500)).max(8).optional(),
      ...READING,
    })
    .strict(),
  // Independent owner correction/note on the matter: survives prose rewrites and prose deletion suppression.
  z
    .object({
      ...head,
      by: z.literal("owner"),
      kind: z.literal("owner_note"),
      replaces: MatterEventId.optional(),
      text: text(2000),
    })
    .strict(),
  z
    .object({
      ...head,
      ending: MatterEnding,
      kind: z.literal("step_ended"),
      refs,
      step: MatterEventId,
    })
    .strict(),
  // His Undo of his own step ending: the step owed again.
  z
    .object({
      ...head,
      kind: z.literal("step_reopened"),
      step: MatterEventId,
      undoes: MatterEventId.optional(),
    })
    .strict(),
  // `null`: clears the named wait (`waitId`, defaulting to `"default"`), leaving any other independent waits active.
  z
    .object({
      ...head,
      kind: z.literal("watch"),
      waitId: text(120).optional(),
      watch: MatterWatch.nullable(),
    })
    .strict(),
  z
    .object({
      ...head,
      ask: z.literal(true).optional(),
      kind: z.literal("closing"),
      nextLook: isoDateTime.nullable().optional(),
      refs,
    })
    .strict(),
  z
    .object({
      ...head,
      ending: MatterEnding,
      kind: z.literal("closed"),
      refs,
      /** Why code closed it, when its proof alone doesn't say: `junked` (mail moved to junk/trash) or `quiet` (7d silent step-less matter). */
      why: z.enum(["junked", "quiet"]).optional(),
    })
    .strict(),
  z
    .object({
      ...head,
      kind: z.literal("reopened"),
      refs,
      undoes: MatterEventId.optional(),
    })
    .strict(),
  z
    .object({
      ...head,
      action: z.enum([
        "take",
        "hand_back",
        "snooze",
        "defer",
        "dismissed",
        "reject_close",
        "feedback",
      ]),
      /** His mark on whether it was worth his time (`feedback` control; null takes it back). */
      feedback: MatterFeedback.nullable().optional(),
      kind: z.literal("control"),
      /** Closing refs rejected for good on `reject_close` (not `refs`: these are string ids, not `RawRef`s). */
      rejectedRefs: z
        .array(z.string().min(1).max(400))
        .min(1)
        .max(50)
        .optional(),
      until: isoDateTime.optional(),
    })
    .strict()
    .refine(
      (c) => (c.action === "snooze") === (c.until !== undefined),
      "`until` comes with a snooze, and only a snooze"
    )
    .refine(
      (c) => (c.action === "reject_close") === (c.rejectedRefs !== undefined),
      "`rejectedRefs` comes with a reject_close, and only a reject_close"
    )
    .refine(
      (c) => (c.action === "feedback") === (c.feedback !== undefined),
      "`feedback` comes with a feedback control, and only a feedback control"
    ),
  z
    .object({ ...head, into: MatterId, kind: z.literal("merged_into") })
    .strict(),
  z
    .object({
      ...head,
      into: z.array(MatterId).min(1),
      kind: z.literal("split"),
    })
    .strict(),
]);

/** Kinds whose `refs` are their proof: Life's (a model's, code's) needs at least one; his word is its own. */
const CITING = new Set([
  "step",
  "step_ended",
  "closing",
  "closed",
  "reopened",
  "revised",
]);

/** One line of `memory/matter-log.jsonl`. */
export const MatterEvent = MatterEventKinds.refine(
  (e) => e.said === undefined || e.by === "owner",
  "`said` is his words: only on his events"
)
  .refine(
    (e) =>
      (e.kind !== "merged_into" || e.into !== e.matterId) &&
      (e.kind !== "split" || !e.into.includes(e.matterId)),
    "a matter never merges or splits into itself"
  )
  .refine(
    (e) =>
      !CITING.has(e.kind) ||
      e.by === "owner" ||
      ("refs" in e && e.refs.length > 0),
    "Life's step, ending or reopen cites at least one raw ref"
  );
export type MatterEvent = z.infer<typeof MatterEvent>;

/** One step as folded: its `step` event's id, who owes it, and how it ended. */
export interface MatterNowStep {
  askAgainAt?: string;
  due?: string;
  /** Who ended it: his ending beats Life's, never the reverse. */
  endedBy?: MatterClosureProof;
  ending?: MatterEnding;
  id: string;
  /** What it is; absent on an older step (defaults to a to-do). */
  kind?: MatterStepKind;
  owes: "owner" | "life";
  refs: RawRef[];
  /** Its words; absent when inherited from its ref's record. */
  text?: string;
}

type Opening = Extract<MatterEvent, { kind: "opened" }>;
/** A matter as its events read now (`projectMatterEvents`): the one view readers use. */
export interface MatterNow extends Pick<
  Opening,
  "people" | "primary" | "projects"
> {
  areas?: string[];
  askAgainAt?: string | null;
  /** Current working Markdown document (hidden and marked `bodySuppressed` if any of its sources is deleted). */
  body?: string;
  bodyAt?: string;
  bodyBy?: MatterEventBy;
  /** True when a deletion took a prose revision and no clean revision has replaced it yet (never silently restores old prose). */
  bodySuppressed?: true;
  closed?: {
    at: string;
    ending: MatterEnding;
    proof: MatterClosureProof;
    refs: RawRef[];
    why?: "junked" | "quiet";
  };
  /** When Life asked him to confirm it is over (`closing` with `ask: true`): Look 2 only. */
  closingAskedAt?: string;
  /** The records its `closing` rests on, while it is closing. */
  closingRefs?: RawRef[];
  control: MatterControlAxis;
  deadline?: string | null;
  deferredAt?: string;
  delivery?: MatterDelivery;
  /** When he dismissed it (`control: dismissed`). */
  dismissedAt?: string;
  evidence?: MatterEvidence;
  /** His mark on whether it was worth his time. */
  feedback?: MatterFeedback | null;
  /** Why Life follows it; absent, not judged yet. */
  followedFor?: MatterFollowedFor;
  goal: string;
  /** His latest hand-back or current hold, timed by his control event. */
  handBack?: { at: string; heldSince: string; id: string };
  heldSince?: string;
  id: string;
  impact?: MatterImpact;
  /** Its newest accepted event's instant, a look's own mark (`lookedAt`) aside. */
  lastEventAt: string;
  lifecycle: MatterLifecycle;
  /** When the night's sweep last looked at it; absent before a first look. */
  lookedAt?: string;
  materialChange?: MaterialChange;
  matterKey?: string;
  mergedInto?: string;
  nextLook?: string | null;
  nextStep?: NextStep;
  openedAt?: string;
  origin: z.infer<typeof MatterOrigin>;
  /** Independent owner corrections/notes on the matter: never overwritten by model prose or wiped by prose suppression. */
  ownerNotes?: { at: string; id: string; text: string }[];
  policyHash?: string;
  /** The closing refs his reopen rejected for good: none of them closes it again. */
  rejectedClosures?: string[];
  /** His latest reopen's instant: a delivery mark older than it counts as none (`deliveredHoldsOf`). */
  reopenedAt?: string;
  /** How many of its events were accepted: a writer working from an older count is stale. */
  revision: number;
  snoozedUntil?: string;
  /** The records its latest reading rests on (`revised`); absent before one. */
  sources?: RawRef[];
  splitInto: string[];
  steps: MatterNowStep[];
  title?: string;
  unknowns?: string[];
  waits?: Record<string, MatterWatch & { since: string }>;
  watch?: MatterWatch & { since: string };
  /** Who wrote the messages Life's readings of a reply matter cited (`RawRef.by`, none when unreadable) and where; only the fold adds, none is taken out. */
  writers?: { by?: string; source?: SourceName }[];
}

const ONE_OF_THE_FOUR: ReadonlySet<MatterFollowedFor | undefined> = new Set<
  MatterFollowedFor | undefined
>(["legal", "money", "health", "promise"]);

/** Whether missing it costs him: money, legal, health or a promise. Pure. */
export const isOneOfTheFour = (f: MatterFollowedFor | undefined) =>
  ONE_OF_THE_FOUR.has(f);

/** Whether Life may not let `m` go without his word or proof: one of the four, or not judged yet. Pure. */
export const isProtectedMatter = (m: Pick<MatterNow, "followedFor">) =>
  m.followedFor === undefined || isOneOfTheFour(m.followedFor);

/** What the key of a matter the owner step look opened starts with. */
export const OWNER_STEP_KEY = "owner-step:";

/** Whether `m` stays as it is because he asked for it: by its `origin`, or opened by the owner step look with no reason stored, which is how that look keeps `asked`. Pure. */
export const isAskedForMatter = (
  m: Pick<MatterNow, "followedFor" | "matterKey" | "origin">
) =>
  m.origin !== "inferred" ||
  (m.followedFor === undefined &&
    m.matterKey?.startsWith(OWNER_STEP_KEY) === true);

/** Active waits on `m` (`[waitId, watch]` pairs), supporting both `waits` and single `watch`. Pure. */
export const activeWaitsOfMatter = (
  m: Pick<MatterNow, "waits" | "watch">
): readonly (readonly [string, MatterWatch & { since: string }])[] => {
  const entries = Object.entries(m.waits ?? {});
  if (entries.length > 0) {
    return entries;
  }
  return m.watch === undefined ? [] : [["default", m.watch]];
};

/** `m`'s title as readers show it: its title when set, else the first 160 characters of its goal. Pure. */
export const titleOfMatter = (m: Pick<MatterNow, "goal" | "title">): string =>
  m.title ?? m.goal.slice(0, 160);

/** `m`'s identity key, with the same fallback for readers and writers. Pure. */
export const matterKeyOf = (m: Pick<MatterNow, "id" | "matterKey">): string =>
  m.matterKey ?? `matter:${m.id}`;

/** `m`'s raw sources: its latest reading's, its primary first when they lack it. Pure. */
export const sourcesOfMatter = (
  m: Pick<MatterNow, "primary" | "sources">
): RawRef[] => {
  const sources = m.sources ?? [];
  return sources.some((s) => s.ref === m.primary.ref)
    ? sources
    : [m.primary, ...sources];
};
