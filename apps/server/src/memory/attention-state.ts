import { DAY, HOUR, iso, MIN } from "../core/clock";
import { digest } from "../core/hash";
import type {
  AttentionControl,
  AttentionMatter,
  AttentionResolve,
  AttentionSource,
  AttentionStep,
  AttentionUpsert,
  StoredMatterWait,
} from "../records/attention";
import type { MadeBy } from "../records/fields";
import { locate } from "./quote-check";

// Pure state machine and server-enforced guards for attention matters (no disk, network or model): delivery, freshness,
// closure, safe reopen, snooze, deadline/nextCheck clamping, and dynamic person folding.

/** Minimum gap before a scheduled re-check runs. */
const MINIMUM_CHECK_MS = 15 * MIN;
/** Maximum horizon a model may schedule `nextCheck` into the future. */
const HORIZON_MS = 30 * DAY;
/** Lead time before a deadline when an unnotified matter auto-schedules its check. */
const DEADLINE_LEAD_MS = 24 * HOUR;
/** What a matter's private recheck reads (`recheckOf`). */
type Recheckable = Pick<AttentionMatter, "at" | "id" | "sources">;

export const isOpen = (m: Pick<AttentionMatter, "state">) =>
  m.state === "open" || m.state === "offered";

/** Open, or held `ending_unconfirmed`: what the sweep looks at, an arrival touching it skips the filter for, and the open index lists. */
export const isWatched = (m: Pick<AttentionMatter, "state">) =>
  isOpen(m) || m.state === "ending_unconfirmed";

/** `m` without what only an open matter holds: its wait and his deferral. */
const openPartsDropped = <T extends Partial<AttentionMatter>>(m: T) => {
  const { deferredAt: _d, ownerHoldsSince: _o, wait: _w, ...rest } = m;
  return rest;
};

/** `m` as his own close leaves it: without the open parts and without Life's close marks (`isHisClosure` reads them). Pure. */
export const hisCloseOf = (m: AttentionMatter) => {
  const { closedBy: _b, endingAskedAt: _e, ...rest } = openPartsDropped(m);
  return rest;
};

/**
 * The private recheck of a matter given no check of its own: 1 to 14 days after its version, 30 once nothing new came
 * for 30 days, 90 for 90 (fewer looks a night as quiet matters add up), the day fixed by its id so they spread over the
 * nights. Never itself a reason to interrupt. Pure.
 */
export function recheckOf(m: Recheckable): string {
  const atMs = Date.parse(m.at);
  const quietMs = atMs - Math.max(...m.sources.map((s) => Date.parse(s.at)), 0);
  const spread = [90, 30].find((days) => quietMs >= days * DAY) ?? 14;
  const offset = 1 + (Number.parseInt(digest("sha256", m.id, 8), 16) % spread);
  return iso(atMs + offset * DAY);
}

/**
 * `m` as stored: an open matter always carries its next check (`recheckOf` when none was set), a held one
 * (`ending_unconfirmed`) too, a closed one none; Life's close marks (`closedBy`, `endingAskedAt`) only where they hold. Pure.
 */
export function withNextCheck(m: AttentionMatter): AttentionMatter {
  const { closedBy, endingAskedAt, ...rest } = m;
  if (isOpen(m)) {
    return { ...rest, nextCheck: m.nextCheck ?? recheckOf(m) };
  }
  const closed = {
    ...openPartsDropped(rest),
    ...(closedBy ? { closedBy } : {}),
  };
  return m.state === "ending_unconfirmed"
    ? {
        ...closed,
        ...(endingAskedAt ? { endingAskedAt } : {}),
        nextCheck: m.nextCheck ?? recheckOf(m),
      }
    : { ...closed, nextCheck: null };
}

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

/**
 * A stored matter's primary source: its `primarySource`, else (a matter made before 3 Dec 2026 stored none) the first
 * source it cites, the one it was made from, since a matter's sources keep their order. Derived at read; its next
 * version stores it (`carriedMatterOf`), so no stored line is rewritten.
 */
export const primaryOfMatter = (m: AttentionMatter) =>
  m.primarySource ?? m.sources[0]?.sourceRef;

/** Deterministic `matter_<12 hex>` id of a new matter: its primary source and `matterKey` (Nod's identity). Ids made before 3 Dec 2026 hashed the key alone and stay as they are. */
export const attentionMatterIdOf = (matterKey: string, primary: string) =>
  `matter_${digest("sha256", `${primary}\0${matterKey.trim().toLowerCase()}`, 12)}`;

/** One source verified as read fresh in the current Observer run. */
export interface FreshRead {
  /** Life's own words for the source (an episode's summary, an observation's text): a quote found only here still proves the source was read, but is no one's words, so it is dropped before storing (`withoutLifeQuotes`). */
  summary?: string;
  /** Someone's own words in the source (a message, a voice turn, a unit's lines), never Life's summary of them: what a quote is checked against. */
  text?: string;
  /** True for structured records (payments, appointments, to-do items, episodes) verified by their id. */
  verifiedRecord?: boolean;
}

/** The mark a summary leaves where it cut a quote, which a model may copy: the words before it must still be the source's. */
const CUT_MARK = /\s*(?:…|\.\.\.)$/u;

/** Whether `quote` (a summary's cut "…" dropped) is found in `text` (`locate`). */
export const isQuoteIn = (quote: string, text: string) =>
  Boolean(locate(quote.replace(CUT_MARK, ""), [text]));

/** A quote found in a read's words or in Life's summary of them. */
export const isQuoteFound = (quote: string, read: FreshRead) =>
  [read.text, read.summary].some((t) => t !== undefined && isQuoteIn(quote, t));

/**
 * Verifies every cited source was read fresh in the current run: a quote found by `locate` (`quote-check.ts`) in its
 * words or Life's summary of them; without a quote, a record verified by its id.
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
      if (!isQuoteFound(s.quote, entry)) {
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

/**
 * Server-enforced delivery gate: whether `m` interrupts the inbox or wakes an agent at `now`: open, not his to move
 * (`ownerHoldsSince`), not hidden (`isAttentionMoveHidden`), and never offered before, its snooze just ended, or a
 * material change with new source versions (deferred: only that, never time alone).
 */
export function shouldInterrupt(m: AttentionMatter, now: Date): boolean {
  if (!isOpen(m) || m.ownerHoldsSince || isAttentionMoveHidden(m, now)) {
    return false;
  }
  return (
    m.deferredAt !== undefined ||
    m.notifiedAt === null ||
    m.snoozedUntil !== null ||
    hasChangedSinceShown(m)
  );
}

/** New source versions since it was last shown, with a material change (a deadline only when it moved earlier). Pure. */
export function hasChangedSinceShown(
  m: Pick<
    AttentionMatter,
    | "deadline"
    | "materialChange"
    | "notifiedDeadline"
    | "notifiedVersions"
    | "sources"
  >
): boolean {
  if (
    m.notifiedVersions === sourceVersionsOf(m.sources) ||
    m.materialChange === "none"
  ) {
    return false;
  }
  if (m.materialChange !== "deadline_advanced") {
    return true;
  }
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

/** Marks an attention matter as offered/notified at `at`, recording `notifiedVersions` and clearing `snoozedUntil`. */
export function markOffered(m: AttentionMatter, at: string): AttentionMatter {
  const { deferredAt: _d, ...rest } = m;
  return {
    ...rest,
    at,
    notifiedAt: at,
    notifiedDeadline: m.deadline,
    notifiedVersions: sourceVersionsOf(m.sources),
    rev: m.rev + 1,
    snoozedUntil: null,
    state: "offered",
  };
}

/** Every source in `cited`, then the new ones in `added`, one per version (`sourceRef`, `at`). Pure. */
const sourcesMergedOf = (
  cited: readonly AttentionSource[],
  added: readonly AttentionSource[]
) => [
  ...new Map(
    [...cited, ...added].map((s) => [`${s.sourceRef}\0${s.at}`, s])
  ).values(),
];

/**
 * An upsert onto `current` keeping what the matter already holds: its sources, people, projects and areas, then the
 * new ones. A model names at most 6 sources a turn and an arrival's own people; a matter keeps all it gathered (one
 * an arrival joins, a folded one, cites dozens, #2052). Pure.
 */
export function upsertKeepingOf(
  current: AttentionMatter | undefined,
  upsert: AttentionUpsert
): AttentionUpsert {
  if (!current) {
    return upsert;
  }
  const both = (a: readonly string[], b: readonly string[]) => [
    ...new Set([...a, ...b]),
  ];
  return {
    ...upsert,
    areas: both(current.areas, upsert.areas),
    people: both(current.people, upsert.people),
    projects: both(current.projects, upsert.projects),
    sources: sourcesMergedOf(current.sources, upsert.sources),
  };
}

export type UpsertResult =
  | { matter: AttentionMatter; ok: true }
  | {
      ok: false;
      reason: "deadline_passed" | "next_check_out_of_range" | "reopen_blocked";
    };

/** Preserves identity, notification/snooze, feedback, version, and merged steps across open updates; resets delivery on reopen. */
function carriedMatterOf(
  current: AttentionMatter | undefined,
  upsert: AttentionUpsert,
  isClosed: boolean
) {
  const primarySource =
    (current && primaryOfMatter(current)) ?? primarySourceOf(upsert);
  const id =
    current?.id ??
    upsert.id ??
    attentionMatterIdOf(upsert.matterKey, primarySource);
  const rev = (current?.rev ?? 0) + 1;
  const feedback = current?.feedback ?? null;
  const isReopening = isClosed || current?.state === "ending_unconfirmed";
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

/**
 * The wait an upsert leaves on its matter: the one it gives, holding since `at` unless it is the same wait the matter
 * already held (then since then); none given, the open matter's own. A closed matter's wait ended with it.
 */
function waitOf(
  upsert: AttentionUpsert,
  current: AttentionMatter | undefined,
  at: string
): StoredMatterWait | undefined {
  const held = current && isOpen(current) ? current.wait : undefined;
  if (!upsert.wait) {
    return held;
  }
  const { since: _s, ...heldFields } = held ?? {};
  const isSame =
    held !== undefined &&
    JSON.stringify(heldFields) === JSON.stringify(upsert.wait);
  return { ...upsert.wait, since: isSame ? held.since : at };
}

/** Optional fields carried onto an upserted `AttentionMatter` without undefined keys. */
const optionalUpsertFieldsOf = (
  upsert: AttentionUpsert,
  current: AttentionMatter | undefined,
  opts: { at: string; madeBy?: MadeBy }
) => {
  const wait = waitOf(upsert, current, opts.at);
  const { deferredAt, ownerHoldsSince } =
    current && isOpen(current) ? current : {};
  return {
    ...(upsert.benefit ? { benefit: upsert.benefit } : {}),
    ...(upsert.delayCost ? { delayCost: upsert.delayCost } : {}),
    ...(deferredAt ? { deferredAt } : {}),
    ...(opts.madeBy ? { madeBy: opts.madeBy } : {}),
    ...(ownerHoldsSince ? { ownerHoldsSince } : {}),
    ...(upsert.nextStep ? { nextStep: upsert.nextStep } : {}),
    ...(current?.rejectedClosures?.length
      ? { rejectedClosures: current.rejectedClosures }
      : {}),
    ...(wait ? { wait } : {}),
  };
};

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
      ...optionalUpsertFieldsOf(upsert, current, opts),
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
      reason:
        | "already_closed"
        | "closure_rejected"
        | "no_newer_evidence"
        | "unverified_sources";
    };

/**
 * The sources a model gave for matter `m`, as checked: one read fresh in this run stays as read (a newer version
 * advances the matter's versions); one not read but already in `m.sources` is taken as stored (whatever instant or
 * quote came back); `unread` lists the rest, which must not be used. One per `(sourceRef, at)`. Pure.
 */
export function sourcesCheckedOf(
  m: AttentionMatter | undefined,
  given: readonly AttentionSource[],
  readInRun: ReadonlyMap<string, FreshRead>
) {
  const sources = new Map<string, AttentionSource>();
  const unread: string[] = [];
  for (const s of given) {
    const isFresh = verifySources([s], readInRun).ok;
    // The exact version it cites first: a matter may hold two versions of one ref.
    const stored =
      m?.sources.find((x) => x.sourceRef === s.sourceRef && x.at === s.at) ??
      m?.sources.find((x) => x.sourceRef === s.sourceRef);
    const kept = isFresh ? s : stored;
    if (kept) {
      sources.set(`${kept.sourceRef}\0${kept.at}`, kept);
    } else {
      unread.push(s.sourceRef);
    }
  }
  return { sources: [...sources.values()], unread };
}

/** A held matter's next look: the one the model asked for, within `MINIMUM_CHECK_MS` to `HORIZON_MS` of `at`, else its private recheck. Pure. */
const heldCheckOf = (m: Recheckable, requested?: string) => {
  const atMs = Date.parse(m.at);
  const ms = requested ? Date.parse(requested) : Number.NaN;
  return ms >= atMs + MINIMUM_CHECK_MS && ms <= atMs + HORIZON_MS
    ? iso(ms)
    : recheckOf(m);
};

/** The evidence a close by Life records: a lapse (`dismissed`) keeps the matter's own. */
const CLOSING_EVIDENCE: Partial<Record<string, AttentionMatter["evidence"]>> = {
  done: "strong",
  ending_unconfirmed: "uncertain",
};

/** Life's one closing version of `current` on `sources`: `done`, `ending_unconfirmed` (held, next check) or `dismissed`. Pure. */
function closedVersionOf(
  current: AttentionMatter,
  sources: readonly AttentionSource[],
  opts: {
    at: string;
    ending: AttentionResolve["ending"];
    madeBy?: MadeBy;
    nextCheck?: string;
    policyHash: string;
  }
): AttentionMatter {
  const { ending } = opts;
  return {
    ...hisCloseOf(current),
    at: opts.at,
    closedAt: opts.at,
    closedBy: "life",
    closingRefs: sources.map((s) => s.sourceRef),
    evidence: CLOSING_EVIDENCE[ending] ?? current.evidence,
    ...(opts.madeBy ? { madeBy: opts.madeBy } : {}),
    nextCheck:
      ending === "ending_unconfirmed"
        ? heldCheckOf({ ...current, at: opts.at }, opts.nextCheck)
        : null,
    policyHash: opts.policyHash,
    rev: current.rev + 1,
    snoozedUntil: null,
    sources: sourcesMergedOf(current.sources, sources),
    state: ending,
    steps: current.steps.map((step) => ({ ...step, ending })),
  };
}

/** Whether `closing` holds a source newer than the line that raised `m` (true when its instant is unknown). Pure. */
const isNewerThanRaised = (
  m: AttentionMatter,
  closing: readonly AttentionSource[]
) => {
  const primary = primaryOfMatter(m);
  const raised = m.sources.find((s) => s.sourceRef === primary)?.at;
  return (
    raised === undefined ||
    closing.some((s) => Date.parse(s.at) > Date.parse(raised))
  );
};

/** A held matter held again: never re-closed; new sources kept, next look moved, `endingAskedAt` set on `ask`. Pure. */
const heldAgainOf = (
  current: AttentionMatter,
  sources: readonly AttentionSource[],
  resolve: AttentionResolve,
  opts: { at: string; madeBy?: MadeBy; policyHash: string }
): AttentionMatter => {
  const askedAt = current.endingAskedAt ?? (resolve.ask ? opts.at : undefined);
  return {
    ...current,
    at: opts.at,
    ...(askedAt ? { endingAskedAt: askedAt } : {}),
    ...(opts.madeBy ? { madeBy: opts.madeBy } : {}),
    nextCheck: heldCheckOf({ ...current, at: opts.at }, resolve.nextCheck),
    policyHash: opts.policyHash,
    rev: current.rev + 1,
    sources: sourcesMergedOf(current.sources, sources),
  };
};

/**
 * Pure reducer applying an Observer `resolve` with fresh-read verification (every closing source read in this run, a
 * cited one read again), pair-scoped rejection check, a `done` or `ending_unconfirmed` resting on something newer than the
 * line that raised it (`isNewerThanRaised`), then a close (`closedVersionOf`) or, on a held matter, a hold
 * (`heldAgainOf`): his word is asked only on a look after the one that held it.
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
  if (!isOpen(current) && current.state !== "ending_unconfirmed") {
    return { ok: false, reason: "already_closed" };
  }
  const rejected = new Set(current.rejectedClosures ?? []);
  if (resolve.sources.some((s) => rejected.has(s.sourceRef))) {
    return { ok: false, reason: "closure_rejected" };
  }
  // Every closing source read in this run (each it cites is read again first, `rereadCitedSources`), never
  // its stored text; one it cites closes on the version it holds, never a second copy given another instant.
  const { missing } = verifySources(resolve.sources, opts.readInRun);
  if (missing.length > 0) {
    return { missing, ok: false, reason: "unverified_sources" };
  }
  const closing = [
    ...new Set(
      resolve.sources.map(
        (s) =>
          current.sources.find(
            (x) => x.sourceRef === s.sourceRef && x.at === s.at
          ) ??
          current.sources.find((x) => x.sourceRef === s.sourceRef) ??
          s
      )
    ),
  ];
  if (resolve.ending !== "dismissed" && !isNewerThanRaised(current, closing)) {
    return { ok: false, reason: "no_newer_evidence" };
  }
  const held = "ending_unconfirmed";
  if (current.state === held && resolve.ending === held) {
    return { matter: heldAgainOf(current, closing, resolve, opts), ok: true };
  }
  return {
    matter: closedVersionOf(current, closing, {
      at: opts.at,
      ending: resolve.ending,
      madeBy: opts.madeBy,
      nextCheck: resolve.nextCheck,
      policyHash: opts.policyHash,
    }),
    ok: true,
  };
}

/**
 * The version when event `source` matches `current`'s wait (`host/matter-waits.ts` matched it): closed, strong, on it
 * when the wait `ends` the matter; else due now, so the observer rereads the evidence and resumes only if work remains.
 * None when the matter is not open, has no wait, or he rejected closing on it (that the event came at or after the wait
 * began is `matchesOf`'s test, by day for a payment booked without an instant). No model call. Pure.
 */
export function onWaitMatched(
  current: AttentionMatter,
  source: AttentionSource,
  opts: { at: string; policyHash: string }
): AttentionMatter | undefined {
  const { wait } = current;
  if (
    !(isOpen(current) && wait) ||
    current.rejectedClosures?.includes(source.sourceRef)
  ) {
    return;
  }
  if (wait.ends) {
    return closedVersionOf(current, [source], {
      at: opts.at,
      ending: "done",
      policyHash: opts.policyHash,
    });
  }
  return current.nextCheck !== null && current.nextCheck <= opts.at
    ? undefined
    : { ...current, at: opts.at, nextCheck: opts.at, rev: current.rev + 1 };
}

/** Pure reducer applying an owner control (`handled`, `dismiss`, `snooze`, `defer`, `take`, `hand_back`, `feedback`, `reopen`); `take`, `hand_back`, `feedback` and `reopen` return `current` itself when they change nothing. */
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
        ...hisCloseOf(base),
        closedAt: opts.at,
        nextCheck: null,
        snoozedUntil: null,
        state: "done",
        steps: current.steps.map((s) => ({ ...s, ending: "done" })),
      };
    case "dismiss":
      return {
        ...hisCloseOf(base),
        ...(control.by ? { closingRefs: [control.by] } : {}),
        closedAt: opts.at,
        nextCheck: null,
        snoozedUntil: null,
        state: "dismissed",
        steps: current.steps.map((s) => ({ ...s, ending: "dismissed" })),
      };
    case "snooze": {
      const { deferredAt: _d, ...undeferred } = base;
      return {
        ...undeferred,
        nextCheck: control.until,
        snoozedUntil: control.until,
      };
    }
    case "defer":
      return {
        ...base,
        deferredAt: opts.at,
        nextCheck: recheckOf(base),
        // The deadline as he deferred it: one moved earlier after is a change that brings it back.
        notifiedDeadline: current.deadline,
        notifiedVersions: sourceVersionsOf(current.sources),
        snoozedUntil: null,
      };
    case "take":
      return current.ownerHoldsSince || !isOpen(current)
        ? current
        : { ...base, ownerHoldsSince: opts.at };
    case "hand_back": {
      const { ownerHoldsSince: _o, ...handed } = base;
      return current.ownerHoldsSince ? handed : current;
    }
    case "feedback":
      return current.feedback === control.feedback
        ? current
        : { ...base, feedback: control.feedback };
    case "reopen": {
      if (isOpen(current)) {
        return current;
      }
      const { closedAt: _c, closingRefs: _k, ...openBase } = hisCloseOf(base);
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
