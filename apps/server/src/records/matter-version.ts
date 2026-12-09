import { z } from "zod";
import { isoDate, isoDateTime, MadeBy, PersonRef, slug } from "./fields";
import { GoalText, MatterId, NextStep } from "./matter";
import { EventFilter } from "./registered-agent";

// Legacy (#2443): matters as snapshots (memory/matter-versions.jsonl, docs/SCHEMA.md), replaced by their events
// (`records/matter-event.ts`); read as `MatterNow` through `matterNowOfLegacy` until the matter log lands.
// Append-only versions of concrete unhandled obligations and owner-requested watches,
// anchored to stable event keys (never mutable unit ids or hashes) and step-compatible
// with MatterView, Desk anchors, and Apple Reminders / Google Tasks sync.

const text = (max: number) => z.string().trim().min(1).max(max);

export const MatterImpact = z.enum(["low", "medium", "high"]);
export type MatterImpact = z.infer<typeof MatterImpact>;

export const MatterEvidence = z.enum(["strong", "uncertain"]);
export type MatterEvidence = z.infer<typeof MatterEvidence>;

export const MatterDelivery = z.enum(["private", "offer"]);
export type MatterDelivery = z.infer<typeof MatterDelivery>;

export const StoredMatterState = z.enum([
  "open",
  "offered",
  "ending_unconfirmed",
  "done",
  "dismissed",
]);
export type StoredMatterState = z.infer<typeof StoredMatterState>;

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

/** One step held by a matter: compatible with Desk anchors and Reminders/Tasks sync. */
export const MatterStep = z
  .object({
    due: isoDate.optional(),
    ending: z.enum(["done", "ending_unconfirmed", "dismissed"]).optional(),
    kind: MatterStepKind,
    /** An observation id (`obs_…`), a to-do item ledger key, or a stable event key. */
    ref: z.string().min(1),
  })
  .strict();
export type MatterStep = z.infer<typeof MatterStep>;

/** A step as the observer may give it back: the words it was shown (`text`, never stored) dropped. */
const ObservedStep = MatterStep.extend({ text: z.string().optional() })
  .strict()
  .transform(({ text: _shown, ...step }): MatterStep => step);

/** The observer's next step: a `waitsOn` of `null` (on a `do` step) is read as left out, never refusing the upsert (case observer-null-waits-on). */
const ObservedNextStep = z.preprocess((n) => {
  if (n && typeof n === "object" && "waitsOn" in n && n.waitsOn === null) {
    const { waitsOn: _none, ...step } = n;
    return step;
  }
  return n;
}, NextStep);

/** The steps the observer writes: only what is owed; an episode or a news fact (kinds older versions stored) is dropped, never the upsert (case observer-steps-owed-only). */
const ObservedSteps = z
  .array(ObservedStep)
  .default([])
  .transform((steps) =>
    steps.filter((s) => s.kind !== "episode" && s.kind !== "news")
  );

/** A card's link prefix (`life:<ref>`). */
export const LIFE_LINK = /^life:/;

/** One piece of evidence anchored to a canonical deletion-aware source ref (never a mutable unitId or unit.hash). */
export const MatterSource = z
  .object({
    at: isoDateTime,
    channel: z.string().min(1).optional(),
    /** Someone's own words, verbatim, verified via `locate`; omitted for structured records and where it matched only Life's summary (`withoutLifeQuotes`). */
    quote: z.string().min(1).max(300).optional(),
    /**
     * Canonical ref (`messageRefOf`/`sourceRefOf`): `msg:<source>|<id>`, voice turn `job:turn@at`, payment id, to-do key,
     * observation or episode id. A card link's `life:` a model copies is dropped, so deletions and rejections match it.
     */
    sourceRef: z
      .string()
      .min(1)
      .max(400)
      .transform((r) => r.replace(LIFE_LINK, "")),
  })
  .strict();
export type MatterSource = z.infer<typeof MatterSource>;

/** A source as a matter holds it: a message's also with its sender (`by`, `messageSenderOf`), never given by a model. */
export const StoredMatterSource = MatterSource.extend({
  by: z.string().min(1).max(400).optional(),
});
export type StoredMatterSource = z.infer<typeof StoredMatterSource>;

export const MatterSources = z
  .array(MatterSource)
  .min(1)
  .max(6)
  .transform((refs) => [
    ...new Map(
      refs.map((ref) => [`${ref.sourceRef}\0${ref.at}`, ref])
    ).values(),
  ]);

/** The event channels a matter's wait is never matched on (`host/matter-waits.ts` reads messages and payments only). */
const UNWATCHED_CHANNELS = ["places"];

/**
 * What a matter waits for (docs/glossary.md, "matter wait"), as the observer sets it: the expected fact in words and
 * who or what can supply it (the agent wait's own filters, run by `matcherOf`). A match only makes the matter due: the
 * observer rereads it.
 */
const MatterWaitFields = z
  .object({
    events: z.array(EventFilter).min(1).max(5),
    expects: text(200),
  })
  .strict();
export const MatterWait = MatterWaitFields.extend({
  /** Before observer v10 the model could mark a match as the ending; dropped. */
  ends: z.unknown().optional(),
})
  .strict()
  .transform(({ ends: _dropped, ...wait }) => wait)
  .refine(
    (w) =>
      w.events.every(
        (f) => !f.channels?.some((c) => UNWATCHED_CHANNELS.includes(c))
      ),
    "a matter's wait reads messages and payments only"
  );
export type MatterWait = z.infer<typeof MatterWait>;

/** A matter's wait as stored: since when it holds, so only an event at or after it can match. */
export const StoredMatterWait = MatterWaitFields.extend({
  /** Kept on versions written before observer v10, read and ignored. */
  ends: z.boolean().optional(),
  since: isoDateTime,
});
export type StoredMatterWait = z.infer<typeof StoredMatterWait>;

/** One stored version in `memory/matter-versions.jsonl` (latest non-deleted version per `id` wins). Legacy: `MatterEvent`. */
export const Matter = z
  .object({
    areas: z.array(slug),
    at: isoDateTime,
    benefit: text(600).optional(),
    closedAt: isoDateTime.optional(),
    /** Who closed it when Life did (its observer's resolve, or a wait that ends it); absent: his own close, or one made before 5 Dec 2026. */
    closedBy: z.literal("life").optional(),
    closingRefs: z.array(z.string().min(1)).optional(),
    deadline: isoDateTime.nullable().default(null),
    /** When his Not now with no date of his own deferred it: no lapse brings it back, only new evidence. */
    deferredAt: isoDateTime.optional(),
    delayCost: text(600).optional(),
    delivery: MatterDelivery,
    /** When the observer, looking again at a matter it holds `ending_unconfirmed`, judged his word worth asking: its ending check shows from then. */
    endingAskedAt: isoDateTime.optional(),
    evidence: MatterEvidence,
    feedback: MatterFeedback.nullable().default(null),
    /** The matter this one was folded into (same ending, by the retired group by ending): read as gone, its steps held there. */
    foldedInto: MatterId.optional(),
    goal: GoalText,
    id: MatterId,
    impact: MatterImpact,
    madeBy: MadeBy.optional(),
    materialChange: MaterialChange.default("none"),
    matterKey: text(200),
    nextLook: isoDateTime.nullable().default(null),
    nextStep: NextStep.optional(),
    notifiedAt: isoDateTime.nullable().default(null),
    notifiedDeadline: isoDateTime.nullable().default(null),
    notifiedVersions: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .nullable()
      .default(null),
    /** Since when he holds it (his "I'm handling it", or his own send into its chat): Life starts nothing on it until his hand-back. Absent: Life holds it. */
    ownerHoldsSince: isoDateTime.optional(),
    people: z.array(PersonRef),
    policyHash: z.string().regex(/^[0-9a-f]{16}$/),
    /** The source record the matter is about (Nod's `primary`): with `matterKey`, its identity. Absent on matters made before 3 Dec 2026. */
    primarySource: z.string().min(1).max(400).optional(),
    projects: z.array(slug),
    /** Source refs whose closure of this matter the owner rejected: blocks only `(matterId, closingRef)`. */
    rejectedClosures: z.array(z.string().min(1)).optional(),
    rev: z.int().min(1),
    schemaVersion: z.literal(1),
    snoozedUntil: isoDateTime.nullable().default(null),
    /** Six a model gives (`MatterSources`); a fold keeps every matter's. */
    sources: z.array(StoredMatterSource).min(1),
    state: StoredMatterState,
    steps: z.array(MatterStep),
    title: text(160),
    unknowns: z.array(text(500)).max(8).default([]),
    wait: StoredMatterWait.optional(),
  })
  .strict();
export type Matter = z.infer<typeof Matter>;

/** What Stage 2 Observer proposes to create or update a matter. */
export const MatterUpsert = z
  .object({
    areas: z.array(slug).default([]),
    benefit: text(600).optional(),
    deadline: isoDateTime.nullable().default(null),
    delayCost: text(600).optional(),
    delivery: MatterDelivery.default("private"),
    evidence: MatterEvidence,
    goal: GoalText,
    id: MatterId.optional(),
    impact: MatterImpact,
    materialChange: MaterialChange.default("none"),
    matterKey: text(200),
    nextLook: isoDateTime.nullable().default(null),
    nextStep: ObservedNextStep.optional(),
    people: z.array(PersonRef).default([]),
    /** The `sourceRef` among `sources` the matter is about; the first source when left out. */
    primary: z.string().min(1).max(400).optional(),
    projects: z.array(slug).default([]),
    sources: MatterSources,
    steps: ObservedSteps,
    title: text(160),
    unknowns: z.array(text(500)).max(8).default([]),
    wait: MatterWait.optional(),
  })
  .strict();
export type MatterUpsert = z.infer<typeof MatterUpsert>;

/**
 * What Stage 2 Observer proposes to end an open, offered or held matter: `done` on clear proof, `ending_unconfirmed` (held,
 * watched, asked only on `ask`) on an indirect clue, `dismissed` when it no longer needs doing; `nextLook`, when a
 * held one is looked at again.
 */
export const MatterResolve = z
  .object({
    ask: z.literal(true).optional(),
    ending: z.enum(["done", "ending_unconfirmed", "dismissed"]),
    id: MatterId,
    nextLook: isoDateTime.optional(),
    sources: MatterSources,
  })
  .strict();
export type MatterResolve = z.infer<typeof MatterResolve>;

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
  /** He holds it (`ownerHoldsSince`): his "I'm handling it", or his own send. */
  z.object({ kind: z.literal("take") }).strict(),
  /** He gives it back to Life: the only way control returns. */
  z.object({ kind: z.literal("hand_back") }).strict(),
  /** His Reopen of a closed matter: whatever closed it (`closingRefs`) never closes it again. */
  z.object({ kind: z.literal("reopen") }).strict(),
]);
export type MatterControl = z.infer<typeof MatterControl>;

/** A matter's written lines, Life's or his words about it (title, goal, next step, what it waits on, benefit, delay cost, unknowns, what its wait expects), never its sources'. */
export const writtenLinesOf = (
  m: Pick<
    MatterUpsert,
    "benefit" | "delayCost" | "goal" | "nextStep" | "title" | "unknowns"
  > & { wait?: { expects: string } }
) =>
  [
    m.title,
    m.goal,
    m.nextStep?.text,
    m.nextStep?.waitsOn,
    m.benefit,
    m.delayCost,
    ...m.unknowns,
    m.wait?.expects,
  ].filter((l): l is string => l !== undefined);

/** The `matterKey` of a lone step's one-step matter, as the night seeded them before #2443: the step's ref. */
export const loneStepKeyOf = (ref: string) => `step:${ref}`;
