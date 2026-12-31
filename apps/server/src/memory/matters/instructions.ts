import { basename, join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { readAppendedMatching } from "../../core/jsonl";
import { withSyncLock } from "../../core/lock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { briefText, readOwnerName } from "../../models/prompt-parts";
import { InstructionId, isoDateTime } from "../../records/fields";
import type { MatterNow } from "../../records/matter-event";
import { EventFilter } from "../../records/registered-agent";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone } from "../corrections/deletions";
import { MEMORY } from "../store/memory-paths";
import { APPROVALS_SCOPE, approvalsBlockOf } from "./approvals-preference";
import { interruptionLevelLine } from "./interruption-level";
import { readMatterById, readMergedInto } from "./matter-index-reads";

// What he wants of Life, in his words (an instruction: "draft for anyone whose number ends in 3", "keep it short"),
// held until he ends or replaces it. Its scope is words too, applied by the model that reads it
// (`standingInstructionsFor`, `memory/reads/instructions-view.ts`). A line carries a code effect only where no model
// can or may be in the loop (pushes, batches, Later, budgets, sensitive subjects, exact alerts, importance, direct
// wakes, a card draft's refusal backstop, whether the main session may send on his ask without his Send), held to the one subject it is `about`. Append-only, one synchronous line
// each, outside the lock like a correction (his yes of 25 Nov 2026, question 5). `appendOwnerInstruction` is the one
// writer (every door calls it through `applyInstruction`); a line is never rewritten: a correction is a new line that
// `replaces` an older one.

export const INSTRUCTIONS = join(MEMORY, "instructions.jsonl");
export const INSTRUCTIONS_FILE = basename(INSTRUCTIONS);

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
const SEND_CONTROLS: ReadonlySet<unknown> = new Set<Effect>([
  "ask-before-send",
  "send-on-ask",
  "send-on-schedule",
]);

/** Most days ahead a `send-on-schedule` standing grant may run. */
export const MAX_STANDING_SEND_DAYS = 365;

/** Refuses a worker's write that sets, or touches in lines `ids`, what holds agents back: a send control, or his Approvals preference (`scope`). Those change through the main session or his own app. */
export function refuseSendControl(
  ids: readonly string[],
  { effect, scope }: { effect?: string | undefined; scope?: string } = {}
) {
  if (
    SEND_CONTROLS.has(effect) ||
    scope?.trim() === APPROVALS_SCOPE ||
    readInstructions().some(
      (i) =>
        ids.includes(i.id) &&
        (SEND_CONTROLS.has(i.effect?.kind) || i.scope === APPROVALS_SCOPE)
    )
  ) {
    throw notDone(
      "only the main session or the owner's own app changes when Life sends on the owner's ask or when agents ask first."
    );
  }
}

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
type ExactAlertSpec = z.infer<typeof ExactAlertSpec>;

/** The times of day a `batch` line holds cards until, or a `later` line's Later ends at, in his zone, as HH:MM. */
const ClockTimes = z
  .array(
    z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, "a time of day as HH:MM")
  )
  .min(1)
  .max(12);

/** One chat (by channel and canonical key) that a `send-on-schedule` grant covers, with its resolved real name. */
export const SendOnScheduleTarget = z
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
const CodeEffect = z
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
const MOST_TEXT = 2000;

/** His scope, in his words ("people whose number ends in 3", "everything"). */
const ScopeWords = z.string().trim().min(1).max(MOST_SCOPE);

/** What Life understood of an instruction, one plain sentence. */
const Understood = z.string().trim().min(1).max(300);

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
    '`home` requires `effect: "later"`'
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

export const OwnerInstruction = z
  .object({
    at: isoDateTime,
    effect: CodeEffect.optional(),
    id: InstructionId,
    replaces: InstructionId.optional(),
    alsoReplaces: z.array(InstructionId).min(1).optional(),
    said: z.string().min(1).max(MOST_SAID),
    schemaVersion: z.literal(2),
    scope: ScopeWords,
    text: z.string().min(1).max(MOST_TEXT),
    /** How the model that saved it understood it, what starts and stops it included; none on a tap's line. Read by him alone: models follow `text`. */
    understood: Understood.optional(),
    until: isoDateTime.optional(),
    /** `converted`: Life wrote it from a setting he had changed; `said` is then Life's line, never his words. */
    via: z.enum(["tap", "converted"]).optional(),
  })
  .strict();
export type OwnerInstruction = z.infer<typeof OwnerInstruction>;
type Instruction = OwnerInstruction;

/**
 * Every instruction line as recorded, oldest first, replaced and deleted ones too. A v1 line, until its one-time
 * conversion (`convert-instructions-v2.ts`) runs, is skipped, never a failed read.
 */
export const readInstructions = () =>
  readAppendedMatching<Instruction, Instruction[]>(
    INSTRUCTIONS,
    OwnerInstruction,
    {
      add: (all, i) => {
        all.push(i);
      },
      isMatch: (parsed) =>
        (parsed as { schemaVersion?: unknown } | null)?.schemaVersion === 2,
      key: "instructions-v2",
      start: () => [],
    }
  );

/** What a code effect is held against: the matter, people, projects and channels at hand; `all` always holds. */
export interface InstructionSubject {
  channels?: readonly string[];
  matter?: string;
  people?: readonly string[];
  projects?: readonly string[];
}

const PERSON_PREFIX = /^person:/;
const MATTER_SCOPE = "matter:";
/** A matter's id wherever his scope words name one ("matter:<id>", a converted line's). */
const MATTER_ID = /\bmatter_[0-9a-f]{12}\b/gu;
const subjectsOf = (s: InstructionSubject) =>
  new Set([
    "all",
    ...(s.matter ? [`matter:${s.matter}`] : []),
    ...(s.people ?? []).map((p) => `person:${p.replace(PERSON_PREFIX, "")}`),
    ...(s.projects ?? []).map((p) => `project:${p}`),
    ...(s.channels ?? []).map((c) => `channel:${c}`),
  ]);

/** Whether `i` is in force now among `all`: no later line replaces it and its `until` has not passed. */
export const isLiveOf = (
  i: Pick<Instruction, "id" | "until">,
  replaced: ReadonlySet<string>,
  now: Date
) => !(replaced.has(i.id) || (i.until && Date.parse(i.until) <= now.getTime()));

/** `i` with each matter it names, by its scope words or its code effect, read as the one it was since folded into (`readMergedInto`). Pure. */
export const onMattersNow = (
  i: OwnerInstruction,
  matterNow: (id: string) => string
): OwnerInstruction => ({
  ...i,
  scope: i.scope.replace(MATTER_ID, (id) => matterNow(id)),
  ...(i.effect !== undefined && i.effect.about.startsWith(MATTER_SCOPE)
    ? {
        effect: {
          ...i.effect,
          about: `${MATTER_SCOPE}${matterNow(i.effect.about.slice(MATTER_SCOPE.length))}`,
        },
      }
    : {}),
});

/** Serialize the short check and append across the phone, session and CLI. Never hold across a model call. */
export const withInstructionLock: <T>(run: () => T) => T = <T>(
  run: () => T
): T => withSyncLock(join(LIFE_STATE_DIR, "instructions.lock"), run);

type Replacements = Pick<OwnerInstruction, "replaces" | "alsoReplaces">;
export const predecessorsOf: (i: Replacements) => string[] = (
  i: Replacements
): string[] => [...(i.replaces ? [i.replaces] : []), ...(i.alsoReplaces ?? [])];

/** A history entry can only replace the latest version the owner saw, including an ended one.
 * A fork or deletion breaks the chain rather than guessing which version to overwrite. */
interface Revision {
  replacedBy?: string;
  restoreTarget?: string;
}
type HistoryLookup = (id: string) => Revision;
export const instructionHistoryOf: (
  all: readonly OwnerInstruction[],
  d: Deletions
) => HistoryLookup = (
  all: readonly OwnerInstruction[],
  d: Deletions
): HistoryLookup => {
  const next = new Map<string, string | undefined>();
  for (const i of all) {
    for (const id of predecessorsOf(i)) {
      next.set(id, next.has(id) || isGone(i.id, d) ? undefined : i.id);
    }
  }
  return (id: string): Revision => {
    const seen = new Set<string>();
    let tip: string | undefined = id;
    while (tip !== undefined && next.has(tip)) {
      if (seen.has(tip)) {
        return {};
      }
      seen.add(tip);
      tip = next.get(tip);
    }
    const by = next.get(id);
    return {
      ...(by === undefined ? {} : { replacedBy: by }),
      ...(tip === undefined ? {} : { restoreTarget: tip }),
    };
  };
};

/** `i` on the matters it names as they are now, after the deletions `d` (`onMattersNow` with `readMergedInto`). */
export const readOnMattersNow = (
  i: OwnerInstruction,
  d: Deletions
): OwnerInstruction => onMattersNow(i, readMergedInto(d));

/** What was in force at any instant, oldest first, the files read once: none he said later, and one he deleted (a `deleted` correction naming its id) is none. */
export function readInstructionsAt(): (now: Date) => OwnerInstruction[] {
  const all = readInstructions();
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  return (now) => {
    const said = all.filter((i) => Date.parse(i.at) <= now.getTime());
    const replaced = new Set(said.flatMap(predecessorsOf));
    return said
      .filter((i) => isLiveOf(i, replaced, now) && !isGone(i.id, d))
      .map((i) => onMattersNow(i, matterNow));
  };
}

/** Every instruction in force now (`readInstructionsAt`). */
export const instructionsNow = (now = clock()): OwnerInstruction[] =>
  readInstructionsAt()(now);

/** His exact local alert instructions in force now, oldest first. */
export const exactAlertsNow = (now = clock()) =>
  instructionsNow(now).filter(
    (
      i
    ): i is Instruction & {
      effect: CodeEffect & { kind: "alert"; spec: ExactAlertSpec };
    } => i.effect?.kind === "alert" && i.effect.spec !== undefined
  );

/**
 * A 16-hex SHA-256 over his instructions in words in force (`lines`, from `instructionsNow`): a matter read under other
 * words is read again (`isPolicyStale`). Code effects are left out: code applies them, no reading changes. Pure.
 */
export const policyHashOf = (
  lines: readonly Pick<Instruction, "effect" | "id" | "until">[]
) =>
  digest(
    "sha256",
    JSON.stringify(
      lines
        .filter((i) => i.effect === undefined)
        .map((i) => [i.id, i.until ?? null])
    ),
    16
  );

const MATTER_OVERRIDES: ReadonlySet<Effect> = new Set([
  "offer",
  "private",
  "high-impact",
  "low-impact",
  "direct",
  "no-direct",
  "interrupt",
  "quiet",
]);
/** His overrides of a matter's delivery (`offer`, `private`), importance (`high-impact`, `low-impact`) and pace (`direct`, `no-direct`), and what he asked to hear of (`interrupt`, `quiet`), in force now, applied at read (`withOverridesOf`). */
export const matterOverridesNow = (now = clock()) =>
  instructionsNow(now).filter(
    (i) => i.effect !== undefined && MATTER_OVERRIDES.has(i.effect.kind)
  );

/** Those code-effect lines of `list` on `subject`, in its order: about a subject it names (`all` always). Pure. */
export function instructionsOn<I extends Pick<Instruction, "effect">>(
  list: readonly I[],
  subject: InstructionSubject
) {
  const subjects = subjectsOf(subject);
  return list.filter(
    (i): i is I & { effect: CodeEffect } =>
      i.effect !== undefined && subjects.has(i.effect.about)
  );
}

/** The code-effect lines in force now on `subject`, oldest first: about a subject it names (`all` always), not replaced, not past `until`. */
export const instructionsFor = (subject: InstructionSubject, now = clock()) =>
  instructionsOn(instructionsNow(now), subject);

/** How narrow a subject is, by its kind: a matter's, then a person's or a channel's, then a project's, then everything. */
const NARROWNESS: Record<string, number> = {
  all: 3,
  channel: 1,
  matter: 0,
  person: 1,
  project: 2,
};
const narrowness = (about: string) =>
  NARROWNESS[about.split(":")[0] ?? ""] ?? 3;

type Ranked = Pick<Instruction, "at"> & {
  effect?: Pick<CodeEffect, "about" | "kind">;
};

/**
 * The one precedence among his code effects (pure), in time order (Nod's "a later correction changes only what it
 * addresses"): of those in `list` with one of `effects`, on each subject only its latest line stands ("no drafts to
 * Kit", then "you can draft to Kit again", grants), and a later line on a narrower subject kind replaces an earlier
 * broader one ("quiet this week", then "always interrupt me about the visa"). A later broader line never lifts an
 * earlier narrower one: both stand, and the reader's refusal-beats-grant decides (a later "quiet on everything" holds
 * over an older matter's "interrupt"; a later "drafts on the boat" never undoes "no drafts to Kit"). Oldest first;
 * none given, none. Models read the same rule in words (`PRECEDENCE`, `instructions-view.ts`).
 */
export function decidingOf<I extends Ranked>(
  list: readonly I[],
  effects: readonly Effect[]
) {
  const latest = new Map<
    string,
    I & { effect: Pick<CodeEffect, "about" | "kind"> }
  >();
  for (const i of list
    .filter(
      (x): x is I & { effect: Pick<CodeEffect, "about" | "kind"> } =>
        x.effect !== undefined && effects.includes(x.effect.kind)
    )
    .toSorted((x, y) => x.at.localeCompare(y.at))) {
    // Moved to the end: lines of the same instant keep their file order.
    latest.delete(i.effect.about);
    latest.set(i.effect.about, i);
  }
  const lines = [...latest.values()];
  return lines.filter(
    (i, k) =>
      !lines
        .slice(k + 1)
        .some(
          (later) => narrowness(later.effect.about) < narrowness(i.effect.about)
        )
  );
}

/** The lines that decide a grant against its refusal (`decidingOf`), his `direct` read as the grant where it means it. Pure. */
export const decidingBetween = <I extends Ranked>(
  list: readonly I[],
  grant: Effect,
  refusal: Effect
) =>
  decidingOf(DIRECT_MEANS.has(grant) ? withDirectOf(list, grant) : list, [
    grant,
    refusal,
  ]);

/**
 * Whether the grant (`drafts`, `interrupt`) or its refusal (`no-drafts`, `quiet`) holds among `list` (`decidingOf`):
 * across the lines left a refusal beats a grant; undefined when neither is given. Pure.
 */
export function effectOf(
  list: readonly Ranked[],
  grant: Effect,
  refusal: Effect
): boolean | undefined {
  const deciding = decidingBetween(list, grant, refusal);
  return deciding.length === 0
    ? undefined
    : !deciding.some((i) => i.effect.kind === refusal);
}

/** The grant and refusal pairs `effectOf` reads, grant first. */
const EFFECT_PAIRS: readonly (readonly [Effect, Effect])[] = [
  ["interrupt", "quiet"],
  ["drafts", "no-drafts"],
  ["offer", "private"],
  ["high-impact", "low-impact"],
  ["direct", "no-direct"],
  ["send-on-ask", "ask-before-send"],
];

/** A narrower, more restrained instruction still standing that a broader grant cannot lift (`standingRestraintsOf`). */
interface StandingRestraint {
  about: string;
  at: string;
  effect: Effect;
  id: string;
  scope: string;
  text: string;
  until?: string;
}

const subjectOfAbout = (about: string): InstructionSubject => {
  const colon = about.indexOf(":");
  const kind = colon === -1 ? about : about.slice(0, colon);
  const id = colon === -1 ? "" : about.slice(colon + 1);
  switch (kind) {
    case "person":
      return { people: [id] };
    case "project":
      return { projects: [id] };
    case "matter":
      return { matter: id };
    case "channel":
      return { channels: [id] };
    default:
      return {};
  }
};

const matterBelongsToAbout = (
  matter: Pick<MatterNow, "people" | "primary" | "projects">,
  about: string
): boolean =>
  subjectsOf({
    channels: matter.primary.channel ? [matter.primary.channel] : [],
    people: matter.people,
    projects: matter.projects,
  }).has(about);

/**
 * When `line` is a live grant on a broader scope, returns the strictly narrower, still-standing refusal lines in
 * `live` that `decidingOf` keeps in force despite `line`. For a `matter:` refusal under a non-`all` grant, only
 * includes it when that matter actually belongs to `line.effect.about`. Pure given `matterOf`.
 */
export function standingRestraintsOf(
  line: OwnerInstruction,
  live: readonly OwnerInstruction[],
  matterOf: (
    id: string
  ) => Pick<MatterNow, "people" | "primary" | "projects"> | null | undefined = (
    id
  ) => readMatterById(id)
): StandingRestraint[] {
  const effect = line.effect;
  if (!effect) {
    return [];
  }
  const broad = narrowness(effect.about);
  if (broad === 0) {
    return [];
  }
  const pair = EFFECT_PAIRS.find(([grant]) => grant === effect.kind);
  if (!pair) {
    return [];
  }
  const restraintPairs =
    effect.kind === "direct"
      ? EFFECT_PAIRS.filter(
          ([grant]) => grant === "direct" || DIRECT_MEANS.has(grant)
        )
      : [pair];
  return live.flatMap((other): StandingRestraint[] => {
    if (other.id === line.id || !other.effect) {
      return [];
    }
    const matchedPair = restraintPairs.find(
      ([, refusal]) => refusal === other.effect?.kind
    );
    if (!matchedPair || narrowness(other.effect.about) >= broad) {
      return [];
    }
    if (other.effect.about.startsWith(MATTER_SCOPE) && effect.about !== "all") {
      const matter = matterOf(other.effect.about.slice(MATTER_SCOPE.length));
      if (!(matter && matterBelongsToAbout(matter, effect.about))) {
        return [];
      }
    }
    const onOther = instructionsOn(live, subjectOfAbout(other.effect.about));
    const [grant, refusal] = matchedPair;
    if (
      !decidingBetween(onOther, grant, refusal).some(
        (x) => x.id === other.id
      ) ||
      effectOf(onOther, grant, refusal) !== false
    ) {
      return [];
    }
    return [
      {
        about: other.effect.about,
        at: other.at,
        effect: other.effect.kind,
        id: other.id,
        scope: other.scope,
        text: other.text,
        ...(other.until !== undefined ? { until: other.until } : {}),
      },
    ];
  });
}

/**
 * What his `direct` ("Start work on new messages immediately", 7 Dec 2026; refined 24 Dec 2026: start immediately, let
 * Life judge when to notify) reads as where it holds over `no-direct`: its matters surface (`offer`, `high-impact`), and
 * its events wake their agent at once (`readIsDirect`, `matter-direct.ts`). Notifications still follow Life's normal
 * gate and push judgment unless an explicit `interrupt` holds. Never a send: a card's draft still waits for his answer.
 */
const DIRECT_MEANS: ReadonlySet<Effect> = new Set(["offer", "high-impact"]);

/** Whether his `direct` holds among `list` (one subject's), over `no-direct` (`effectOf`). Pure. */
export const isDirectOn = (list: readonly Ranked[]) =>
  effectOf(list, "direct", "no-direct") === true;

/** `list` with each deciding `direct` line read as `grant`, at its own time and subject, while `direct` holds. Pure. */
function withDirectOf<I extends Ranked>(
  list: readonly I[],
  grant: Effect
): readonly I[] {
  if (!isDirectOn(list)) {
    return list;
  }
  const deciding = new Set<Ranked>(decidingOf(list, ["direct"]));
  return list.map((i) =>
    deciding.has(i) && i.effect
      ? { ...i, effect: { ...i.effect, kind: grant } }
      : i
  );
}

/** Which model reads his standing instructions: the matter observer, an agent's turn, the main session, Life's first message, the top of a person's page. */
type StandingStep =
  | "observer"
  | "agent"
  | "main"
  | "first_message"
  | "person_now";

/** The one precedence, in words, as every deciding model reads it (code holds its effects to the same: `decidingOf`). */
const PRECEDENCE =
  "When two of them disagree on the same thing: a newer one beats an older one, a narrower scope beats a broader one, and {{owner}}'s refusal beats a grant.";

/** What each step does with them, one sentence. */
const USE: Record<StandingStep, string> = {
  agent:
    "Follow them in this work wherever their scope reaches it; each is {{owner}}'s own wish, not a suggestion.",
  first_message:
    "Follow them in what you bring up, what you leave out and how you say it; each is {{owner}}'s own wish, not a suggestion.",
  main: "Follow them in every answer and act wherever they apply. When {{owner}} changes a preference, amend the current wording with apply_owner_instruction (replaces, alsoReplaces for a consolidation). Preserve unrelated details and exceptions. Add only a genuinely new preference.",
  observer:
    "Weigh them when you judge what to open, keep, close and how far Life goes; each is {{owner}}'s own wish, not a suggestion.",
  person_now:
    "Follow them in what you put on this page, what you leave out and how you say it, wherever their scope reaches this person or organization; never write about them.",
};

/** One line in force as a model reads it: when, where (his scope words), current wording and what code also does. Pure. */
const standingLineOf = (i: OwnerInstruction, step: StandingStep) => {
  const until = i.until ? ` Until ${i.until}.` : "";
  const into = i.effect?.into
    ? ` into ${i.effect.into.name ?? i.effect.into.chat} (${i.effect.into.channel}:${i.effect.into.chat})`
    : "";
  const enforced = i.effect
    ? ` Code also enforces: ${EFFECT_LABELS[i.effect.kind]} (${i.effect.about}${into}) [${i.effect.kind}].`
    : "";
  // Only words hold it back in a session: the code effect only keeps it off his lock screen.
  const unsaid =
    step !== "observer" && i.effect?.kind === "sensitive"
      ? "Never bring this up yourself: "
      : "";
  return `- [${i.id}, ${i.at.slice(0, 10)}] Scope: ${i.scope}. ${unsaid}${i.text}${until}${enforced}`;
};

/** A page is only words: the lines that are words alone, and those on what to handle with care. An alert or a budget changes no page. */
const reachesPage = ({ effect }: OwnerInstruction) =>
  effect === undefined || effect.kind === "sensitive";

/**
 * His standing instructions as a deciding model reads them (`step`: the observer's payload `instructions`, an agent's
 * and the main session's `readInForce`): every line in force (a page's, only those that reach one: `reachesPage`), newest first, its scope in his words, with the
 * precedence in words, as data; `lines`, the same lines. No line: an empty block.
 */
export function standingInstructionsFor(
  ctx: { step: StandingStep },
  now = clock()
): { block: string; lines: OwnerInstruction[] } {
  const lines = instructionsNow(now)
    .filter((i) => ctx.step !== "person_now" || reachesPage(i))
    .toReversed();
  if (lines.length === 0) {
    return { block: "", lines };
  }
  const heading = [
    "{{owner}}'s standing instructions, newest first. Each scope is in {{owner}}'s words: judge where it reaches.",
    USE[ctx.step],
    PRECEDENCE,
  ]
    .join("\n")
    .replaceAll("{{owner}}", () => readOwnerName());
  const block = [
    heading,
    ...lines.map((i) => standingLineOf(i, ctx.step)),
  ].join("\n");
  return { block, lines };
}

/** These are ordinary instruction revisions. One named scope replaces one shipped default: a paragraph of the voice, or the approvals text. */
const PREFERENCES = [
  { key: "personality", title: "Personality", scope: "Life personality" },
  { key: "format", title: "Reply format", scope: "Life reply format" },
  { key: "approvals", title: "Approvals", scope: APPROVALS_SCOPE },
] as const;

export const isPreferenceScope = (scope: string) =>
  PREFERENCES.some((part) => part.scope === scope);

export function lifePreferencesOf(lines: readonly OwnerInstruction[]) {
  const defaults = [
    ...briefText("life-voice.v2").trim().split("\n\n"),
    briefText("approvals-preference.v1").trim(),
  ];
  return PREFERENCES.map((part, index) => {
    const defaultText = defaults[index];
    if (defaultText === undefined || defaultText === "") {
      throw new Error("Missing preference default");
    }
    const line = lines.find((i) => i.scope === part.scope && !i.effect);
    return {
      ...part,
      defaultText,
      current: line?.text ?? defaultText,
      ...(line && { line: line.id }),
    };
  });
}

/** Edited paragraphs already travel with their original scope and id in the standing block. */
export function lifeVoice(lines: readonly OwnerInstruction[]) {
  const remaining = lifePreferencesOf(lines).filter(
    (part) => part.line === undefined && part.scope !== APPROVALS_SCOPE
  );
  if (remaining.length === 0) return "";
  return [
    "Life's voice for answers and cards, subject to more specific instructions:",
    ...remaining.map((part) => part.defaultText),
  ].join("\n");
}

/** When to act and when to ask first, until his own wording replaces it: that one travels in the standing block. */
function approvalsDefault(lines: readonly OwnerInstruction[]) {
  const part = lifePreferencesOf(lines).find(
    (p) => p.scope === APPROVALS_SCOPE && p.line === undefined
  );
  return part ? approvalsBlockOf(part.defaultText) : "";
}

/**
 * What holds on every request a session makes (an agent's or the main session's), read fresh each time so it never
 * fades in a long session or at a compaction: Life's voice, the approvals default where the turn can act on it
 * (`mayAct`), his standing instructions (`standingInstructionsFor`), then,
 * for an agent, his interruption level (the main session's cards answer his ask: no level holds them).
 */
export const readInForce = (
  step: Exclude<
    StandingStep,
    "first_message" | "observer" | "person_now"
  > = "agent",
  now = clock(),
  mayAct = false
) => {
  const { block, lines } = standingInstructionsFor({ step }, now);
  return [
    lifeVoice(lines),
    mayAct ? approvalsDefault(lines) : "",
    block,
    step === "agent" ? interruptionLevelLine() : "",
  ]
    .filter(Boolean)
    .join("\n\n");
};
