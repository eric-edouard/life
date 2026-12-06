import type {
  MatterLifecycle,
  MatterNow,
  MatterNowStep,
  RawRef,
} from "../../records/matter-event";
import type {
  Matter,
  MatterSource,
  MatterStep,
  StoredMatterState,
} from "../../records/matter-version";
import { isEveryStepEnded } from "./matter-state";
import { isActionable } from "./matter-steps";

// The adapter over `matter-versions.jsonl` (the carry, his controls, `read_matter` for a matter the log lacks): deleted
// with that store's writers.

const LIFECYCLE_OF: Record<StoredMatterState, MatterLifecycle> = {
  dismissed: "closed",
  done: "closed",
  ending_unconfirmed: "closing",
  offered: "open",
  open: "open",
};

/**
 * The lifecycle the old reader (`matterPhaseOf`) gives `m`: its state's, except an open one whose actionable steps
 * all ended, `closing` while one ended on an unconfirmed clue, else closed. Pure.
 */
function legacyLifecycleOf(m: Matter): MatterLifecycle {
  if (LIFECYCLE_OF[m.state] !== "open" || !isEveryStepEnded(m)) {
    return LIFECYCLE_OF[m.state];
  }
  return m.steps.some((s) => s.ending === "ending_unconfirmed")
    ? "closing"
    : "closed";
}

/** Legacy step `s` as a step he owes, its ending kept: an unconfirmed one closing, never owed again. */
const legacyStepOf = (
  s: Matter["steps"][number],
  ref: RawRef
): MatterNowStep => ({
  id: s.ref,
  kind: s.kind,
  owes: "owner",
  refs: [ref],
  ...(s.due && { due: s.due }),
  ...(s.ending === "ending_unconfirmed" && { isClosing: true }),
  ...(s.ending === "done" && { endedBy: "legacy", ending: "done" }),
  ...(s.ending === "dismissed" && { endedBy: "legacy", ending: "dropped" }),
});

/** `ref` as legacy version `m` cites it: with its source's instant, channel and quote when it is one, else at `at`. Pure. */
export function rawRefOfLegacy(m: Matter, ref: string, at = m.at): RawRef {
  const s = m.sources.find((x) => x.sourceRef === ref);
  return {
    at: s?.at ?? at,
    ref,
    ...(s?.channel && { channel: s.channel }),
    ...(s?.quote && { quote: s.quote }),
  };
}

/**
 * Legacy version `m` as `MatterNow`: its reading (title, evidence, impact, delivery, deadline, areas, next step, open
 * premises, its sources with their quotes), its lifecycle as the old reader gives it, its close's proof `legacy` (a version
 * can't establish who closed it: `closedBy` marks only some of Life's closes), a step keeping its ref as its id with no words of its own, its wait a wake-only watch (a stored `ends` is not proof
 * enough) with its next look as `until`. Pure.
 */
export function matterNowOfLegacy(m: Matter): MatterNow {
  const primaryRef = m.primarySource ?? m.sources[0]?.sourceRef ?? m.id;
  const closedAt = m.closedAt ?? m.at;
  const lifecycle = legacyLifecycleOf(m);
  const isStored = LIFECYCLE_OF[m.state] === "closed";
  const isDropped = isStored
    ? m.state === "dismissed"
    : m.steps.every((s) => !isActionable(s.kind) || s.ending === "dismissed");
  const closingRefs = (m.closingRefs ?? []).map((ref) =>
    rawRefOfLegacy(m, ref, closedAt)
  );
  return {
    areas: m.areas,
    control: m.ownerHoldsSince ? "owner" : "life",
    deadline: m.deadline,
    delivery: m.delivery,
    evidence: m.evidence,
    goal: m.goal,
    id: m.id,
    impact: m.impact,
    lastEventAt: m.at,
    legacy: { file: "matter-versions.jsonl", rev: m.rev },
    lifecycle,
    origin: "inferred",
    people: m.people,
    primary: rawRefOfLegacy(m, primaryRef),
    projects: m.projects,
    sources: m.sources.map((x) => rawRefOfLegacy(m, x.sourceRef)),
    splitInto: [],
    steps: m.steps
      .filter((s) => isActionable(s.kind) && s.kind !== "waiting_on_someone")
      .map((s) => legacyStepOf(s, rawRefOfLegacy(m, s.ref))),
    title: m.title,
    unknowns: m.unknowns,
    ...(m.nextStep && { nextStep: m.nextStep }),
    ...(m.ownerHoldsSince && { heldSince: m.ownerHoldsSince }),
    ...(lifecycle === "closing" && closingRefs.length > 0 && { closingRefs }),
    ...(lifecycle === "closed" && {
      closed: {
        at: closedAt,
        ending: isDropped ? "dropped" : "done",
        proof: "legacy",
        refs: closingRefs,
      },
    }),
    ...(m.deferredAt && { deferredAt: m.deferredAt }),
    ...(m.foldedInto && { mergedInto: m.foldedInto }),
    ...(m.snoozedUntil && { snoozedUntil: m.snoozedUntil }),
    ...(m.wait && {
      watch: {
        ends: false,
        expects: m.wait.expects,
        since: m.wait.since,
        triggers: m.wait.events,
        ...(m.nextLook && { until: m.nextLook }),
      },
    }),
  };
}

const STATE_OF: Record<MatterLifecycle, StoredMatterState> = {
  closed: "done",
  closing: "ending_unconfirmed",
  open: "open",
};

/** A log ref as a legacy source. Pure. */
const sourceOf = (r: RawRef): MatterSource => ({
  at: r.at,
  sourceRef: r.ref,
  ...(r.channel && { channel: r.channel }),
  ...(r.quote && { quote: r.quote }),
});

/** A log step as a legacy one: its first record its ref, its kind (a to-do before E2b-1), its ending. Pure. */
const stepOf = (s: MatterNowStep): MatterStep => ({
  kind: s.kind ?? "to_do",
  ref: s.refs[0]?.ref ?? s.id,
  ...(s.due && { due: s.due }),
  ...(s.isClosing && { ending: "ending_unconfirmed" }),
  ...(s.ending && { ending: s.ending === "done" ? "done" : "dismissed" }),
});

/** `m`'s state as stored: its lifecycle's, a drop dismissed, an open one offered while its version says so. Pure. */
function stateOf(m: MatterNow, version: Matter | undefined): StoredMatterState {
  if (m.lifecycle === "closed") {
    return m.closed?.ending === "dropped" ? "dismissed" : "done";
  }
  return m.lifecycle === "open" && version?.state === "offered"
    ? "offered"
    : STATE_OF[m.lifecycle];
}

/** `life` when Life (a model or code) closed `m`, else what its version said. Pure. */
const closedByOf = (m: MatterNow, version: Matter | undefined) =>
  m.closed && m.closed.proof !== "owner" && m.closed.proof !== "legacy"
    ? ("life" as const)
    : version?.closedBy;

/** `m`'s sources: its latest reading's, its primary first when they lack it. Pure. */
function sourcesOf(m: MatterNow) {
  const sources = (m.sources ?? []).map(sourceOf);
  return sources.some((x) => x.sourceRef === m.primary.ref)
    ? sources
    : [sourceOf(m.primary), ...sources];
}

/** `m`'s reading, or what a matter with none reads as: its goal as title, strong unless inferred. Pure. */
const readingOf = (m: MatterNow) => ({
  areas: m.areas ?? [],
  deadline: m.deadline ?? null,
  delivery: m.delivery ?? "private",
  evidence: m.evidence ?? (m.origin === "inferred" ? "uncertain" : "strong"),
  impact: m.impact ?? "medium",
  title: m.title ?? m.goal.slice(0, 160),
  unknowns: m.unknowns ?? [],
});

/** The refs that closed `m`, or that a pending close cites. Pure. */
function closingRefsOf(m: MatterNow) {
  const closing = m.closed?.refs ?? m.closingRefs ?? [];
  return closing.length > 0 ? closing.map((r) => r.ref) : undefined;
}

/** Since when he holds `m`: his take's instant, else his version's, else its last event. Pure. */
const holdSinceOf = (m: MatterNow, version: Matter | undefined) =>
  m.control === "owner"
    ? (m.heldSince ?? version?.ownerHoldsSince ?? m.lastEventAt)
    : undefined;

/**
 * Matter `m` of the log in the shape its readers read (`Matter`, the legacy snapshot's; #2443, E2b-1): everything
 * from its events; the marks the log doesn't hold yet (delivery: `notifiedAt`, `notifiedVersions`, `offered`; his
 * feedback; the closures he rejected; its key) from `version`, its latest legacy one, until they move out of the matter
 * (#2443, ruling 6, E2b-2), else none. A matter with no reading yet reads its goal as its title, its primary as its
 * source, strong unless inferred. The inverse of `matterNowOfLegacy`. Pure.
 */
export function matterOfNow(m: MatterNow, version?: Matter): Matter {
  return {
    feedback: null,
    materialChange: "none",
    matterKey: `matter:${m.id}`,
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    policyHash: "0".repeat(16),
    rev: m.legacy?.rev ?? 1,
    ...version,
    ...readingOf(m),
    at: m.lastEventAt,
    closedAt: m.closed?.at,
    closedBy: closedByOf(m, version),
    closingRefs: closingRefsOf(m),
    deferredAt: m.deferredAt,
    foldedInto: m.mergedInto,
    goal: m.goal,
    id: m.id,
    nextLook: m.watch?.until ?? null,
    nextStep: m.nextStep,
    ownerHoldsSince: holdSinceOf(m, version),
    people: m.people,
    primarySource: m.primary.ref,
    projects: m.projects,
    schemaVersion: 1,
    snoozedUntil: m.snoozedUntil ?? null,
    sources: sourcesOf(m),
    state: stateOf(m, version),
    steps: m.steps.map(stepOf),
    wait: m.watch && {
      events: m.watch.triggers,
      expects: m.watch.expects,
      since: m.watch.since,
    },
  };
}
