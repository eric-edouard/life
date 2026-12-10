import { z } from "zod";
import { DAY } from "../../core/clock";
import { isoDate, isoDateTime, PersonRef, slug } from "../../records/fields";
import { MatterId, NextStep } from "../../records/matter";
import {
  MaterialChange,
  MatterDelivery,
  MatterEnding,
  MatterEvidence,
  MatterImpact,
  type MatterNow,
  MatterStepKind,
  MatterWatch,
  matterIdOf,
  matterKeyOf,
  RawRef,
  sourcesOfMatter,
} from "../../records/matter-event";
import { isActiveMatter, type MatterBatchItem } from "./matter-candidates";
import {
  isOpenMatter,
  type MatterEventDraft,
  stepOfRef,
} from "./matter-events";
import type { ObserverReaders } from "./matter-observer-readers";
import {
  citeUnitRefs,
  type ObserverReadResult,
  rereadCitedRefs,
  withoutLifeQuotesOn,
} from "./matter-reread";
import { isOwedByHim } from "./matter-steps";
import {
  type FreshRead,
  isQuoteFound,
  isRawReadOf,
  unsupportedOf,
} from "./matter-support";

// Action schemas, evidence checks, and `MatterEventDraft` builders for the v12 matter observer.

const MAX_CLOSING_LOOK_DAYS = 30;

/** Strips `waitsOn: null` on a `do` nextStep (`observer-null-waits-on`). */
const ObserverNextStep = z.preprocess((val) => {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if (obj.waitsOn === null && obj.kind === "do") {
      const { waitsOn: _, ...rest } = obj;
      return rest;
    }
    if (typeof obj.text === "string" && obj.text.length > 200) {
      return { ...obj, text: obj.text.slice(0, 200) };
    }
  }
  return val;
}, NextStep);

const ObserverStep = z
  .object({
    due: isoDate.optional(),
    ending: MatterEnding.optional(),
    kind: MatterStepKind,
    ref: z.string().trim().min(1).max(200),
    text: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const sharedFields = {
  areas: z.array(slug).max(8).optional(),
  benefit: z.string().trim().min(1).max(240).nullable().optional(),
  deadline: isoDateTime.nullable().optional(),
  delayCost: z.string().trim().min(1).max(240).nullable().optional(),
  delivery: MatterDelivery.optional(),
  evidence: MatterEvidence.optional(),
  goal: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .transform((s) => s.slice(0, 200))
    .optional(),
  impact: MatterImpact.optional(),
  materialChange: MaterialChange.optional(),
  matterKey: z.string().trim().min(1).max(120).optional(),
  nextLook: isoDateTime.nullable().optional(),
  nextStep: ObserverNextStep.optional(),
  people: z.array(PersonRef).max(20).optional(),
  projects: z.array(slug).max(8).optional(),
  steps: z.array(ObserverStep).max(20).optional(),
  title: z.string().trim().min(1).max(160).optional(),
  unknowns: z.array(z.string().trim().min(1).max(500)).max(8).optional(),
  watch: MatterWatch.nullable().optional(),
};

const refsField = z.array(RawRef).min(1).max(6);
export const ObserverAction = z.discriminatedUnion("action", [
  z
    .object({
      ...sharedFields,
      action: z.literal("open"),
      evidence: MatterEvidence,
      goal: z
        .string()
        .trim()
        .min(1)
        .max(400)
        .transform((s) => s.slice(0, 200)),
      impact: MatterImpact,
      matterKey: z.string().trim().min(1).max(120),
      primary: z.string().trim().min(1).max(200).optional(),
      sources: refsField,
      title: z.string().trim().min(1).max(160),
    })
    .strict(),
  z
    .object({
      ...sharedFields,
      action: z.literal("revise"),
      id: MatterId,
      sources: refsField,
    })
    .strict(),
  z
    .object({
      action: z.literal("closing"),
      ask: z.literal(true).optional(),
      id: MatterId,
      nextLook: isoDateTime.nullable().optional(),
      refs: refsField,
    })
    .strict(),
  z
    .object({
      action: z.literal("close"),
      ending: MatterEnding,
      id: MatterId,
      refs: refsField,
    })
    .strict(),
  z
    .object({
      ...sharedFields,
      action: z.literal("reopen"),
      id: MatterId,
      materialChange: z.enum(["condition_changed", "new_option"]),
      refs: refsField,
    })
    .strict(),
]);
export type ObserverAction = z.infer<typeof ObserverAction>;

export interface ObserveRejection {
  id?: string;
  kind: "action" | "parse";
  missing?: string[];
  numbers?: string[];
  reason: string;
}
export type RoundNotes = Map<string, { benefit?: string; delayCost?: string }>;

export interface BuildContext {
  at: string;
  byId: Map<string, MatterNow>;
  items: readonly MatterBatchItem[];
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

const keyOf = (s: string) => s.trim().toLowerCase();
const refsOfAction = (a: ObserverAction): RawRef[] =>
  "sources" in a ? a.sources : a.refs;
const defined = <T extends Record<string, unknown>>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

function checkSources(
  existing: MatterNow | undefined,
  given: readonly RawRef[],
  readInRun: ReadonlyMap<string, FreshRead>,
  requireFresh: boolean
) {
  const stored = new Map(
    (existing ? sourcesOfMatter(existing) : []).map((s) => [s.ref, s])
  );
  const unread: string[] = [];
  const sources: RawRef[] = [];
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
    .filter(
      (m) =>
        keyOf(matterKeyOf(m)) === keyOf(key) && m.primary.ref === primaryRef
    )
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

function hasReplyChatViolation(
  watch: MatterWatch | null | undefined,
  sources: readonly RawRef[],
  items: readonly MatterBatchItem[],
  existing: MatterNow | undefined
) {
  if (!watch) {
    return false;
  }
  const cited = new Set(
    items.filter((i) => sources.some((s) => s.ref === i.ref)).map((i) => i.chat)
  );
  const prior = existing?.watch?.triggers.map((e) => e.chat) ?? [];
  return watch.triggers.some(
    (e) => e.from_me && e.chat && !cited.has(e.chat) && !prior.includes(e.chat)
  );
}

function resolveWatchNow(
  watch: MatterWatch | null | undefined,
  existing: MatterNow | undefined,
  at: string
) {
  if (watch === undefined) {
    return existing?.watch;
  }
  return watch ? { ...watch, since: at } : undefined;
}

function checkReopen(
  a: Extract<ObserverAction, { action: "open" | "revise" | "reopen" }>,
  existing: MatterNow | undefined,
  sources: readonly RawRef[]
): ObserveRejection | undefined {
  if (a.action === "reopen") {
    const prev = existing as MatterNow;
    if (isActiveMatter(prev)) {
      return { id: prev.id, kind: "action", reason: "already_open" };
    }
    const closedAt = Date.parse(prev.closed?.at ?? prev.lastEventAt);
    if (!sources.some((s) => Date.parse(s.at) > closedAt)) {
      return { id: prev.id, kind: "action", reason: "no_newer_source" };
    }
    if (
      prev.closed?.ending === "done" &&
      a.materialChange !== "condition_changed"
    ) {
      return { id: prev.id, kind: "action", reason: "reopen_guard" };
    }
  }
  if (a.action === "open" && existing && !isActiveMatter(existing)) {
    return { id: existing.id, kind: "action", reason: "reopen_guard" };
  }
  return undefined;
}

function buildCloseOrClosing(
  a: Extract<ObserverAction, { action: "close" | "closing" }>,
  ctx: BuildContext
): BuildOutcome {
  const existing = ctx.byId.get(a.id);
  if (!existing) {
    return { rejection: { id: a.id, kind: "action", reason: "not_found" } };
  }
  const checked = checkSources(existing, a.refs, ctx.readInRun, true);
  if (checked.unread.length > 0) {
    return {
      rejection: {
        id: a.id,
        kind: "action",
        missing: checked.unread,
        reason: "unverified_sources",
      },
    };
  }
  const bad = unsupportedOf(checked.sources, ctx.readInRun);
  if (bad) {
    return { rejection: { id: a.id, kind: "action", ...bad } };
  }
  if (checked.sources.some((s) => existing.rejectedClosures?.includes(s.ref))) {
    return {
      rejection: { id: a.id, kind: "action", reason: "rejected_closure" },
    };
  }
  const needsNewLine = a.action === "closing" || a.ending === "done";
  if (
    needsNewLine &&
    checked.sources.every(
      (s) =>
        s.ref === existing.primary.ref ||
        !isRawReadOf(s.ref, ctx.readInRun.get(s.ref))
    )
  ) {
    return {
      rejection: { id: a.id, kind: "action", reason: "raising_line_only" },
    };
  }
  if (a.action === "closing") {
    if (
      a.nextLook &&
      Date.parse(a.nextLook) - ctx.nowMs > MAX_CLOSING_LOOK_DAYS * DAY
    ) {
      return {
        rejection: { id: a.id, kind: "action", reason: "next_look_too_far" },
      };
    }
    return {
      drafts: [
        {
          ...defined({ ask: a.ask, nextLook: a.nextLook }),
          at: ctx.at,
          by: "model",
          kind: "closing",
          matterId: a.id,
          refs: checked.sources,
        } as MatterEventDraft,
      ],
      matterId: a.id,
    };
  }
  return {
    drafts: [
      {
        at: ctx.at,
        by: "model",
        ending: a.ending,
        kind: "closed",
        matterId: a.id,
        refs: checked.sources,
      },
    ],
    matterId: a.id,
  };
}

function resolveExistingOf(
  a: Extract<ObserverAction, { action: "open" | "revise" | "reopen" }>,
  givenRefs: readonly RawRef[],
  ctx: BuildContext
) {
  if (a.action !== "open") {
    return ctx.byId.get(a.id);
  }
  return sameMatterOf(a.matterKey, a.primary ?? givenRefs[0]?.ref ?? "", [
    ...ctx.byId.values(),
    ...ctx.lookup,
  ]);
}

function nextWrittenOf(
  a: Extract<ObserverAction, { action: "open" | "revise" | "reopen" }>,
  existing: MatterNow | undefined
) {
  return {
    goal: a.goal ?? existing?.goal,
    nextStep: a.nextStep ?? existing?.nextStep,
    steps: a.steps,
    title: a.title ?? existing?.title,
    unknowns: a.unknowns,
    watch: a.watch ?? existing?.watch,
  };
}

function validateMutateAction(
  a: Extract<ObserverAction, { action: "open" | "revise" | "reopen" }>,
  ctx: BuildContext
):
  | { existing?: MatterNow; sources: RawRef[] }
  | { rejection: ObserveRejection } {
  const givenRefs = refsOfAction(a);
  const existing = resolveExistingOf(a, givenRefs, ctx);
  if (a.action !== "open" && !existing) {
    return { rejection: { id: a.id, kind: "action", reason: "unknown_id" } };
  }
  const checked = checkSources(
    existing,
    givenRefs,
    ctx.readInRun,
    a.action === "reopen"
  );
  if (checked.unread.length > 0) {
    return {
      rejection: {
        id: existing?.id,
        kind: "action",
        missing: checked.unread,
        reason: "unverified_sources",
      },
    };
  }
  if (hasReplyChatViolation(a.watch, checked.sources, ctx.items, existing)) {
    return {
      rejection: { kind: "action", reason: "reply_chat_not_in_source" },
    };
  }
  const bad = unsupportedOf(checked.sources, ctx.readInRun, {
    at: ctx.at,
    existing,
    next: nextWrittenOf(a, existing),
  });
  if (bad) {
    return { rejection: { id: existing?.id, kind: "action", ...bad } };
  }
  const reopenErr = checkReopen(a, existing, checked.sources);
  return reopenErr
    ? { rejection: reopenErr }
    : { existing, sources: checked.sources };
}

function buildMutateDrafts(
  a: Extract<ObserverAction, { action: "open" | "revise" | "reopen" }>,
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
  const goal = a.goal ?? existing?.goal ?? a.title ?? "";
  if (!existing && a.action === "open") {
    drafts.push({
      ...defined({
        deadline: a.deadline,
        delivery: a.delivery,
        materialChange: a.materialChange,
        nextLook: a.nextLook,
      }),
      at,
      by: "model",
      evidence: a.evidence,
      goal: a.goal,
      impact: a.impact,
      kind: "opened",
      matterId,
      matterKey: a.matterKey,
      origin: "inferred",
      people,
      policyHash,
      primary,
      projects,
      title: a.title,
    } as MatterEventDraft);
    if (
      sources.length > 1 ||
      a.nextStep ||
      a.areas?.length ||
      a.unknowns?.length
    ) {
      drafts.push({
        ...defined({
          areas: a.areas,
          nextStep: a.nextStep,
          unknowns: a.unknowns,
        }),
        at,
        by: "model",
        kind: "revised",
        matterId,
        refs: sources,
      } as MatterEventDraft);
    }
  } else {
    if (a.action === "reopen") {
      drafts.push({
        at,
        by: "model",
        kind: "reopened",
        matterId,
        refs: sources,
      });
    }
    drafts.push({
      ...defined({
        areas: a.areas,
        deadline: a.deadline,
        delivery: a.delivery,
        evidence: a.evidence,
        impact: a.impact,
        materialChange: a.materialChange,
        matterKey: a.matterKey,
        nextLook: a.nextLook,
        nextStep: a.nextStep,
        title: a.title,
        unknowns: a.unknowns,
      }),
      at,
      by: "model",
      kind: "revised",
      matterId,
      policyHash,
      refs: sources,
    } as MatterEventDraft);
  }
  drafts.push(...stepDraftsOf(matterId, existing, a.steps, sources, at, goal));
  if (a.watch !== undefined) {
    drafts.push({ at, by: "model", kind: "watch", matterId, watch: a.watch });
  }
  return drafts;
}

function resolveIdentityOf(
  a: Extract<ObserverAction, { action: "open" | "revise" | "reopen" }>,
  existing: MatterNow | undefined,
  sources: readonly RawRef[]
) {
  const primaryRef = a.action === "open" ? a.primary : undefined;
  const primary =
    existing?.primary ??
    sources.find((s) => s.ref === primaryRef) ??
    (sources[0] as RawRef);
  const matterId =
    existing?.id ?? matterIdOf(a.matterKey ?? primary.ref, primary.ref);
  return {
    matterId,
    people: a.people ?? existing?.people ?? [],
    primary,
    projects: a.projects ?? existing?.projects ?? [],
  };
}

function isCarriedDraft(
  watchNow: (MatterWatch & { since: string }) | undefined,
  existing: MatterNow | undefined,
  drafts: readonly MatterEventDraft[]
) {
  if (watchNow) {
    return true;
  }
  return (
    Boolean(existing?.steps.some((s) => !s.ending && s.owes === "owner")) ||
    drafts.some((d) => d.kind === "step" && d.owes === "owner")
  );
}

/** Validates one observer action and builds its candidate `MatterEventDraft[]`. */
export function buildObserverAction(
  a: ObserverAction,
  ctx: BuildContext
): BuildOutcome {
  if (a.action === "close" || a.action === "closing") {
    return buildCloseOrClosing(a, ctx);
  }
  const valid = validateMutateAction(a, ctx);
  if ("rejection" in valid) {
    return valid;
  }
  const { existing, sources } = valid;
  const { matterId, people, primary, projects } = resolveIdentityOf(
    a,
    existing,
    sources
  );
  const watchNow = resolveWatchNow(a.watch, existing, ctx.at);
  const policyHash = ctx.policyHashOf({
    id: matterId,
    people,
    primary,
    projects,
    sources,
    watch: watchNow,
  });
  const drafts = buildMutateDrafts(
    a,
    existing,
    matterId,
    primary,
    people,
    projects,
    policyHash,
    sources,
    ctx.at
  );
  if (!isCarriedDraft(watchNow, existing, drafts)) {
    return {
      rejection: { id: matterId, kind: "action", reason: "missing_carrier" },
    };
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

function collectRereadTargets(
  actions: readonly ObserverAction[],
  byId: ReadonlyMap<string, MatterNow>
) {
  const storedRefs = new Set<string>();
  const toReread: RawRef[] = [];
  for (const a of actions) {
    if ("sources" in a && a.action === "revise") {
      const m = byId.get(a.id);
      const existingRefs = new Set(
        m ? sourcesOfMatter(m).map((s) => s.ref) : []
      );
      for (const s of a.sources) {
        if (existingRefs.has(s.ref)) {
          storedRefs.add(s.ref);
        } else {
          toReread.push(s);
        }
      }
    } else {
      toReread.push(...refsOfAction(a));
    }
  }
  return { storedRefs, toReread };
}

/** Resolves unit citations, re-reads unverified cited sources, and strips Life-only summary quotes. */
export async function rewriteActionRefs(
  actions: readonly ObserverAction[],
  byId: ReadonlyMap<string, MatterNow>,
  reads: readonly ObserverReadResult[],
  readers: ObserverReaders,
  readInRun: Map<string, FreshRead>
): Promise<ObserverAction[]> {
  const cited: ObserverAction[] = [];
  for (const a of actions) {
    const rawRefs = refsOfAction(a);
    // biome-ignore lint/performance/noAwaitInLoops: small bounded action list per turn
    const nextRefs = await citeUnitRefs(
      rawRefs,
      reads,
      readers.unit,
      readInRun
    );
    if ("sources" in a) {
      const primaryRef = a.action === "open" ? a.primary : undefined;
      const idx = rawRefs.findIndex(
        (x, j) => nextRefs[j] !== x && x.ref === primaryRef
      );
      cited.push({
        ...a,
        sources: nextRefs,
        ...(idx >= 0 && a.action === "open"
          ? { primary: nextRefs[idx]?.ref }
          : {}),
      } as ObserverAction);
    } else {
      cited.push({ ...a, refs: nextRefs } as ObserverAction);
    }
  }
  const { storedRefs, toReread } = collectRereadTargets(cited, byId);
  await rereadCitedRefs(toReread, storedRefs, readInRun, readers.source);
  return cited.map((a) => {
    const clean = withoutLifeQuotesOn(refsOfAction(a), readInRun);
    return (
      "sources" in a ? { ...a, sources: clean } : { ...a, refs: clean }
    ) as ObserverAction;
  });
}
