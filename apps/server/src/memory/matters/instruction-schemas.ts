import { z } from "zod";

import { InstructionId, isoDateTime } from "../../records/fields";
import { EventFilter } from "../../records/registered-agent";

/** The effects code enforces without a model (an instruction with none is words a model follows). */
export const EFFECTS = [
  "alert",
  "quiet",
  "interrupt",
  "batch",
  "later",
  "drafts",
  "no-drafts",
  "sensitive",
  "budget",
  "offer",
  "private",
  "high-impact",
  "low-impact",
  "direct",
  "no-direct",
  "send-on-ask",
  "send-on-schedule",
  "ask-before-send",
] as const;
export type Effect = (typeof EFFECTS)[number];

/** Each effect as he reads it, on his instructions' lines and the screen's pills. */
export const EFFECT_LABELS: Record<Effect, string> = {
  alert: "Alert me immediately",
  "ask-before-send": "Always ask before sending",
  batch: "Group into one",
  budget: "Spend at most",
  direct: "Start work on new messages immediately",
  drafts: "Write drafts",
  "high-impact": "Treat as important",
  interrupt: "Interrupt me",
  later: "Show it later",
  "low-impact": "Treat as minor",
  "no-direct": "Not directly",
  "no-drafts": "No drafts",
  offer: "Show me its matters",
  private: "Keep its matters private",
  quiet: "Limit interruptions",
  "send-on-ask": "Send when I ask",
  "send-on-schedule": "Send on schedule without asking",
  sensitive: "Handle with care",
};

/** The effects that decide whether Life may send without his Send on the card. */
export const SEND_CONTROLS: ReadonlySet<unknown> = new Set<Effect>([
  "ask-before-send",
  "send-on-ask",
  "send-on-schedule",
]);

/** A line with no effect: his words alone, which a model follows. */
export const NO_EFFECT_LABEL = "Life follows this";

/** What a code effect holds on: everything, or one person, project, matter or channel (a source, or a chat by its key). */
const EFFECT_SUBJECT = /^(all|(person|project|matter|channel):\S+)$/;
const About = z.string().regex(EFFECT_SUBJECT);

/** Unsupported folders/sources that Life's local watcher cannot monitor (refused explicitly with disclosure). */
const UNSUPPORTED_ALERT_CHANNELS = new Set([
  "gmail_spam",
  "spam",
  "junk",
  "trash",
  "deleted",
]);

/** Structured exact local alert rule evaluated directly by the watcher without Matters or model calls. */
export const ExactAlertSpec = z
  .object({
    delivery: z.enum(["push", "silent"]).default("push"),
    filter: EventFilter,
    sensitive: z.boolean().optional(),
  })
  .strict()
  .refine(
    (spec) =>
      !(spec.filter.channels ?? []).some((c) =>
        UNSUPPORTED_ALERT_CHANNELS.has(c.toLowerCase())
      ),
    "Exact alerts cannot watch unsupported folders such as spam, junk, or trash"
  );
export type ExactAlertSpec = z.infer<typeof ExactAlertSpec>;

/** The times of day a `batch` line holds cards until, or a `later` line's Later ends at, in his zone, as HH:MM. */
const ClockTimes = z
  .array(
    z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, "a time of day as HH:MM")
  )
  .min(1)
  .max(12);

/** One chat (by channel and canonical key) that a `send-on-schedule` grant covers, with its resolved real name. */
const SendOnScheduleTarget = z
  .object({
    channel: z.string().min(1),
    chat: z.string().min(1),
    name: z.string().min(1).optional(),
  })
  .strict();
export type SendOnScheduleTarget = z.infer<typeof SendOnScheduleTarget>;

/**
 * A stored line's code effect: its kind, the one subject it holds on, an exact alert's spec, and the structured
 * timing the writer read from his words: a `batch` or `later` line's `times`, a `later` line's `home` (his next
 * arrival home ends it), or a `send-on-schedule` line's `into` target chat.
 */
export const CodeEffect = z
  .object({
    about: About,
    home: z.literal(true).optional(),
    into: SendOnScheduleTarget.optional(),
    kind: z.enum(EFFECTS),
    /** Structured local predicate for `kind: "alert"`, evaluated directly by the watcher without any model call. */
    spec: ExactAlertSpec.optional(),
    times: ClockTimes.optional(),
  })
  .strict()
  .refine(
    (e) => e.spec === undefined || e.kind === "alert",
    '`spec` requires `kind: "alert"`'
  )
  .refine(
    (e) => e.into === undefined || e.kind === "send-on-schedule",
    '`into` requires `kind: "send-on-schedule"`'
  )
  .refine(
    (e) =>
      e.kind !== "send-on-schedule" ||
      (e.about.startsWith("matter:") && e.into !== undefined),
    "`send-on-schedule` requires `about` on one `matter:<id>` and `into`"
  )
  .refine(
    (e) => e.times === undefined || e.kind === "batch" || e.kind === "later",
    '`times` requires `kind: "batch"` or `"later"`'
  )
  .refine(
    (e) => e.home === undefined || e.kind === "later",
    '`home` requires `kind: "later"`'
  );
export type CodeEffect = z.infer<typeof CodeEffect>;

const MOST_SCOPE = 300;
export const MOST_SAID = 2000;
export const MOST_TEXT = 2000;

/** His scope, in his words ("people whose number ends in 3", "everything"). */
export const ScopeWords = z.string().trim().min(1).max(MOST_SCOPE);

/** What Life understood of an instruction, one plain sentence. */
export const Understood = z.string().trim().min(1).max(300);

/**
 * What a door hands the writer: his words, the instruction as Life holds it, its scope in words, and, when it maps
 * cleanly to one, a code `effect` held to `about` (defaulting to `scope` when that is already a subject key: `all`,
 * `person:<id>`…), an exact alert's spec in `alert`.
 */
export const InstructionRequest = z
  .object({
    about: About.optional(),
    // No `meaning` on an alert: the watcher runs no model, so `matcherOf` would never fire it.
    alert: ExactAlertSpec.safeExtend({
      filter: EventFilter.omit({ meaning: true }),
    }).optional(),
    effect: z.enum([...EFFECTS, "none"]).optional(),
    /** A `later` line that waits for his arrival home. */
    home: z.literal(true).optional(),
    /** One chat (`{channel, chat}`) for `effect: "send-on-schedule"`. */
    into: SendOnScheduleTarget.omit({ name: true }).optional(),
    /** An instruction it corrects: that one stops; nothing else it does not address changes. */
    replaces: InstructionId.optional(),
    alsoReplaces: z.array(InstructionId).min(1).optional(),
    restore: InstructionId.optional(),
    /** His own words that gave it, verbatim (the door finds them in his ask). */
    said: z.string().min(1).max(MOST_SAID),
    scope: ScopeWords,
    /** The complete current wording. */
    text: z.string().min(1).max(MOST_TEXT),
    /** A `batch` line's moments, or the time of day a `later` line's Later ends, as HH:MM in his zone. */
    times: ClockTimes.optional(),
    understood: Understood.optional().describe(
      'Always, from a model: how you understand the whole instruction as it now stands, one plain sentence to {{owner}} ("you") that {{owner}} reads under it to check you, with any words, event or time that start and stop it. On an amendment too, never what changed. Never say whether it is on now.'
    ),
    until: z
      .union([isoDateTime, z.literal("now"), z.literal("never")])
      .optional(),
    /** Made by his tap on the screen (`said`, his typed words or the row's sentence), not said; absent on every older line. */
    via: z.literal("tap").optional(),
  })
  .strict()
  .refine(
    (r) => r.alert === undefined || r.effect === "alert",
    '`alert` requires `effect: "alert"`'
  )
  .refine(
    (r) => r.into === undefined || r.effect === "send-on-schedule",
    '`into` requires `effect: "send-on-schedule"`'
  )
  .refine(
    (r) =>
      r.effect !== "send-on-schedule" ||
      (r.about ?? r.scope).startsWith("matter:"),
    "`send-on-schedule` requires `about` on one `matter:<id>`"
  )
  .refine(
    (r) =>
      r.times === undefined || r.effect === "batch" || r.effect === "later",
    '`times` requires `effect: "batch"` or `"later"`'
  )
  .refine(
    (r) => r.home === undefined || r.effect === "later",
    '`home` requires `kind: "later"`'
  )
  .refine(
    (r) =>
      r.effect === "none"
        ? r.replaces !== undefined && r.about === undefined
        : (r.about === undefined && r.effect === undefined) ||
          (r.effect !== undefined &&
            (r.about !== undefined || EFFECT_SUBJECT.test(r.scope))),
    "`effect` needs the one subject it holds on: `about` (`all`, `person:<id>`, `project:<id>`, `matter:<id>`, `channel:<key>`), and `about` needs an `effect`. To clear a control use `none` with `replaces` alone"
  );

/** What a code effect is held against: the matter, people, projects and channels at hand; `all` always holds. */
export interface InstructionSubject {
  channels?: readonly string[];
  matter?: string;
  people?: readonly string[];
  projects?: readonly string[];
}
