import { z } from "zod";
import { isoDate, isoDateTime, PersonRef, slug } from "./fields";
import { GoalText, MatterId } from "./matter";
import { MatterIconKey } from "./matter-icon";
import { LIFE_LINK } from "./matter-version";
import { EventFilter } from "./registered-agent";

// A matter as its events (docs/SCHEMA.md, `matter-log.jsonl`; #2443): one narrow, append-only line per change, folded
// into `MatterNow` (`projectMatterEvents`, `memory/matters/matter-events.ts`). The snapshot it replaces:
// `records/matter-version.ts`.

const text = (max: number) => z.string().trim().min(1).max(max);

/** Who wrote an event: his word, a model's reading, or code (a narrow watch match, a ticked item, his send). */
export const MatterEventBy = z.enum(["owner", "model", "code"]);
export type MatterEventBy = z.infer<typeof MatterEventBy>;

/** Where a matter stands: `closing` is an indirect clue surfaced to him, never a close. */
export const MatterLifecycle = z.enum(["open", "closing", "closed"]);
export type MatterLifecycle = z.infer<typeof MatterLifecycle>;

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

/** A raw record cited with its instant: a message, a voice turn, a payment, a to-do key (never Life's reading). */
export const RawRef = z
  .object({
    at: isoDateTime,
    ref: z
      .string()
      .min(1)
      .max(400)
      .transform((r) => r.replace(LIFE_LINK, "")),
  })
  .strict();
export type RawRef = z.infer<typeof RawRef>;

const refs = z.array(RawRef).max(6).default([]);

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

const head = {
  at: isoDateTime,
  by: MatterEventBy,
  id: MatterEventId,
  matterId: MatterId,
  /** His words, verbatim, when `by` is `owner` and he spoke them. */
  said: text(2000).optional(),
};

/** His pin on one field: it beats every later model event on that field. */
const Pin = z.discriminatedUnion("field", [
  z.object({ field: z.literal("goal"), value: GoalText }).strict(),
  z.object({ field: z.literal("important"), value: z.boolean() }).strict(),
  z.object({ field: z.literal("projects"), value: z.array(slug) }).strict(),
  z
    .object({ field: z.literal("icon"), value: MatterIconKey.nullable() })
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
    })
    .strict(),
  z
    .object({
      ...head,
      due: isoDate.optional(),
      kind: z.literal("step"),
      owes: z.enum(["owner", "life"]),
      refs,
      text: text(200),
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
  z.object({ ...head, kind: z.literal("watch"), watch: MatterWatch }).strict(),
  z.object({ ...head, kind: z.literal("closing"), refs }).strict(),
  z
    .object({ ...head, ending: MatterEnding, kind: z.literal("closed"), refs })
    .strict(),
  z.object({ ...head, kind: z.literal("reopened"), refs }).strict(),
  z
    .object({
      ...head,
      action: z.enum(["take", "hand_back", "snooze", "defer", "mode"]),
      kind: z.literal("control"),
      mode: MatterMode.optional(),
      until: isoDateTime.optional(),
    })
    .strict()
    .refine(
      (c) => (c.action === "snooze") === (c.until !== undefined),
      "`until` comes with a snooze, and only a snooze"
    )
    .refine(
      (c) => (c.action === "mode") === (c.mode !== undefined),
      "`mode` comes with the mode action, and only it"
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
const CITING = new Set(["step", "step_ended", "closing", "closed", "reopened"]);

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
  owes: "owner" | "life";
  refs: RawRef[];
  /** Its words; absent on a legacy step, whose words are its ref's record. */
  text?: string;
}

/** A matter as its events read now (`projectMatterEvents`; today also `matterNowOfLegacy`): the one view readers use. */
export interface MatterNow {
  closed?: {
    at: string;
    ending: MatterEnding;
    proof: MatterClosureProof;
    refs: RawRef[];
  };
  control: MatterControlAxis;
  deferredAt?: string;
  goal: string;
  icon?: MatterIconKey | null;
  id: string;
  important?: boolean;
  /** Its newest accepted event's instant. */
  lastEventAt: string;
  /** The `matter-versions.jsonl` version it was read from or migrated from. */
  legacy?: { file: "matter-versions.jsonl"; rev: number };
  lifecycle: MatterLifecycle;
  mergedInto?: string;
  /** His mode on this matter when he set one; absent: his instructions' (`modeOf`). */
  mode?: MatterMode;
  origin: z.infer<typeof MatterOrigin>;
  people: string[];
  primary: RawRef;
  projects: string[];
  snoozedUntil?: string;
  splitInto: string[];
  steps: MatterNowStep[];
  watch?: MatterWatch & { since: string };
}
