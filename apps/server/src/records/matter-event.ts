import { z } from "zod";
import { digest } from "../core/hash";
import { isoDate, isoDateTime, PersonRef, slug } from "./fields";
import { GoalText, MatterId, NextStep } from "./matter";
import {
  EventFilter,
  eventFilterOf,
  type WaitFilter,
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

/** What Life may do on it unasked, the most restrained first (as his instructions' `MODES`). */
export const MatterMode = z.enum(["out", "tell", "prepare", "handle"]);
export type MatterMode = z.infer<typeof MatterMode>;

/** How it or a step ended: reached, or no longer needed. */
export const MatterEnding = z.enum(["done", "dropped"]);
export type MatterEnding = z.infer<typeof MatterEnding>;

/**
 * What proved a close: the closing event's `by` (code's ending match, a model on a person's own raw line, his word), or
 * `legacy` for a `matter-versions.jsonl` close whose prover the snapshot can't tell.
 */
export type MatterClosureProof = MatterEventBy | "legacy";

/** Why a matter exists: his ask (goal verbatim), an agent on his words, or an obligation inferred from raw evidence. */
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
    by: z.string().min(1).max(400).optional(),
    channel: z.string().min(1).optional(),
    quote: z.string().min(1).max(300).optional(),
    ref: z
      .string()
      .min(1)
      .max(400)
      .transform((r) => r.replace(LIFE_LINK, "")),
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
  deadline: isoDateTime.nullable().optional(),
  delivery: MatterDelivery.optional(),
  evidence: MatterEvidence.optional(),
  impact: MatterImpact.optional(),
  materialChange: MaterialChange.optional(),
  matterKey: text(200).optional(),
  /** When the night's sweep next looks at it, privately (`dueAtOf`): its recheck, never a reason to tell him. */
  nextLook: isoDateTime.nullable().optional(),
  policyHash: digest16.optional(),
  title: text(160).optional(),
};

/** The event channels a watch is never matched on (`host/matter-waits.ts` reads messages and payments only). */
const UNWATCHED_CHANNELS = ["places"];

/**
 * Whether a match of `f` is the ending itself: a payment's amount within bounds, or a person's or chat's message whose
 * text matches the ending's words (`text_matches`). A sender alone (any reply of theirs) only wakes a reread.
 */
const isEndingFilter = (f: EventFilter) =>
  (Boolean(f.channels?.includes("payments")) &&
    Boolean(f.quantity) &&
    f.above !== undefined &&
    f.below !== undefined) ||
  (Boolean(f.person || f.chat) && isEndingText(f.text_matches));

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

/**
 * A matter's one watch (docs/glossary.md, "matter watch"): the expected fact in words, who can supply it, the
 * `EventFilter`s code tests it on (messages and payments only), when silence makes it due (`until`), and whether a
 * match is the ending itself (`ends`: only ending filters, `isEndingFilter`; any other match wakes a reread).
 */
export const MatterWatch = z
  .object({
    ends: z.boolean().default(false),
    expects: text(200),
    triggers: z.array(EventFilter).min(1).max(5),
    until: isoDateTime.optional(),
    who: text(120).optional(),
  })
  .strict()
  .refine(
    (w) =>
      w.triggers.every(
        (f) => !f.channels?.some((c) => UNWATCHED_CHANNELS.includes(c))
      ),
    "a matter's watch reads messages and payments only"
  )
  .refine(
    (w) => !w.ends || w.triggers.every(isEndingFilter),
    "`ends: true` needs each trigger to be a payment's amount with `above` and `below`, or a person's or chat's `text_matches`"
  );
export type MatterWatch = z.infer<typeof MatterWatch>;

/**
 * A desk wait (`AgentWait`) as a matter's watch: its message and payment filters (up to five), else none; never its
 * deadline, which stays the assignment's (`wait_until`: one deadline). Pure.
 */
export function watchOfWait(wait: {
  events: readonly WaitFilter[];
  reason: string;
}) {
  const triggers = wait.events
    .filter((f) => !f.channels?.includes("places"))
    .slice(0, 5)
    .map(eventFilterOf);
  const parsed = MatterWatch.safeParse({
    ends: false,
    expects: wait.reason,
    triggers,
  });
  return triggers.length > 0 && parsed.success ? parsed.data : undefined;
}

const head = {
  at: isoDateTime,
  by: MatterEventBy,
  id: MatterEventId,
  matterId: MatterId,
  /** His words, verbatim, when `by` is `owner` and he spoke them. */
  said: text(2000).optional(),
};

/**
 * Legacy `pin` event payload: no live writer emits `kind: "pin"` (`feedback` and `rejectedClosures` moved to
 * `kind: "control"`). Kept parse-only so historical `matter-log.jsonl` lines still read (`goal` ignored at fold,
 * reached by deletions via `wordsOf`; `feedback` and `rejectedClosures` still folded for older lines).
 */
const Pin = z.discriminatedUnion("field", [
  z
    .object({ field: z.literal("feedback"), value: MatterFeedback.nullable() })
    .strict(),
  z.object({ field: z.literal("goal"), value: GoalText }).strict(),
  z
    .object({
      field: z.literal("rejectedClosures"),
      value: z.array(z.string().min(1).max(400)).max(50),
    })
    .strict(),
]);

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
      due: isoDate.optional(),
      kind: z.literal("step"),
      owes: z.enum(["owner", "life"]),
      refs,
      /** What it is (a to-do, a promise, a to-do item…); absent on lines before E2b-1, read as a to-do. */
      stepKind: MatterStepKind.optional(),
      text: text(200),
    })
    .strict(),
  // Life's newer reading of the matter (`READING`, its areas, next step and open premises) and the records it rests on
  // (`refs`, its sources): each field given replaces the one before.
  z
    .object({
      ...head,
      areas: z.array(slug).optional(),
      kind: z.literal("revised"),
      nextStep: NextStep.optional(),
      refs: z.array(RawRef).min(1).max(6),
      unknowns: z.array(text(500)).max(8).optional(),
      ...READING,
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
  // `null`: the matter has no watch any more (its desk wait has none, or its assignment ended).
  z
    .object({
      ...head,
      kind: z.literal("watch"),
      watch: MatterWatch.nullable(),
    })
    .strict(),
  // Retired: delivery marks live in derived state (`matter-deliveries.json`); old lines stay parsed, applied as no-ops.
  z
    .object({
      ...head,
      deadline: isoDateTime.nullable(),
      kind: z.literal("notified"),
      versions: digest16,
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
      /** Why code closed it, when its proof alone doesn't say: `junked`, its mail since moved to junk or trash. */
      why: z.enum(["junked"]).optional(),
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
  z.object({ ...head, kind: z.literal("pin"), pin: Pin }).strict(),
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
  z
    .object({
      ...head,
      file: z.literal("matter-versions.jsonl"),
      kind: z.literal("legacy"),
      rev: z.int().min(1),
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
  due?: string;
  /** Who ended it: his ending beats Life's, never the reverse. */
  endedBy?: MatterClosureProof;
  ending?: MatterEnding;
  id: string;
  /** A legacy step ended on an indirect clue, unconfirmed: owed by no one while it waits on his word. */
  isClosing?: boolean;
  /** What it is; absent on a step written before E2b-1 (a to-do). */
  kind?: MatterStepKind;
  owes: "owner" | "life";
  refs: RawRef[];
  /** Its words; absent on a legacy step, whose words are its ref's record. */
  text?: string;
}

/** A matter as its events read now (`projectMatterEvents`; today also `matterNowOfLegacy`): the one view readers use. */
export interface MatterNow {
  areas?: string[];
  closed?: {
    at: string;
    ending: MatterEnding;
    proof: MatterClosureProof;
    refs: RawRef[];
    why?: "junked";
  };
  /** When Life asked him to confirm it is over (`closing` with `ask: true`): Look 2 only. */
  closingAskedAt?: string;
  /** The records its `closing` rests on, while it is closing. */
  closingRefs?: RawRef[];
  control: MatterControlAxis;
  deadline?: string | null;
  deferredAt?: string;
  delivery?: MatterDelivery;
  /** When he tapped No on its new-matter card (`control: dismissed`). */
  dismissedAt?: string;
  evidence?: MatterEvidence;
  /** His mark on whether it was worth his time. */
  feedback?: MatterFeedback | null;
  goal: string;
  /** Since when he holds it (`control` his), from his take. */
  heldSince?: string;
  id: string;
  impact?: MatterImpact;
  /** Its newest accepted event's instant. */
  lastEventAt: string;
  /** The `matter-versions.jsonl` version it was read from or migrated from. */
  legacy?: { file: "matter-versions.jsonl"; rev: number };
  lifecycle: MatterLifecycle;
  materialChange?: MaterialChange;
  matterKey?: string;
  mergedInto?: string;
  nextLook?: string | null;
  nextStep?: NextStep;
  /** Its opening's instant; absent on a legacy version read as one. */
  openedAt?: string;
  origin: z.infer<typeof MatterOrigin>;
  people: string[];
  policyHash?: string;
  primary: RawRef;
  projects: string[];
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
  watch?: MatterWatch & { since: string };
}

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

/** Prose lines written by a model on a matter, for long-number grounding checks. Pure. */
export const writtenLinesOfMatter = (m: {
  goal?: string;
  nextStep?: { text?: string; waitsOn?: string } | null;
  steps?: readonly { text?: string }[];
  title?: string;
  unknowns?: readonly string[];
  watch?: { expects?: string } | null;
}): string[] =>
  [
    m.title,
    m.goal,
    m.nextStep?.text,
    m.nextStep?.waitsOn,
    m.watch?.expects,
    ...(m.unknowns ?? []),
    ...(m.steps ?? []).map((s) => s.text),
  ].filter((x): x is string => Boolean(x));
