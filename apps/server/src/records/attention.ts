import { z } from "zod";
import { isoDate, isoDateTime, MadeBy, PersonRef, slug } from "./fields";
import { GoalText, MatterId, NextStep } from "./matter";

// Unified attention matters (memory/attention-matters.jsonl, docs/SCHEMA.md):
// append-only revisions of concrete unhandled obligations and owner-requested watches,
// anchored to stable event keys (never mutable unit ids or hashes) and step-compatible
// with MatterView, Desk anchors, and Apple Reminders / Google Tasks sync.

const text = (max: number) => z.string().trim().min(1).max(max);

export const AttentionImpact = z.enum(["low", "medium", "high"]);
export type AttentionImpact = z.infer<typeof AttentionImpact>;

export const AttentionEvidence = z.enum(["strong", "uncertain"]);
export type AttentionEvidence = z.infer<typeof AttentionEvidence>;

export const AttentionDelivery = z.enum(["private", "offer"]);
export type AttentionDelivery = z.infer<typeof AttentionDelivery>;

export const AttentionState = z.enum([
  "open",
  "offered",
  "probably_done",
  "done",
  "dismissed",
]);
export type AttentionState = z.infer<typeof AttentionState>;

export const MaterialChange = z.enum([
  "none",
  "deadline_advanced",
  "condition_changed",
  "new_option",
]);
export type MaterialChange = z.infer<typeof MaterialChange>;

export const AttentionFeedback = z.enum(["useful", "not_useful"]);
export type AttentionFeedback = z.infer<typeof AttentionFeedback>;

export const AttentionStepKind = z.enum([
  "to_do",
  "promise",
  "waiting_on_someone",
  "todo_item",
  "episode",
  "fact",
]);
export type AttentionStepKind = z.infer<typeof AttentionStepKind>;

/** One step held by an attention matter: compatible with Desk anchors and Reminders/Tasks sync. */
export const AttentionStep = z
  .object({
    due: isoDate.optional(),
    ending: z.enum(["done", "probably_done", "dismissed"]).optional(),
    kind: AttentionStepKind,
    /** An observation id (`obs_…`), a to-do item ledger key, or a stable event key. */
    ref: z.string().min(1),
  })
  .strict();
export type AttentionStep = z.infer<typeof AttentionStep>;

/** One piece of evidence anchored to a canonical deletion-aware source ref (never a mutable unitId or unit.hash). */
export const AttentionSource = z
  .object({
    at: isoDateTime,
    channel: z.string().min(1).optional(),
    /** Exact verbatim quote verified via `locate` for text sources; omitted for structured records. */
    quote: z.string().min(1).max(300).optional(),
    /** Canonical ref (`messageRefOf`/`sourceRefOf`): `msg:<source>|<id>`, voice turn `job:turn@at`, payment id, or to-do key. */
    sourceRef: z.string().min(1).max(400),
  })
  .strict();
export type AttentionSource = z.infer<typeof AttentionSource>;

export const AttentionSources = z
  .array(AttentionSource)
  .min(1)
  .max(6)
  .transform((refs) => [
    ...new Map(
      refs.map((ref) => [`${ref.sourceRef}\0${ref.at}`, ref])
    ).values(),
  ]);

/** One stored revision in `memory/attention-matters.jsonl` (latest non-deleted revision per `id` wins). */
export const AttentionMatter = z
  .object({
    areas: z.array(slug),
    at: isoDateTime,
    benefit: text(600).optional(),
    closedAt: isoDateTime.optional(),
    closingRefs: z.array(z.string().min(1)).optional(),
    deadline: isoDateTime.nullable().default(null),
    delayCost: text(600).optional(),
    delivery: AttentionDelivery,
    evidence: AttentionEvidence,
    feedback: AttentionFeedback.nullable().default(null),
    /** The matter this one was folded into (same ending, `memory/matter-endings.ts`): read as gone, its steps held there. */
    foldedInto: MatterId.optional(),
    goal: GoalText,
    id: MatterId,
    impact: AttentionImpact,
    madeBy: MadeBy.optional(),
    materialChange: MaterialChange.default("none"),
    matterKey: text(200),
    nextCheck: isoDateTime.nullable().default(null),
    nextStep: NextStep.optional(),
    notifiedAt: isoDateTime.nullable().default(null),
    notifiedDeadline: isoDateTime.nullable().default(null),
    notifiedVersions: z
      .string()
      .regex(/^[0-9a-f]{16}$/)
      .nullable()
      .default(null),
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
    /** Six a model gives (`AttentionSources`); a fold keeps every matter's. */
    sources: z.array(AttentionSource).min(1),
    state: AttentionState,
    steps: z.array(AttentionStep),
    title: text(160),
    unknowns: z.array(text(500)).max(8).default([]),
  })
  .strict();
export type AttentionMatter = z.infer<typeof AttentionMatter>;

/** What Stage 2 Observer proposes to create or update an attention matter. */
export const AttentionUpsert = z
  .object({
    areas: z.array(slug).default([]),
    benefit: text(600).optional(),
    deadline: isoDateTime.nullable().default(null),
    delayCost: text(600).optional(),
    delivery: AttentionDelivery.default("offer"),
    evidence: AttentionEvidence,
    goal: GoalText,
    id: MatterId.optional(),
    impact: AttentionImpact,
    materialChange: MaterialChange.default("none"),
    matterKey: text(200),
    nextCheck: isoDateTime.nullable().default(null),
    nextStep: NextStep.optional(),
    people: z.array(PersonRef).default([]),
    /** The `sourceRef` among `sources` the matter is about; the first source when left out. */
    primary: z.string().min(1).max(400).optional(),
    projects: z.array(slug).default([]),
    sources: AttentionSources,
    steps: z.array(AttentionStep).default([]),
    title: text(160),
    unknowns: z.array(text(500)).max(8).default([]),
  })
  .strict();
export type AttentionUpsert = z.infer<typeof AttentionUpsert>;

/** What Stage 2 Observer proposes to close an open or offered matter. */
export const AttentionResolve = z
  .object({
    evidence: AttentionEvidence,
    id: MatterId,
    sources: AttentionSources,
  })
  .strict();
export type AttentionResolve = z.infer<typeof AttentionResolve>;

/** Owner action applied to an attention matter. */
export const AttentionControl = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("handled") }).strict(),
  z
    .object({
      /** What closed it when not his tap: his standing rule's id (`ins_…`), kept as its `closingRefs`. */
      by: z.string().min(1).optional(),
      kind: z.literal("dismiss"),
    })
    .strict(),
  z.object({ kind: z.literal("snooze"), until: isoDateTime }).strict(),
  z.object({ kind: z.literal("useful") }).strict(),
  z.object({ kind: z.literal("not_useful") }).strict(),
  z
    .object({
      closingRef: z.string().min(1),
      kind: z.literal("reject_closure"),
    })
    .strict(),
]);
export type AttentionControl = z.infer<typeof AttentionControl>;
