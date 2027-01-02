import { DAY, iso } from "../../core/clock";
import { isAnswerWord } from "../../records/matter";
import type { MatterNow, RawRef } from "../../records/matter-event";
import {
  isAskedForMatter,
  isOneOfTheFour,
  matterIdOf,
  OWNER_STEP_KEY,
  sourcesOfMatter,
} from "../../records/matter-event";
import type { FreshRead } from "../matters/matter-support";
import { isRawReadOf, unsupportedOf } from "../matters/matter-support";
import type { MatterEventDraft } from "../matters/matter-writer";
import { isDerivedRefOf } from "../refs/refs";
import {
  isReplyMatterKeyOf,
  replyPeopleOf,
  replyRejectionOf,
} from "../replies/reply-matter";
import type {
  BuildContext,
  BuildOutcome,
  MutateAction,
  ObserverAction,
  ObserveRejection,
} from "./matter-observer-action-parts";
import {
  checkReopen,
  checkSources,
  defined,
  MAX_LOOK_MS,
  MINIMUM_LOOK_MS,
  MOST_REFS,
  NO_SUCH_INSTRUCTION,
  refsOfAction,
  reject,
  sameMatterOf,
  stepDraftsOf,
} from "./matter-observer-action-parts";
import type { ObserverReaders } from "./matter-observer-readers";
import type { ObserverReadResult } from "./matter-reread";
import {
  citeTurnsNear,
  citeUnitRefs,
  rereadCitedRefs,
  withoutLifeQuotesOn,
} from "./matter-reread";

export {
  type BuildContext,
  type BuildOutcome,
  NO_SUCH_INSTRUCTION,
  ObserverAction,
  type ObserveRejection,
  type RoundNotes,
} from "./matter-observer-action-parts";

// Action schemas, evidence checks, and `MatterEventDraft` builders for the v12 matter observer.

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
  if (
    sources.some((s) => existing.rejectedClosures?.includes(s.ref) === true)
  ) {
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
  const draft: MatterEventDraft =
    a.action === "closing"
      ? {
          at: ctx.at,
          by: "model",
          kind: "closing",
          matterId: a.id,
          refs: sources,
          ...defined({
            // He is asked only about what a miss costs him (the owner, 22 Dec 2026); the rest stays held.
            ask: isOneOfTheFour(existing.followedFor) ? a.ask : undefined,
            nextLook: a.nextLook,
          }),
        }
      : {
          at: ctx.at,
          by: "model",
          ending: a.ending,
          kind: "closed",
          matterId: a.id,
          refs: sources,
        };
  return {
    drafts: [draft],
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
  if (typeof replyRejection === "string" && replyRejection !== "") {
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
      ...(typeof a.body === "string" && a.body !== "" ? { body: a.body } : {}),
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
    const existingMatter =
      next.action === "revise" ? byId.get(next.id) : undefined;
    const existingRefs = new Set(
      next.action === "revise"
        ? existingMatter
          ? sourcesOfMatter(existingMatter).map((s) => s.ref)
          : nextRefs[0] !== undefined
            ? [nextRefs[0].ref]
            : []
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
