import { z } from "zod";

import { DAY, iso, MIN } from "../../core/clock";
import { isObject } from "../../core/settings";
import { isoDate, isoDateTime, PersonRef, slug } from "../../records/fields";
import { isAnswerWord, NextStep } from "../../records/matter";
import type { MatterNow } from "../../records/matter-event";
import {
  isAskedForMatter,
  isOneOfTheFour,
  MaterialChange,
  MatterDelivery,
  MatterEnding,
  MatterEvidence,
  MatterFollowedFor,
  MatterImpact,
  MatterStepKind,
  MatterWatch,
  matterIdOf,
  OWNER_STEP_KEY,
  RawRef,
  sourcesOfMatter,
} from "../../records/matter-event";
import { MatterId } from "../../wire/matter-id";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { isOwedByHim } from "../matters/matter-due";
import {
  isEligibleForMatterReview,
  isOpenMatter,
  stepOfRef,
} from "../matters/matter-events";
import type { FreshRead } from "../matters/matter-support";
import {
  isQuoteFound,
  isRawReadOf,
  unsupportedOf,
} from "../matters/matter-support";
import type { MatterEventDraft } from "../matters/matter-writer";
import { isDerivedRefOf } from "../refs/refs";
import {
  isSameOpeningOf,
  replyPeopleOf,
  replyRejectionOf,
  isReplyMatterKeyOf,
} from "../replies/reply-matter";
import type { ObserverReaders } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import {
  citeTurnsNear,
  MOST_QUOTE,
  citeUnitRefs,
  rereadCitedRefs,
  withoutLifeQuotesOn,
} from "./matter-reread";

// Action schemas, evidence checks, and `MatterEventDraft` builders for the v12 matter observer.

const MAX_CLOSING_LOOK_DAYS = 30;
const MAX_LOOK_MS: number = MAX_CLOSING_LOOK_DAYS * DAY;
const MINIMUM_LOOK_MINUTES = 15;
const MINIMUM_LOOK_MS: number = MINIMUM_LOOK_MINUTES * MIN;
const str = (max: number) => z.string().trim().min(1).max(max);
const goalStr = str(400).transform((s) => s.slice(0, 200));

const MOST_LINE = 200;
const cut = (v: unknown, most: number): unknown =>
  typeof v === "string" ? v.trim().slice(0, most) : v;

/**
 * Strips `waitsOn: null` on a `do` nextStep (`observer-null-waits-on`) and a `pays` that is not `true`, reads a step's
 * word for a wait as the next step's (`observer-wait-by-step-word`), and clamps long text.
 */
const ObserverNextStep = z.preprocess((val) => {
  if (!isObject(val)) {
    return val;
  }
  const obj =
    "pays" in val && val.pays !== true
      ? (({ pays: _, ...rest }) => rest)(val)
      : val;
  const cleaned =
    obj.waitsOn === null && obj.kind === "do"
      ? (({ waitsOn: _, ...rest }) => rest)(obj)
      : obj;
  return {
    ...cleaned,
    ...(cleaned.kind === "waiting_on_someone" && { kind: "wait_event" }),
    text: cut(cleaned.text, MOST_LINE),
  };
}, NextStep);

const cutField = (list: unknown, key: string, most: number): unknown =>
  Array.isArray(list)
    ? list.map((x: unknown) =>
        isObject(x) && key in x ? { ...x, [key]: cut(x[key], most) } : x
      )
    : list;

/**
 * An action whose only fault is its form, put right rather than refused: a refusal loses the matter. A long quote is
 * cut (its start is still verbatim), long step and watch lines too; `primary` on a `revise` (it never changes) and a
 * watch's `since` (code sets it) are dropped. Case `observer-long-quote-kept`.
 */
const withFormFixed = (raw: unknown): unknown => {
  if (!isObject(raw)) {
    return raw;
  }
  const { primary, ...rest } = raw;
  const { refs, sources, steps, watch } = raw;
  return {
    ...rest,
    ...(primary !== undefined && raw.action !== "revise" ? { primary } : {}),
    ...(refs === undefined
      ? {}
      : { refs: cutField(refs, "quote", MOST_QUOTE) }),
    ...(sources === undefined
      ? {}
      : { sources: cutField(sources, "quote", MOST_QUOTE) }),
    ...(steps === undefined
      ? {}
      : { steps: cutField(steps, "text", MOST_LINE) }),
    ...(isObject(watch) ? { watch: withWatchFixed(watch) } : {}),
  };
};

const withWatchFixed = ({
  since: _,
  ...watch
}: Record<string, unknown>): Record<string, unknown> =>
  "expects" in watch
    ? { ...watch, expects: cut(watch.expects, MOST_LINE) }
    : watch;

const ObserverStep = z.strictObject({
  due: isoDate.optional(),
  ending: MatterEnding.optional(),
  kind: MatterStepKind,
  ref: str(200),
  text: str(200).optional(),
});

const sharedFields = {
  areas: z.array(slug).max(8).optional(),
  benefit: str(240).nullable().optional(),
  body: str(20_000).optional(),
  deadline: isoDateTime.nullable().optional(),
  delayCost: str(240).nullable().optional(),
  delivery: MatterDelivery.optional(),
  evidence: MatterEvidence.optional(),
  followedFor: MatterFollowedFor.optional(),
  goal: goalStr.optional(),
  impact: MatterImpact.optional(),
  /** The standing instruction `followedFor: "instruction"` rests on: checked, never stored. */
  instruction: str(40).optional(),
  materialChange: MaterialChange.optional(),
  matterKey: str(120).optional(),
  nextLook: isoDateTime.nullable().optional(),
  nextStep: ObserverNextStep.optional(),
  people: z.array(PersonRef).max(20).optional(),
  projects: z.array(slug).max(8).optional(),
  steps: z.array(ObserverStep).max(20).optional(),
  title: str(160).optional(),
  unknowns: z.array(str(500)).max(8).optional(),
  watch: MatterWatch.nullable().optional(),
};

const MOST_REFS = 6;
const refsField = z.array(RawRef).min(1).max(MOST_REFS);
export const ObserverAction = z.preprocess(
  withFormFixed,
  z.discriminatedUnion("action", [
    z.strictObject({
      ...sharedFields,
      action: z.literal("open"),
      evidence: MatterEvidence,
      // `none` opens nothing; left out, the matter opens unjudged, so protected, rather than being lost.
      followedFor: MatterFollowedFor.exclude(["none"]).optional(),
      goal: goalStr,
      impact: MatterImpact,
      matterKey: str(120),
      primary: str(200).optional(),
      sources: refsField,
      title: str(160),
    }),
    z.strictObject({
      ...sharedFields,
      action: z.literal("revise"),
      id: MatterId,
      sources: refsField,
    }),
    z.strictObject({
      action: z.literal("closing"),
      ask: z.literal(true).optional(),
      id: MatterId,
      nextLook: isoDateTime.nullable().optional(),
      refs: refsField,
    }),
    z.strictObject({
      action: z.literal("close"),
      ending: MatterEnding,
      id: MatterId,
      refs: refsField,
    }),
    z.strictObject({
      ...sharedFields,
      action: z.literal("reopen"),
      id: MatterId,
      materialChange: z.enum(["condition_changed", "new_option"]),
      refs: refsField,
    }),
  ])
);
export type ObserverAction = z.infer<typeof ObserverAction>;
type MutateAction = Extract<
  ObserverAction,
  { action: "open" | "revise" | "reopen" }
>;

/** Why part of an answer was not taken; `parse`: an answer that failed or could not be read, so worth asking again. */
export interface ObserveRejection {
  /** What is wrong with its form, field by field (`invalid_schema`). */
  form?: string;
  id?: string;
  kind: "action" | "parse";
  missing?: string[];
  numbers?: string[];
  reason: string;
}
/** Refused: `instruction` as a reason, with no standing instruction shown in the run behind it. */
export const NO_SUCH_INSTRUCTION = "no_such_instruction";
export type RoundNotes = Map<string, { benefit?: string; delayCost?: string }>;

export interface BuildContext {
  at: string;
  byId: Map<string, MatterNow>;
  /** The standing instructions this run was shown; absent, none. */
  instructionIds?: ReadonlySet<string>;
  items: readonly MatterBatchItem[];
  /** The one matter the night's look is at; absent, no such look. */
  lookedId?: string;
  lookup: readonly MatterNow[];
  nowMs: number;
  policyHashOf: (
    m: Pick<
      MatterNow,
      "id" | "people" | "primary" | "projects" | "sources" | "watch"
    >
  ) => string;
  readInRun: ReadonlyMap<string, FreshRead>;
  roundNotes: RoundNotes;
}

export type BuildOutcome =
  | { drafts: MatterEventDraft[]; matterId: string }
  | { rejection: ObserveRejection };

const refsOfAction = (a: ObserverAction): RawRef[] =>
  "sources" in a ? a.sources : a.refs;
const defined = <T extends Record<string, unknown>>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
const reject = (
  reason: string,
  id?: string,
  extra?: Partial<ObserveRejection>
): { rejection: ObserveRejection } => ({
  rejection: { ...(id ? { id } : {}), ...extra, kind: "action", reason },
});

function checkSources(
  existing: MatterNow | undefined,
  given: readonly RawRef[],
  readInRun: ReadonlyMap<string, FreshRead>,
  requireFresh: boolean
) {
  const stored = new Map(
    (existing ? sourcesOfMatter(existing) : []).map((s) => [s.ref, s])
  );
  const sources: RawRef[] = [];
  const unread: string[] = [];
  for (const s of given) {
    const read = readInRun.get(s.ref);
    const kept = stored.get(s.ref);
    if (!requireFresh && kept && !read) {
      sources.push(kept);
    } else if (
      !read ||
      (read.record !== "raw" &&
        read.record !== "derived" &&
        !(s.quote && isQuoteFound(s.quote, read)))
    ) {
      unread.push(s.ref);
    } else {
      sources.push(s);
    }
  }
  return { sources, unread };
}

const sameMatterOf = (
  key: string,
  primaryRef: string,
  matters: Iterable<MatterNow>
) =>
  [...matters]
    .filter((m) => isSameOpeningOf(m, key, primaryRef, isOpenMatter(m)))
    .toSorted(
      (a, b) =>
        Number(isOpenMatter(b)) - Number(isOpenMatter(a)) ||
        b.lastEventAt.localeCompare(a.lastEventAt)
    )[0];

function stepDraftsOf(
  matterId: string,
  existing: MatterNow | undefined,
  steps: readonly z.infer<typeof ObserverStep>[] | undefined,
  sources: readonly RawRef[],
  at: string,
  goal: string
): MatterEventDraft[] {
  const out: MatterEventDraft[] = [];
  for (const s of steps ?? []) {
    const found = existing ? stepOfRef(existing, s.ref) : undefined;
    if (s.ending) {
      if (found && !found.ending) {
        out.push({
          at,
          by: "model",
          ending: s.ending,
          kind: "step_ended",
          matterId,
          refs: sources.slice(0, 6),
          step: found.id,
        });
      }
      continue;
    }
    if (found) {
      continue;
    }
    const matched = sources.find((r) => r.ref === s.ref);
    out.push({
      at,
      by: "model",
      ...(s.due ? { due: s.due } : {}),
      kind: "step",
      matterId,
      owes: isOwedByHim(s.kind) ? "owner" : "life",
      refs: [
        matched ?? { at, ref: s.ref },
        ...sources.filter((r) => r.ref !== s.ref),
      ].slice(0, 6),
      stepKind: s.kind,
      text: s.text ?? goal.slice(0, 200),
    });
  }
  return out;
}

function checkReopen(
  a: MutateAction,
  existing: MatterNow | undefined,
  sources: readonly RawRef[]
) {
  if (a.action === "open") {
    return existing && !isEligibleForMatterReview(existing)
      ? reject("reopen_guard", existing.id)
      : undefined;
  }
  if (a.action !== "reopen" || !existing) {
    return;
  }
  if (isEligibleForMatterReview(existing)) {
    return reject("already_open", existing.id);
  }
  const closedAt = Date.parse(existing.closed?.at ?? existing.lastEventAt);
  if (!sources.some((s) => Date.parse(s.at) > closedAt)) {
    return reject("no_newer_source", existing.id);
  }
  return existing.closed?.ending === "done" &&
    a.materialChange !== "condition_changed"
    ? reject("reopen_guard", existing.id)
    : undefined;
}

function buildCloseOrClosing(
  a: Extract<ObserverAction, { action: "close" | "closing" }>,
  ctx: BuildContext
): BuildOutcome {
  const existing = ctx.byId.get(a.id);
  if (!existing) {
    return reject("not_found", a.id);
  }
  const { sources, unread } = checkSources(
    existing,
    a.refs,
    ctx.readInRun,
    true
  );
  if (unread.length > 0) {
    return reject("unverified_sources", a.id, { missing: unread });
  }
  const bad = unsupportedOf(sources, ctx.readInRun);
  if (bad) {
    return reject(bad.reason, a.id, bad);
  }
  if (sources.some((s) => existing.rejectedClosures?.includes(s.ref))) {
    return reject("rejected_closure", a.id);
  }
  const needsNewLine = a.action === "closing" || a.ending === "done";
  if (
    needsNewLine &&
    sources.every(
      (s) =>
        s.ref === existing.primary.ref ||
        !isRawReadOf(s.ref, ctx.readInRun.get(s.ref))
    )
  ) {
    return reject("raising_line_only", a.id);
  }
  if (
    a.action === "closing" &&
    typeof a.nextLook === "string" &&
    Date.parse(a.nextLook) - ctx.nowMs > MAX_LOOK_MS
  ) {
    return reject("next_look_too_far", a.id);
  }
  return {
    drafts: [
      {
        ...(a.action === "closing"
          ? defined({
              // He is asked only about what a miss costs him (the owner, 22 Dec 2026); the rest stays held.
              ask: isOneOfTheFour(existing.followedFor) ? a.ask : undefined,
              kind: "closing",
              nextLook: a.nextLook,
            })
          : { ending: a.ending, kind: "closed" }),
        at: ctx.at,
        by: "model",
        matterId: a.id,
        refs: sources,
      } as MatterEventDraft,
    ],
    matterId: a.id,
  };
}

const existingOf = (a: MutateAction, ctx: BuildContext) =>
  a.action === "open"
    ? sameMatterOf(a.matterKey, a.primary ?? a.sources[0]?.ref ?? "", [
        ...ctx.byId.values(),
        ...ctx.lookup,
      ])
    : ctx.byId.get(a.id);

/** Restores the observer's timing bounds without overriding his active snooze. */
const nextLookOf = (
  a: MutateAction,
  existing: MatterNow | undefined,
  now: number
): { nextLook?: string | null } | { rejection: ObserveRejection } => {
  const { deadline, id, nextLook, snoozedUntil }: Partial<MatterNow> =
    existing ?? {};
  const deadlineMs = Date.parse(
    (a.deadline === undefined ? deadline : a.deadline) ?? ""
  );
  if (typeof a.deadline === "string" && deadlineMs <= now) {
    return reject("deadline_passed", id);
  }
  const requested =
    typeof a.nextLook === "string" ? Date.parse(a.nextLook) : undefined;
  if (
    requested !== undefined &&
    (requested <= now || requested > now + MAX_LOOK_MS)
  ) {
    return reject("next_check_out_of_range", id);
  }
  if (typeof snoozedUntil === "string" && Date.parse(snoozedUntil) > now) {
    return { nextLook: snoozedUntil };
  }
  return {
    nextLook:
      requested !== undefined ||
      (deadlineMs - DAY > now + MINIMUM_LOOK_MS &&
        (a.deadline !== undefined ||
          a.nextLook !== undefined ||
          typeof nextLook !== "string"))
        ? iso(
            Math.min(
              deadlineMs > now ? deadlineMs : Number.POSITIVE_INFINITY,
              now + MAX_LOOK_MS,
              Math.max(now + MINIMUM_LOOK_MS, requested ?? deadlineMs - DAY)
            )
          )
        : a.nextLook,
  };
};

const hasAnswerWordTitleOrGoal = (a: MutateAction): boolean =>
  (a.title !== undefined && isAnswerWord(a.title)) ||
  (a.goal !== undefined && isAnswerWord(a.goal));

const nextMutateFieldsOf = (a: MutateAction, existing?: MatterNow) => ({
  goal: a.goal ?? existing?.goal,
  nextStep: a.nextStep ?? existing?.nextStep,
  steps: a.steps,
  title: a.title ?? existing?.title,
  unknowns: a.unknowns,
  watch: a.watch ?? existing?.watch,
});

function validateMutateAction(
  a: MutateAction,
  ctx: BuildContext
):
  | { existing?: MatterNow; nextLook?: string | null; sources: RawRef[] }
  | { rejection: ObserveRejection } {
  const existing = existingOf(a, ctx);
  if (a.action !== "open" && !existing) {
    return reject("unknown_id", a.id);
  }
  const { sources, unread } = checkSources(
    existing,
    refsOfAction(a),
    ctx.readInRun,
    a.action === "reopen"
  );
  if (unread.length > 0) {
    return reject("unverified_sources", existing?.id, { missing: unread });
  }
  if (hasAnswerWordTitleOrGoal(a)) {
    return reject("answer_word_title", existing?.id);
  }
  const replyRejection = replyRejectionOf(a, existing, sources, ctx.items);
  if (replyRejection) {
    return reject(replyRejection, existing?.id);
  }
  const bad = unsupportedOf(sources, ctx.readInRun, {
    at: ctx.at,
    existing,
    next: nextMutateFieldsOf(a, existing),
  });
  return bad
    ? reject(bad.reason, existing?.id, bad)
    : (checkReopen(a, existing, sources) ?? {
        existing,
        ...nextLookOf(a, existing, ctx.nowMs),
        sources,
      });
}

function buildMutateDrafts(
  a: MutateAction,
  existing: MatterNow | undefined,
  matterId: string,
  primary: RawRef,
  people: string[],
  projects: string[],
  policyHash: string,
  sources: RawRef[],
  at: string
): MatterEventDraft[] {
  const drafts: MatterEventDraft[] = [];
  const base = { at, by: "model" as const, matterId };
  const timing = defined({
    deadline: a.deadline,
    delivery: a.delivery,
    materialChange: a.materialChange,
    nextLook: a.nextLook,
  });
  const extra = defined({
    areas: a.areas,
    nextStep: a.nextStep,
    unknowns: a.unknowns,
  });
  const goal = a.goal ?? existing?.goal ?? "";
  // Never lowered from one of the four: left out, so the rest of the reading isn't refused with it.
  const followedFor =
    isOneOfTheFour(existing?.followedFor) && !isOneOfTheFour(a.followedFor)
      ? undefined
      : a.followedFor;
  if (a.action === "open" && !existing) {
    drafts.push({
      ...timing,
      ...base,
      ...(a.body ? { body: a.body } : {}),
      evidence: a.evidence,
      ...(a.followedFor && { followedFor: a.followedFor }),
      goal: a.goal,
      impact: a.impact,
      kind: "opened",
      matterKey: a.matterKey,
      origin: "inferred",
      people,
      policyHash,
      primary,
      projects,
      title: a.title,
    });
    if (sources.length > 1 || Object.keys(extra).length > 0) {
      drafts.push({
        ...extra,
        ...base,
        kind: "revised",
        refs: sources,
      });
    }
  } else {
    if (a.action === "reopen") {
      drafts.push({
        ...base,
        kind: "reopened",
        refs: sources,
      });
    }
    drafts.push({
      ...extra,
      ...timing,
      ...defined({
        body: a.body,
        evidence: a.evidence,
        followedFor,
        goal: a.goal,
        impact: a.impact,
        // Its key says who opened it, and so whether it may be judged.
        matterKey:
          existing?.matterKey?.startsWith(OWNER_STEP_KEY) === true
            ? undefined
            : a.matterKey,
        title: a.title,
      }),
      ...base,
      kind: "revised",
      policyHash,
      refs: sources,
    });
  }
  drafts.push(...stepDraftsOf(matterId, existing, a.steps, sources, at, goal));
  if (a.watch !== undefined) {
    drafts.push({ at, by: "model", kind: "watch", matterId, watch: a.watch });
  }
  return drafts;
}

/**
 * Whether the reason `a` gives would lift the protection of `existing` on what `items` show. What he asked for
 * (`isAskedForMatter`) keeps it whoever looks. Else only a look at the matter
 * itself (`lookedId`) may judge it `none`; one not judged yet becomes `instruction` only on a line of his own among the
 * items, which `a` cites (never on an episode, Life's own account).
 */
const isLiftingProtection = (
  a: MutateAction,
  existing: MatterNow | undefined,
  sources: readonly RawRef[],
  { items, lookedId }: Pick<BuildContext, "items" | "lookedId">
): boolean => {
  if (a.followedFor === undefined || isOneOfTheFour(a.followedFor)) {
    return false;
  }
  if (existing && isAskedForMatter(existing)) {
    return true;
  }
  if (a.followedFor === "none") {
    return lookedId === undefined || existing?.id !== lookedId;
  }
  if (items.length === 0) {
    return false;
  }
  return (
    existing !== undefined &&
    existing.followedFor === undefined &&
    !items.some(
      (i) =>
        i.sender === undefined &&
        !isDerivedRefOf(i.ref) &&
        sources.some((s) => s.ref === i.ref)
    )
  );
};

/** Whether `a` would newly store `instruction` on a matter that is no reply owed, naming no instruction shown in this run. */
export const isInstructionUnfounded = (
  a: MutateAction,
  existing: MatterNow | undefined,
  ctx: Pick<BuildContext, "instructionIds" | "items" | "lookedId">
): boolean =>
  a.followedFor === "instruction" &&
  existing?.followedFor !== "instruction" &&
  !isOneOfTheFour(existing?.followedFor) &&
  !isLiftingProtection(a, existing, refsOfAction(a), ctx) &&
  !isReplyMatterKeyOf(a.matterKey ?? existing?.matterKey) &&
  ctx.instructionIds?.has(a.instruction ?? "") !== true;

function primarySourceOf(
  a: MutateAction,
  existing: MatterNow | undefined,
  sources: readonly RawRef[]
): RawRef {
  const primaryRef = a.action === "open" ? a.primary : undefined;
  const primary =
    existing?.primary ??
    sources.find((s) => s.ref === primaryRef) ??
    sources[0];
  if (!primary) {
    throw new Error("matter action has no primary source");
  }
  return primary;
}

function watchNowOf(
  a: MutateAction,
  existing: MatterNow | undefined,
  at: string
) {
  if (a.watch === undefined) {
    return existing?.watch;
  }
  return a.watch ? { ...a.watch, since: at } : undefined;
}

function targetOf(
  a: MutateAction,
  existing: MatterNow | undefined,
  sources: readonly RawRef[],
  { at, items }: Pick<BuildContext, "at" | "items">
) {
  const primary = primarySourceOf(a, existing, sources);
  const matterKey = a.matterKey ?? existing?.matterKey;
  const inferredPeople = replyPeopleOf(matterKey, existing, sources, items);
  return {
    matterId:
      existing?.id ?? matterIdOf(a.matterKey ?? primary.ref, primary.ref),
    people: inferredPeople ?? a.people ?? existing?.people ?? [],
    primary,
    projects: a.projects ?? existing?.projects ?? [],
    watchNow: watchNowOf(a, existing, at),
  };
}

export function buildObserverAction(
  a: ObserverAction,
  ctx: BuildContext
): BuildOutcome {
  if (a.action === "close" || a.action === "closing") {
    return buildCloseOrClosing(a, ctx);
  }
  const target = existingOf(a, ctx);
  if (isInstructionUnfounded(a, target, ctx)) {
    return reject(NO_SUCH_INSTRUCTION, target?.id);
  }
  const valid = validateMutateAction(a, ctx);
  if ("rejection" in valid) {
    return valid;
  }
  const { existing, sources } = valid;
  const { matterId, people, primary, projects, watchNow } = targetOf(
    a,
    existing,
    sources,
    ctx
  );
  const policyHash = ctx.policyHashOf({
    id: matterId,
    people,
    primary,
    projects,
    sources,
    watch: watchNow,
  });
  const drafts = buildMutateDrafts(
    {
      ...a,
      nextLook: valid.nextLook,
      ...(isLiftingProtection(a, existing, sources, ctx) && {
        followedFor: undefined,
      }),
    },
    existing,
    matterId,
    primary,
    people,
    projects,
    policyHash,
    sources,
    ctx.at
  );
  const hasCarrier =
    Boolean(watchNow) ||
    Boolean(existing?.steps.some((s) => !s.ending && s.owes === "owner")) ||
    drafts.some((d) => d.kind === "step" && d.owes === "owner");
  if (!hasCarrier) {
    return reject("missing_carrier", matterId);
  }
  if (a.benefit !== undefined || a.delayCost !== undefined) {
    ctx.roundNotes.set(
      matterId,
      defined({
        benefit: a.benefit ?? undefined,
        delayCost: a.delayCost ?? undefined,
      })
    );
  }
  return { drafts, matterId };
}

/** Resolves unit citations, re-reads unverified cited sources, points a quote at the turns that hold it, and strips Life-only summary quotes. */
export async function rewriteActionRefs(
  actions: readonly ObserverAction[],
  byId: ReadonlyMap<string, MatterNow>,
  reads: readonly ObserverReadResult[],
  readers: ObserverReaders,
  readInRun: Map<string, FreshRead>
): Promise<ObserverAction[]> {
  const cited: ObserverAction[] = [];
  const storedRefs = new Set<string>();
  const toReread: RawRef[] = [];
  for (const a of actions) {
    const rawRefs = refsOfAction(a);
    const nextRefs = await citeUnitRefs(
      rawRefs,
      reads,
      readers.unit,
      readInRun
    );
    const primaryRef = a.action === "open" ? a.primary : undefined;
    const idx = rawRefs.findIndex(
      (x, j) => nextRefs[j] !== x && x.ref === primaryRef
    );
    const next =
      "sources" in a
        ? {
            ...a,
            sources: nextRefs,
            ...(idx !== -1 && a.action === "open"
              ? { primary: nextRefs[idx]?.ref }
              : {}),
          }
        : { ...a, refs: nextRefs };
    cited.push(next);
    const existingRefs = new Set(
      next.action === "revise"
        ? sourcesOfMatter(
            byId.get(next.id) ?? ({ primary: nextRefs[0] } as MatterNow)
          ).map((s) => s.ref)
        : []
    );
    for (const s of nextRefs) {
      if (next.action === "revise" && existingRefs.has(s.ref)) {
        storedRefs.add(s.ref);
      } else {
        toReread.push(s);
      }
    }
  }
  await rereadCitedRefs(toReread, storedRefs, readInRun, readers.source);
  return await Promise.all(
    cited.map(async (a) => {
      const given = refsOfAction(a);
      const held = await citeTurnsNear(
        given,
        storedRefs,
        readInRun,
        readers.turnsNear,
        MOST_REFS
      );
      const clean = withoutLifeQuotesOn(held.flat(), readInRun);
      if (!("sources" in a)) {
        return { ...a, refs: clean };
      }
      const primary =
        a.action === "open"
          ? held[given.findIndex((s) => s.ref === a.primary)]?.[0]?.ref
          : undefined;
      return {
        ...a,
        sources: clean,
        ...(primary === undefined ? {} : { primary }),
      };
    })
  );
}
