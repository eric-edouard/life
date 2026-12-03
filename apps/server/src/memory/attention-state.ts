import { DAY, HOUR, iso, MIN } from "../core/clock";
import { digest } from "../core/hash";
import type {
  AttentionControl,
  AttentionMatter,
  AttentionResolve,
  AttentionSource,
  AttentionStep,
  AttentionUpsert,
} from "../records/attention";
import type { MadeBy } from "../records/fields";
import { locate } from "./quote-check";

// Pure state machine and server-enforced guards for unified attention matters.
// Zero disk I/O, zero network, zero model calls: code enforces delivery, freshness,
// closure, safe reopen, snooze, deadline/nextCheck clamping, and dynamic person folding.

/** Minimum gap before a scheduled re-check runs. */
const MINIMUM_CHECK_MS = 15 * MIN;
/** Maximum horizon a model may schedule `nextCheck` into the future. */
const HORIZON_MS = 30 * DAY;
/** Lead time before a deadline when an unnotified matter auto-schedules its check. */
const DEADLINE_LEAD_MS = 24 * HOUR;

/** Deterministic fingerprint of sorted `(sourceRef, at)` source versions. */
export function sourceVersionsOf(sources: readonly AttentionSource[]): string {
  const pairs = sources
    .map((s) => [s.sourceRef, s.at] as const)
    .toSorted(
      ([ak, aa], [bk, ba]) => ak.localeCompare(bk) || aa.localeCompare(ba)
    );
  return digest("sha256", JSON.stringify(pairs), 16);
}

/** The upsert's primary source: its `primary` when it is one of its sources, else its first source. */
export const primarySourceOf = (upsert: AttentionUpsert) =>
  upsert.sources.find((s) => s.sourceRef === upsert.primary)?.sourceRef ??
  upsert.sources[0]?.sourceRef ??
  "";

/** Deterministic `matter_<12 hex>` id of a new matter: its primary source and `matterKey` (Nod's identity). Ids made before 3 Dec 2026 hashed the key alone and stay as they are. */
export const attentionMatterIdOf = (matterKey: string, primary: string) =>
  `matter_${digest("sha256", `${primary}\0${matterKey.trim().toLowerCase()}`, 12)}`;

/** One source verified as read fresh in the current Observer run. */
export interface FreshRead {
  /** Actual text of the source (required when `source.quote` is present). */
  text?: string;
  /** True for structured records (payments, appointments, to-do items) verified by ID. */
  verifiedRecord?: boolean;
}

/**
 * Verifies every cited source was read fresh in the current run:
 * text quotes must pass `locate` (`quote-check.ts`); structured records must be ID-verified.
 */
export function verifySources(
  sources: readonly AttentionSource[],
  readInRun: ReadonlyMap<string, FreshRead>
): { missing: string[]; ok: boolean } {
  const missing: string[] = [];
  for (const s of sources) {
    const entry = readInRun.get(s.sourceRef);
    if (!entry) {
      missing.push(s.sourceRef);
      continue;
    }
    if (s.quote !== undefined) {
      if (!(entry.text && locate(s.quote, [entry.text]))) {
        missing.push(s.sourceRef);
      }
    } else if (!entry.verifiedRecord) {
      missing.push(s.sourceRef);
    }
  }
  return { missing, ok: missing.length === 0 };
}

/** Whether a closed (`done` or `dismissed`) matter may reopen on `upsert`. */
function canReopen(current: AttentionMatter, upsert: AttentionUpsert): boolean {
  const allowedChange =
    upsert.materialChange === "condition_changed" ||
    (current.state === "dismissed" && upsert.materialChange === "new_option");
  if (!allowedChange) {
    return false;
  }
  const closedMs = Date.parse(current.closedAt ?? current.at);
  const knownRefs = new Set([
    ...current.sources.map((s) => `${s.sourceRef}\0${s.at}`),
    ...(current.closingRefs ?? []),
  ]);
  return upsert.sources.some(
    (s) =>
      Date.parse(s.at) > closedMs &&
      !knownRefs.has(`${s.sourceRef}\0${s.at}`) &&
      !knownRefs.has(s.sourceRef)
  );
}

/** Merges incoming steps with existing ones without dropping anchored steps. */
function mergeSteps(
  existing: readonly AttentionStep[],
  incoming: readonly AttentionStep[]
): AttentionStep[] {
  const byRef = new Map(existing.map((s) => [s.ref, s]));
  for (const step of incoming) {
    byRef.set(step.ref, step);
  }
  return [...byRef.values()];
}

/**
 * Computes clamped `nextCheck` for an upsert (matching deadline/horizon bounds):
 * rejects past deadlines or out-of-horizon `nextCheck`; preserves active `snoozedUntil`.
 */
function resolveNextCheck(
  upsert: AttentionUpsert,
  current: AttentionMatter | undefined,
  nowMs: number
): { error?: string; nextCheck: string | null } {
  const deadlineMs = upsert.deadline ? Date.parse(upsert.deadline) : null;
  if (deadlineMs !== null && deadlineMs <= nowMs) {
    return {
      error: "deadline_passed",
      nextCheck: null,
    };
  }
  const requestedMs = upsert.nextCheck ? Date.parse(upsert.nextCheck) : null;
  if (
    requestedMs !== null &&
    (requestedMs <= nowMs || requestedMs > nowMs + HORIZON_MS)
  ) {
    return {
      error: "next_check_out_of_range",
      nextCheck: null,
    };
  }
  const snoozedMs = current?.snoozedUntil
    ? Date.parse(current.snoozedUntil)
    : null;
  if (snoozedMs !== null && snoozedMs > nowMs) {
    return { nextCheck: current?.snoozedUntil ?? null };
  }
  if (requestedMs !== null) {
    const clamped = Math.min(
      Math.max(requestedMs, nowMs + MINIMUM_CHECK_MS),
      deadlineMs ?? Number.POSITIVE_INFINITY
    );
    return { nextCheck: iso(clamped) };
  }
  if (
    deadlineMs !== null &&
    !current?.notifiedAt &&
    deadlineMs - DEADLINE_LEAD_MS > nowMs + MINIMUM_CHECK_MS
  ) {
    return { nextCheck: iso(deadlineMs - DEADLINE_LEAD_MS) };
  }
  return { nextCheck: null };
}

/**
 * Server-enforced delivery gate: returns true iff `m` should interrupt the inbox or wake an agent at `now`.
 * Requires `delivery === "offer"`, `evidence === "strong"`, `impact !== "low"`, not marked not useful by him, not
 * snoozed, and either never offered before, snooze just ended, or a real material change with new source versions.
 */
export function shouldInterrupt(m: AttentionMatter, now: Date): boolean {
  if (m.state !== "open" && m.state !== "offered") {
    return false;
  }
  if (
    m.delivery !== "offer" ||
    m.evidence !== "strong" ||
    m.impact === "low" ||
    m.feedback === "not_useful"
  ) {
    return false;
  }
  const nowMs = now.getTime();
  const snoozedMs = m.snoozedUntil ? Date.parse(m.snoozedUntil) : null;
  if (snoozedMs !== null && snoozedMs > nowMs) {
    return false;
  }
  const snoozeEnded = snoozedMs !== null && snoozedMs <= nowMs;
  const alreadyShown = m.notifiedAt !== null;
  if (!alreadyShown || snoozeEnded) {
    return true;
  }
  const versions = sourceVersionsOf(m.sources);
  if (m.notifiedVersions === versions || m.materialChange === "none") {
    return false;
  }
  if (m.materialChange === "deadline_advanced") {
    const deadlineMs = m.deadline ? Date.parse(m.deadline) : null;
    const prevDeadlineMs = m.notifiedDeadline
      ? Date.parse(m.notifiedDeadline)
      : null;
    return (
      deadlineMs !== null &&
      prevDeadlineMs !== null &&
      deadlineMs < prevDeadlineMs
    );
  }
  return true;
}

/** Marks an attention matter as offered/notified at `at`, recording `notifiedVersions` and clearing `snoozedUntil`. */
export function markOffered(m: AttentionMatter, at: string): AttentionMatter {
  return {
    ...m,
    at,
    notifiedAt: at,
    notifiedDeadline: m.deadline,
    notifiedVersions: sourceVersionsOf(m.sources),
    rev: m.rev + 1,
    snoozedUntil: null,
    state: "offered",
  };
}

export type UpsertResult =
  | { matter: AttentionMatter; ok: true }
  | {
      ok: false;
      reason: "deadline_passed" | "next_check_out_of_range" | "reopen_blocked";
    };

/** Preserves identity, notification/snooze, feedback, revision, and merged steps across open updates; resets delivery on reopen. */
function carriedMatterOf(
  current: AttentionMatter | undefined,
  upsert: AttentionUpsert,
  isClosed: boolean
) {
  const primarySource = current?.primarySource ?? primarySourceOf(upsert);
  const id =
    current?.id ??
    upsert.id ??
    attentionMatterIdOf(upsert.matterKey, primarySource);
  const rev = (current?.rev ?? 0) + 1;
  const feedback = current?.feedback ?? null;
  const isReopening = isClosed || current?.state === "probably_done";
  const baseSteps = isReopening
    ? (current?.steps ?? []).map(({ ending: _e, ...s }) => s)
    : (current?.steps ?? []);
  const steps = mergeSteps(baseSteps, upsert.steps);
  if (!current || isClosed) {
    return {
      feedback,
      id,
      notifiedAt: null,
      notifiedDeadline: null,
      notifiedVersions: null,
      primarySource,
      rev,
      snoozedUntil: null,
      state: "open" as const,
      steps,
    };
  }
  return {
    feedback,
    id,
    notifiedAt: current.notifiedAt,
    notifiedDeadline: current.notifiedDeadline,
    notifiedVersions: current.notifiedVersions,
    primarySource,
    rev,
    snoozedUntil: current.snoozedUntil,
    state:
      current.state === "offered" ? ("offered" as const) : ("open" as const),
    steps,
  };
}

/** Optional fields carried onto an upserted `AttentionMatter` without undefined keys. */
const optionalUpsertFieldsOf = (
  upsert: AttentionUpsert,
  current: AttentionMatter | undefined,
  madeBy: MadeBy | undefined
) => ({
  ...(upsert.benefit ? { benefit: upsert.benefit } : {}),
  ...(upsert.delayCost ? { delayCost: upsert.delayCost } : {}),
  ...(madeBy ? { madeBy } : {}),
  ...(upsert.nextStep ? { nextStep: upsert.nextStep } : {}),
  ...(current?.rejectedClosures?.length
    ? { rejectedClosures: current.rejectedClosures }
    : {}),
});

/** Pure reducer applying an Observer upsert to `current` (or creating a new matter). */
export function applyUpsert(
  current: AttentionMatter | undefined,
  upsert: AttentionUpsert,
  opts: { at: string; madeBy?: MadeBy; policyHash: string }
): UpsertResult {
  const isClosed = current?.state === "done" || current?.state === "dismissed";
  if (current && isClosed && !canReopen(current, upsert)) {
    return { ok: false, reason: "reopen_blocked" };
  }
  const check = resolveNextCheck(
    upsert,
    isClosed ? undefined : current,
    Date.parse(opts.at)
  );
  if (check.error) {
    return {
      ok: false,
      reason: check.error as "deadline_passed" | "next_check_out_of_range",
    };
  }
  return {
    matter: {
      ...carriedMatterOf(current, upsert, isClosed),
      ...optionalUpsertFieldsOf(upsert, current, opts.madeBy),
      areas: upsert.areas,
      at: opts.at,
      deadline: upsert.deadline,
      delivery: upsert.delivery,
      evidence: upsert.evidence,
      goal: upsert.goal,
      impact: upsert.impact,
      materialChange: upsert.materialChange,
      matterKey: upsert.matterKey,
      nextCheck: check.nextCheck,
      people: upsert.people,
      policyHash: opts.policyHash,
      projects: upsert.projects,
      schemaVersion: 1,
      sources: upsert.sources,
      title: upsert.title,
      unknowns: upsert.unknowns,
    },
    ok: true,
  };
}

export type ResolveResult =
  | { matter: AttentionMatter; ok: true }
  | {
      missing?: string[];
      ok: false;
      reason: "already_closed" | "closure_rejected" | "unverified_sources";
    };

/**
 * Pure reducer applying an Observer `resolve` with fresh-read verification,
 * pair-scoped rejection check, and two-tier closure (`strong` -> `done`, `uncertain` -> `probably_done`).
 */
export function applyResolve(
  current: AttentionMatter,
  resolve: AttentionResolve,
  opts: {
    at: string;
    madeBy?: MadeBy;
    policyHash: string;
    readInRun: ReadonlyMap<string, FreshRead>;
  }
): ResolveResult {
  if (current.state === "done" || current.state === "dismissed") {
    return { ok: false, reason: "already_closed" };
  }
  const rejected = new Set(current.rejectedClosures ?? []);
  if (resolve.sources.some((s) => rejected.has(s.sourceRef))) {
    return { ok: false, reason: "closure_rejected" };
  }
  const check = verifySources(resolve.sources, opts.readInRun);
  if (!check.ok) {
    return {
      missing: check.missing,
      ok: false,
      reason: "unverified_sources",
    };
  }
  const nextState = resolve.evidence === "strong" ? "done" : "probably_done";
  const mergedSources = [
    ...new Map(
      [...current.sources, ...resolve.sources].map((s) => [
        `${s.sourceRef}\0${s.at}`,
        s,
      ])
    ).values(),
  ].slice(-6);
  return {
    matter: {
      ...current,
      at: opts.at,
      closedAt: opts.at,
      closingRefs: resolve.sources.map((s) => s.sourceRef),
      evidence: resolve.evidence,
      ...(opts.madeBy ? { madeBy: opts.madeBy } : {}),
      nextCheck: null,
      policyHash: opts.policyHash,
      rev: current.rev + 1,
      snoozedUntil: null,
      sources: mergedSources,
      state: nextState,
      steps: current.steps.map((step) => ({ ...step, ending: nextState })),
    },
    ok: true,
  };
}

/**
 * Whether a matter that would interrupt waits out a bad moment for him (`badUntil`, D1's `ownerMomentNow`): always,
 * unless its impact is high and its deadline comes first (Nod's deadline exception). Held, it stays unoffered and is
 * offered on the first look after (pending delivery). Pure.
 */
export const isHeldForMomentOf = (
  m: Pick<AttentionMatter, "deadline" | "impact">,
  badUntil: number | undefined
) =>
  badUntil !== undefined &&
  !(
    m.impact === "high" &&
    m.deadline !== null &&
    Date.parse(m.deadline) <= badUntil
  );

/** Pure reducer applying an owner control (`handled`, `dismiss`, `snooze`, `useful`, `not_useful`, `reject_closure`). */
export function applyControl(
  current: AttentionMatter,
  control: AttentionControl,
  opts: { at: string; policyHash: string }
): AttentionMatter {
  const base = {
    ...current,
    at: opts.at,
    policyHash: opts.policyHash,
    rev: current.rev + 1,
  };
  switch (control.kind) {
    case "handled":
      return {
        ...base,
        closedAt: opts.at,
        nextCheck: null,
        snoozedUntil: null,
        state: "done",
        steps: current.steps.map((s) => ({ ...s, ending: "done" })),
      };
    case "dismiss":
      return {
        ...base,
        closedAt: opts.at,
        nextCheck: null,
        snoozedUntil: null,
        state: "dismissed",
        steps: current.steps.map((s) => ({ ...s, ending: "dismissed" })),
      };
    case "snooze":
      return {
        ...base,
        nextCheck: control.until,
        snoozedUntil: control.until,
      };
    case "useful":
    case "not_useful":
      return {
        ...base,
        feedback: control.kind,
      };
    case "reject_closure": {
      const { closedAt: _c, closingRefs: _k, ...openBase } = base;
      const rejected = [
        ...new Set([
          ...(current.rejectedClosures ?? []),
          ...(current.closingRefs ?? []),
        ]),
      ];
      return {
        ...openBase,
        ...(rejected.length > 0 ? { rejectedClosures: rejected } : {}),
        snoozedUntil: null,
        state: "open",
        steps: current.steps.map(({ ending: _e, ...s }) => s),
      };
    }
    default: {
      const exhaustive: never = control;
      throw new Error(
        `unknown attention control: ${JSON.stringify(exhaustive)}`
      );
    }
  }
}

/** Dynamically folds `m.people` through `people.refOf` at read time (deduplicated). */
export function resolveAttentionPeople(
  m: AttentionMatter,
  refOf: (ref: string) => string
): AttentionMatter {
  const folded = [...new Set(m.people.map(refOf))];
  return folded.length === m.people.length &&
    folded.every((p, i) => p === m.people[i])
    ? m
    : { ...m, people: folded };
}
