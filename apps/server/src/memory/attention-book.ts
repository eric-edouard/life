import type {
  AttentionMatter,
  AttentionSource,
  AttentionStep,
} from "../records/attention";
import { hasChangedSinceShown } from "./attention-state";
import { readAttentionMatters } from "./attention-store";
import {
  chosenIconsOf,
  chosenProjectsOf,
  importantIdsOf,
  pinnedOf,
} from "./matter-pins";
import type { MatterRecords, MatterStepNow, MatterView } from "./matter-read";
import {
  isActionable,
  isOpenStep,
  matterBookOf,
  matterFinderOf,
  rolesOf,
  statusOf,
} from "./matter-read";
import {
  ATTENTION_MATTERS,
  CONTACT_PEOPLE,
  CORRECTIONS,
  deletionsNow,
  EPISODES,
  EXTRACTED,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INFERRED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNRESOLVED,
} from "./memory-files";
import { OWNER, TRUTH } from "./read-truth";
import { localDate } from "./zones";

// Projects `AttentionMatter` records from `memory/attention-matters.jsonl` into `MatterView`
// so every `readMatterBook` consumer (Desk, inbox checks, situations, icons, thread views)
// reads from one source of truth while preserving owner pins and Reminders/Tasks step state.

const uniq = <T>(list: readonly T[]) => [...new Set(list)];

/** Every file the matter book is read from, units aside (for change-stamp invalidation). */
export const MATTER_BOOK_READS = [
  ATTENTION_MATTERS,
  CONTACT_PEOPLE,
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INFERRED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
  TRUTH,
  UNRESOLVED,
];

/** The live matter book: `attention-matters.jsonl` projected with his pins and the records. */
export const liveMatterBook = (records: MatterRecords, today: string) =>
  attentionBookOf(
    readAttentionMatters(deletionsNow(), records.refOf),
    records,
    today
  );

/**
 * Whether `m` is hidden from inbox interruptions (matter page only: private, uncertain, low impact, snoozed, or deferred
 * by his Later while nothing about it changed since, `hasChangedSinceShown`, whoever is told of the change).
 */
export function isAttentionMoveHidden(
  m: Pick<
    AttentionMatter,
    | "deadline"
    | "deferredAt"
    | "delivery"
    | "evidence"
    | "impact"
    | "materialChange"
    | "notifiedDeadline"
    | "notifiedVersions"
    | "snoozedUntil"
    | "sources"
  >,
  now: Date
): boolean {
  if (
    m.delivery === "private" ||
    m.evidence === "uncertain" ||
    m.impact === "low" ||
    (m.deferredAt && !hasChangedSinceShown(m))
  ) {
    return true;
  }
  return m.snoozedUntil !== null && Date.parse(m.snoozedUntil) > now.getTime();
}

/** Shared move-hiding predicate for `checks.ts` and `read-matters.ts` (one gate, no split-brain). */
export function attentionMoveHiddenOf(
  matters: readonly AttentionMatter[],
  now: Date
): (matterId: string) => boolean {
  const byId = new Map(matters.map((m) => [m.id, m]));
  return (matterId: string) => {
    const m = byId.get(matterId);
    return m ? isAttentionMoveHidden(m, now) : false;
  };
}

function stepEndingFromAttention(
  m: AttentionMatter,
  step?: AttentionStep
): MatterStepNow["ending"] {
  const state =
    step?.ending ??
    (m.state === "open" || m.state === "offered" ? undefined : m.state);
  if (!state) {
    return undefined;
  }
  const at = m.closedAt ?? m.at;
  if (state === "ending_unconfirmed") {
    return { at, by: "link", quote: m.sources.at(-1)?.quote ?? m.title };
  }
  // His Drop only: Life's own dismissal (`closedBy`) is no word of his (case life-dismissal-read-as-his-drop).
  return {
    at,
    by: "record",
    ...(state === "dismissed" && !m.closedBy ? { dropped: true as const } : {}),
    why: state === "dismissed" ? "Dismissed." : "Done.",
  };
}

function synthesizeStep(
  m: AttentionMatter,
  ref: string,
  kind: MatterStepNow["kind"],
  source: AttentionSource | undefined,
  step?: AttentionStep
): MatterStepNow {
  const at = source?.at ?? m.at;
  return {
    at,
    day: localDate(at),
    ending: stepEndingFromAttention(m, step),
    kind,
    quote: source?.quote ?? m.title,
    ref,
    text: m.goal,
    when: step?.due ?? (m.deadline ? localDate(m.deadline) : undefined),
    with: m.people[0],
  };
}

/** An observation's id: a step that stands only as its record (`resolveSteps`). */
const isObservationRef = (ref: string) => ref.startsWith("obs_");

function resolveSteps(
  m: AttentionMatter,
  resolved: MatterView | null
): MatterStepNow[] {
  const byRef = new Map<string, MatterStepNow>();
  const stored = new Map(m.steps.map((s) => [s.ref, s]));
  for (const s of resolved?.steps ?? []) {
    byRef.set(s.ref, {
      ...s,
      // Its own stored ending (the observer's), else the matter's.
      ending: s.ending ?? stepEndingFromAttention(m, stored.get(s.ref)),
    });
  }
  const sourceByRef = new Map(m.sources.map((s) => [s.sourceRef, s]));
  const hasResolved = (resolved?.steps.length ?? 0) > 0;
  for (const step of m.steps) {
    if (byRef.has(step.ref)) {
      continue;
    }
    // Migrated `unit_...` container anchors resolve to episodes/observations in `resolved`: never synthesize a fake step when resolved already holds them.
    if (step.ref.startsWith("unit_") && hasResolved) {
      continue;
    }
    // A step with no record and no source of its own is not made up from another source's words and day: that read a
    // September fact as a December step due in September (#2120). Nor is an observation with no record now: it stands
    // only as itself, and absent it was read again away (replaced: its successor is its step; gone) or deleted. Made up
    // from its own source it read as one more copy of the goal that nothing could end (stale-7).
    const source = sourceByRef.get(step.ref);
    if (!source || isObservationRef(step.ref)) {
      continue;
    }
    const kind: MatterStepNow["kind"] =
      step.kind === "fact" ? "news" : step.kind;
    byRef.set(step.ref, synthesizeStep(m, step.ref, kind, source, step));
  }
  if (byRef.size === 0) {
    for (const s of m.sources.filter((x) => !isObservationRef(x.sourceRef))) {
      byRef.set(s.sourceRef, synthesizeStep(m, s.sourceRef, "to_do", s));
    }
  }
  return [...byRef.values()].toSorted(
    (a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at)
  );
}

/**
 * Where a stored matter stands now (docs/glossary.md, "matter phase"): closed by its stored state (`done` and
 * `dismissed` read done, `ending_unconfirmed` probably done); else closed once every to-do, promise, wait and to-do
 * item has ended (probably done while a link alone ended one: his word still closes it), though its state still reads
 * open until the next look (case matter-open-after-steps-ended); else open, where `statusOf` says. Pure.
 */
export function matterPhaseOf(
  m: Pick<AttentionMatter, "at" | "deadline" | "state">,
  steps: readonly MatterStepNow[],
  today: string
): { open: boolean; openSteps: MatterStepNow[]; status: MatterView["status"] } {
  const openSteps = steps.filter(isOpenStep);
  const closed = (status: MatterView["status"]) => ({
    open: false,
    openSteps,
    status,
  });
  if (m.state === "done" || m.state === "dismissed") {
    return closed("done");
  }
  if (m.state === "ending_unconfirmed") {
    return closed("probably_done");
  }
  const actionable = steps.filter((s) => isActionable(s.kind));
  if (actionable.length > 0 && openSteps.length === 0) {
    return closed(
      actionable.some((s) => s.ending?.by === "link") ? "probably_done" : "done"
    );
  }
  const deadline = m.deadline ? localDate(m.deadline) : undefined;
  return {
    open: true,
    openSteps,
    status: statusOf(
      { deadline, open: true, openSteps, since: localDate(m.at), steps },
      today
    ),
  };
}

function projectAttentionMatter(
  m: AttentionMatter,
  resolved: MatterView | null,
  rec: Pick<MatterRecords, "refOf"> & { speakerOf: Map<string, string> },
  today: string
): MatterView {
  const steps = resolveSteps(m, resolved);
  const { open, openSteps, status } = matterPhaseOf(m, steps, today);
  // Roles from the steps as they end on his card (`resolveSteps`), never the book's view, which never saw the endings
  // (case card-contradicts-itself). A step with no record is Life's own made for him: his.
  const roles = rolesOf(
    steps,
    (ref) => rec.speakerOf.get(ref) ?? OWNER,
    rec.refOf
  );
  const extraWith = m.people.filter(
    (p) => !(roles.owedTo.includes(p) || roles.waitingOn.includes(p))
  );
  const contentAt =
    m.sources.reduce((best, s) => (s.at > best ? s.at : best), "") || m.at;
  return {
    areas: uniq([...m.areas, ...(resolved?.areas ?? [])]),
    ...(open ? {} : { closedAt: m.closedAt ?? m.at }),
    ...(m.state === "ending_unconfirmed" && m.closingRefs?.length
      ? { endingRecords: m.closingRefs }
      : {}),
    goal: { at: contentAt, by: "life", text: m.goal },
    hasOwnOpenStep: roles.hasOwnOpenStep,
    id: m.id,
    // His pin alone (`attentionBookOf`); `impact` is the observer's, never his mark.
    important: false,
    lone: false,
    name: m.title,
    newestOpenStep: openSteps.at(-1),
    ...(m.nextStep
      ? { nextStep: { ...m.nextStep, at: contentAt, by: "life" as const } }
      : {}),
    open,
    openSteps,
    owedTo: roles.owedTo,
    projects: uniq([...m.projects, ...(resolved?.projects ?? [])]),
    status,
    steps,
    waitingOn: roles.waitingOn,
    with: uniq([...roles.with, ...extraWith]),
  };
}

/**
 * Projects `attentionMatters` plus any unheld lone open observations / to-do items into `MatterView[]`,
 * folding owner pins (`matter-direction`, `matter-important`, `matter-icon`, `matter-project`) on top.
 * Pure.
 */
export function attentionBookOf(
  attentionMatters: readonly AttentionMatter[],
  rec: MatterRecords,
  today: string
): MatterView[] {
  // Reuse `matterBookOf` for step resolution and lone matters, then overlay `AttentionMatter` state.
  const seedLines = attentionMatters.map((m) => ({
    areas: m.areas,
    id: m.id,
    name: m.title,
    projects: m.projects,
    steps: m.steps.map((s) => ({ ref: s.ref })),
  }));
  const legacyBook = matterBookOf(seedLines, rec, today);
  const resolvedById = new Map(
    legacyBook.filter((v) => !v.lone).map((v) => [v.id, v])
  );
  const speakers = {
    refOf: rec.refOf,
    speakerOf: new Map(rec.observations.map((o) => [o.id, o.speaker])),
  };
  const projected = attentionMatters.map((m) =>
    projectAttentionMatter(m, resolvedById.get(m.id) ?? null, speakers, today)
  );
  const held = new Set(projected.flatMap((v) => v.steps.map((s) => s.ref)));
  const lones = legacyBook.filter(
    (v) => v.lone && !v.steps.some((s) => held.has(s.ref))
  );
  const book = [...projected, ...lones];
  const find = matterFinderOf(book);

  // Fold owner pins on top of AttentionMatter defaults (owner word wins over model output).
  const ownerDirs = rec.directions;
  const ownerDirByMatter = new Map<
    string,
    { goal?: MatterView["goal"]; nextStep?: MatterView["nextStep"] }
  >();
  for (const [v, p] of pinnedOf(find, ownerDirs)) {
    const cur = ownerDirByMatter.get(v.id) ?? {};
    ownerDirByMatter.set(v.id, {
      goal: p.goal ? { at: p.at, by: "owner", text: p.goal } : cur.goal,
      nextStep: p.nextStep
        ? { ...p.nextStep, at: p.at, by: "owner" }
        : cur.nextStep,
    });
  }
  const pins = {
    icons: chosenIconsOf(find, rec.icons),
    marked: importantIdsOf(find, rec.important),
    projects: chosenProjectsOf(find, rec.projects),
  };

  const withPins = book.map((v): MatterView => {
    const dir = ownerDirByMatter.get(v.id);
    const ownerIcon = pins.icons.get(v.id);
    const project = pins.projects.get(v.id);
    const important = v.open && pins.marked.has(v.id);
    const nextStep =
      dir?.nextStep && (!v.nextStep || dir.nextStep.at >= v.nextStep.at)
        ? dir.nextStep
        : v.nextStep;
    const out: MatterView = { ...v, important };
    if (project) {
      out.projects = [project];
    }
    if (dir?.goal) {
      out.goal = dir.goal;
    }
    if (nextStep) {
      out.nextStep = nextStep;
    }
    if (ownerIcon) {
      out.ownerIcon = ownerIcon;
    }
    return out;
  });
  const newestDay = (v: MatterView) => v.steps.at(-1)?.day ?? "";
  return withPins.toSorted((a, b) => newestDay(b).localeCompare(newestDay(a)));
}
