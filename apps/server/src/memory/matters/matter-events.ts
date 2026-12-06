import { newId } from "../../core/hash";
import {
  type MatterClosureProof,
  MatterEvent,
  type MatterLifecycle,
  type MatterNow,
  type MatterNowStep,
} from "../../records/matter-event";
import type {
  Matter,
  MatterControl,
  StoredMatterState,
} from "../../records/matter-version";
import { deletionsNow, MATTER_VERSIONS } from "../memory-files";
import { isDerivedRefOf } from "../refs";
import { recordMatterControl } from "./matter-controls";
import { readMatters } from "./matter-store";

// A matter's events folded into `MatterNow` (#2443): the combining rule, the safe reopen, the display status and the
// open-matter invariant, all pure. Until the matter log lands (`memory/matter-log.jsonl`), the adapter below reads
// and writes today's `matter-versions.jsonl` through its own writers.

type Kind = MatterEvent["kind"];
type EventOf<K extends Kind> = Extract<MatterEvent, { kind: K }>;

/** The fields an event sets, which his own event on them holds against Life's later ones. */
function fieldsOf(e: MatterEvent): string[] {
  switch (e.kind) {
    case "opened":
      return ["pin:goal", "pin:projects"];
    case "watch":
      return ["watch"];
    case "closing":
    case "closed":
    case "reopened":
    case "merged_into":
      return ["lifecycle"];
    case "control":
      if (e.action === "take" || e.action === "hand_back") {
        return ["control"];
      }
      return [e.action === "mode" ? "mode" : "snooze"];
    case "pin":
      return [`pin:${e.pin.field}`];
    case "step_ended":
      return [`step:${e.step}`];
    default:
      return [];
  }
}

/** Whether an ending of `by` may replace one already proved by `proof`: only his, over Life's or his own other word. */
const isCorrection = (
  by: MatterEvent["by"],
  proof: MatterClosureProof | undefined,
  isSame: boolean
) => by === "owner" && (proof !== "owner" || !isSame);

/** Whether `e` may apply to `m` as it stands. */
const VALID: { [K in Kind]: (m: MatterNow, e: EventOf<K>) => boolean } = {
  closed: (m, e) =>
    !m.mergedInto &&
    (m.lifecycle !== "closed" ||
      isCorrection(e.by, m.closed?.proof, m.closed?.ending === e.ending)),
  closing: (m) => m.lifecycle === "open",
  control: (m, e) => {
    if (e.action === "take") {
      return m.lifecycle !== "closed" && m.control === "life";
    }
    return e.action !== "hand_back" || m.control === "owner";
  },
  legacy: () => true,
  merged_into: (m) => m.lifecycle !== "closed",
  opened: () => false,
  pin: () => true,
  // A merged matter stays where it went: its holder carries it.
  reopened: (m) => m.lifecycle !== "open" && !m.mergedInto,
  split: () => true,
  step: (m) => m.lifecycle !== "closed",
  step_ended: (m, e) =>
    m.steps.some(
      (s) =>
        s.id === e.step &&
        (!s.ending || isCorrection(e.by, s.endedBy, s.ending === e.ending))
    ),
  watch: (m) => m.lifecycle !== "closed",
};

/** `m` without the given optional keys. Pure. */
const without = (m: MatterNow, ...keys: (keyof MatterNow)[]): MatterNow =>
  Object.fromEntries(
    Object.entries(m).filter(([k]) => !keys.includes(k as keyof MatterNow))
  ) as MatterNow;

/** `m` once `e` is applied. Pure. */
const APPLY: {
  [K in Exclude<Kind, "opened">]: (m: MatterNow, e: EventOf<K>) => MatterNow;
} = {
  closed: (m, e) => ({
    ...without(m, "deferredAt", "snoozedUntil", "watch"),
    closed: { at: e.at, ending: e.ending, proof: e.by, refs: e.refs },
    control: "life",
    lifecycle: "closed",
  }),
  closing: (m) => ({ ...m, lifecycle: "closing" }),
  control: (m, e) => {
    if (e.action === "take" || e.action === "hand_back") {
      return { ...m, control: e.action === "take" ? "owner" : "life" };
    }
    if (e.action === "mode") {
      return { ...m, mode: e.mode };
    }
    return e.action === "snooze"
      ? { ...without(m, "deferredAt"), snoozedUntil: e.until }
      : { ...without(m, "snoozedUntil"), deferredAt: e.at };
  },
  legacy: (m, e) => ({ ...m, legacy: { file: e.file, rev: e.rev } }),
  merged_into: (m, e) => ({
    ...without(m, "watch"),
    lifecycle: "closed",
    mergedInto: e.into,
  }),
  pin: (m, { pin }) => {
    if (pin.field === "goal") {
      return { ...m, goal: pin.value };
    }
    if (pin.field === "important") {
      return { ...m, important: pin.value };
    }
    return pin.field === "projects"
      ? { ...m, projects: pin.value }
      : { ...m, icon: pin.value };
  },
  reopened: (m) => ({ ...without(m, "closed"), lifecycle: "open" }),
  split: (m, e) => ({
    ...m,
    splitInto: [...new Set([...m.splitInto, ...e.into])],
  }),
  step: (m, e) => ({
    ...m,
    steps: [
      ...m.steps,
      {
        id: e.id,
        owes: e.owes,
        refs: e.refs,
        text: e.text,
        ...(e.due && { due: e.due }),
      },
    ],
  }),
  step_ended: (m, e) => ({
    ...m,
    steps: m.steps.map(({ isClosing: _c, ...s }) =>
      s.id === e.step ? { ...s, endedBy: e.by, ending: e.ending } : s
    ),
  }),
  watch: (m, e) => ({ ...m, watch: { ...e.watch, since: e.at } }),
};

const openedOf = (e: EventOf<"opened">): MatterNow => ({
  control: "life",
  goal: e.goal,
  id: e.matterId,
  lastEventAt: e.at,
  lifecycle: "open",
  origin: e.origin,
  people: e.people,
  primary: e.primary,
  projects: e.projects,
  splitInto: [],
  steps: [],
});

/** Whether Life's event `e` rests on raw evidence (a person's own line, his record), never on Life's reading alone. */
const hasRawRef = (e: MatterEvent) => {
  if (e.kind === "opened") {
    return !isDerivedRefOf(e.primary.ref);
  }
  return !("refs" in e) || e.refs.some((r) => !isDerivedRefOf(r.ref));
};

/** A source record's own instant, read by the caller from the record (never the instant an event claims for it). */
type InstantOf = (ref: string) => string | undefined;

/**
 * Whether Life's event `e` passes his hold on its field (`hold`, his last event on it): never, but a close or closing
 * after his reopen citing a raw record whose own instant (`instantOf`) is newer than the reopen (the safe reopen).
 */
const isPastHold = (e: MatterEvent, hold: MatterEvent, instantOf: InstantOf) =>
  hold.kind === "reopened" &&
  (e.kind === "closed" || e.kind === "closing") &&
  e.refs.some((r) => {
    const at = isDerivedRefOf(r.ref) ? undefined : instantOf(r.ref);
    return at !== undefined && Date.parse(at) > Date.parse(hold.at);
  });

/** Whether `e` applies to `m` (none yet: only an `opened`), given his holds on its fields. */
function isAcceptedOf(
  m: MatterNow | undefined,
  e: MatterEvent,
  holds: readonly MatterEvent[],
  instantOf: InstantOf
) {
  const isValid = m
    ? (VALID[e.kind] as (m: MatterNow, e: MatterEvent) => boolean)(m, e)
    : e.kind === "opened";
  return (
    isValid &&
    (e.by === "owner" ||
      (hasRawRef(e) && holds.every((h) => isPastHold(e, h, instantOf))))
  );
}

/**
 * The matters `events` (in log order) make, and the ids of the events refused. The combining rule: his event on a
 * field (his opening holds its goal and projects) beats every later event of Life's (a model's, code's) on it until his
 * next one on it (his hand-back gives control back), and his ending corrects Life's; Life's events rest on raw
 * evidence (an opening's primary too); after his reopen, a close of Life's needs a record newer than it by
 * `instantOf`, the record's own instant; a merged matter is never reopened; an event that changes nothing valid is
 * refused. Pure.
 */
export function projectMatterEvents(
  events: readonly MatterEvent[],
  instantOf: InstantOf
) {
  const byId = new Map<string, MatterNow>();
  /** His holds, by matter and field (`fieldsOf`): his last event on it. */
  const holds = new Map<string, MatterEvent>();
  const refused: string[] = [];
  for (const e of events) {
    const m = byId.get(e.matterId);
    const keys = fieldsOf(e).map((f) => `${e.matterId} ${f}`);
    const held = keys.flatMap((k) => holds.get(k) ?? []);
    if (!isAcceptedOf(m, e, held, instantOf)) {
      refused.push(e.id);
      continue;
    }
    const apply = APPLY[e.kind as Exclude<Kind, "opened">] as (
      m: MatterNow,
      e: MatterEvent
    ) => MatterNow;
    byId.set(
      e.matterId,
      m
        ? { ...apply(m, e), lastEventAt: e.at }
        : openedOf(e as EventOf<"opened">)
    );
    const isHandBack = e.kind === "control" && e.action === "hand_back";
    for (const k of e.by === "owner" ? keys : []) {
      if (isHandBack) {
        holds.delete(k);
      } else {
        holds.set(k, e);
      }
    }
  }
  return { matters: [...byId.values()], refused };
}

/** What a matter shows, worked out from its own events: never stored. */
export type MatterDisplayStatus =
  | "moving"
  | "stuck"
  | "waiting"
  | "dormant"
  | "closing"
  | "closed";

/** How long an open matter with no event of its own reads `dormant`. */
const DORMANT_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

/** A step still owed: not ended, nor ended on an unconfirmed clue. */
const isOwed = (s: MatterNowStep) => !(s.ending || s.isClosing);

/**
 * `m`'s display status at `now`, `today` his local calendar day (`dayNow`): `closing` or `closed` by its lifecycle;
 * `stuck` once its watch's `until` passed (an instant) or a step he owes is due before today (a day); `waiting` on its
 * watch while Life owes no step; `dormant` after `DORMANT_AFTER_MS` with no event; else `moving`. Pure.
 */
export function displayStatusOf(
  m: MatterNow,
  now: Date,
  today: string
): MatterDisplayStatus {
  if (m.lifecycle !== "open") {
    return m.lifecycle;
  }
  const owed = m.steps.filter(isOwed);
  if (
    (m.watch?.until !== undefined &&
      Date.parse(m.watch.until) <= now.getTime()) ||
    owed.some((s) => s.owes === "owner" && s.due !== undefined && s.due < today)
  ) {
    return "stuck";
  }
  if (m.watch && !owed.some((s) => s.owes === "life")) {
    return "waiting";
  }
  return now.getTime() - Date.parse(m.lastEventAt) > DORMANT_AFTER_MS
    ? "dormant"
    : "moving";
}

/**
 * The open matters breaking the invariant: each must carry a watch, a step he owes, or a live worker lease
 * (`hasLiveLease`, the desk's `matter_work`). Pure.
 */
export const uncarriedOpenMattersOf = (
  matters: readonly MatterNow[],
  hasLiveLease: (matterId: string) => boolean
) =>
  matters.filter(
    (m) =>
      m.lifecycle === "open" &&
      !m.watch &&
      !m.steps.some((s) => s.owes === "owner" && isOwed(s)) &&
      !hasLiveLease(m.id)
  );

// The adapter over `matter-versions.jsonl`, until the matter log lands (#2443, A1): deleted with that store's writers.

const LIFECYCLE_OF: Record<StoredMatterState, MatterLifecycle> = {
  dismissed: "closed",
  done: "closed",
  ending_unconfirmed: "closing",
  offered: "open",
  open: "open",
};

/** The step kinds that can be open, as the old reader counts them (`isActionable`); his are all but the wait. */
const ACTIONABLE_KINDS = new Set([
  "promise",
  "to_do",
  "todo_item",
  "waiting_on_someone",
]);

/** When his controls began dropping `closedBy`: a close after it without one is his. */
const CLOSED_BY_SINCE = Date.parse("2026-12-05T00:00:00Z");

/**
 * Who proved legacy close `m`: him when it lacks `closedBy` and came after `CLOSED_BY_SINCE`; else `legacy` (Life's
 * observer or a wait match, or a close from before). Pure.
 */
const legacyProofOf = (m: Matter, closedAt: string): MatterClosureProof =>
  !m.closedBy && Date.parse(closedAt) >= CLOSED_BY_SINCE ? "owner" : "legacy";

/**
 * The lifecycle the old reader (`matterPhaseOf`) gives `m`: its state's, except an open one whose actionable steps
 * all ended, `closing` while one ended on an unconfirmed clue, else closed. Pure.
 */
function legacyLifecycleOf(m: Matter): MatterLifecycle {
  const actionable = m.steps.filter((s) => ACTIONABLE_KINDS.has(s.kind));
  if (
    LIFECYCLE_OF[m.state] !== "open" ||
    actionable.length === 0 ||
    actionable.some((s) => !s.ending)
  ) {
    return LIFECYCLE_OF[m.state];
  }
  return actionable.some((s) => s.ending === "ending_unconfirmed")
    ? "closing"
    : "closed";
}

/** Legacy step `s` as a step he owes, its ending kept: an unconfirmed one closing, never owed again. */
const legacyStepOf = (
  s: Matter["steps"][number],
  at: string
): MatterNowStep => ({
  id: s.ref,
  owes: "owner",
  refs: [{ at, ref: s.ref }],
  ...(s.due && { due: s.due }),
  ...(s.ending === "ending_unconfirmed" && { isClosing: true }),
  ...(s.ending === "done" && { endedBy: "legacy", ending: "done" }),
  ...(s.ending === "dismissed" && { endedBy: "legacy", ending: "dropped" }),
});

/**
 * Legacy version `m` as `MatterNow`: its lifecycle as the old reader gives it, its proof `legacy` unless surely his
 * (a close read from its steps never is),
 * a step keeping its ref as its id with no words of its own, its wait a wake-only watch (a stored `ends` is not proof
 * enough) with its next look as `until`. Pure.
 */
export function matterNowOfLegacy(m: Matter): MatterNow {
  const primaryRef = m.primarySource ?? m.sources[0]?.sourceRef ?? m.id;
  const atOf = (ref: string, at: string) =>
    m.sources.find((s) => s.sourceRef === ref)?.at ?? at;
  const closedAt = m.closedAt ?? m.at;
  const lifecycle = legacyLifecycleOf(m);
  const isStored = LIFECYCLE_OF[m.state] === "closed";
  const isDropped = isStored
    ? m.state === "dismissed"
    : m.steps.every(
        (s) => !ACTIONABLE_KINDS.has(s.kind) || s.ending === "dismissed"
      );
  return {
    control: m.ownerHoldsSince ? "owner" : "life",
    goal: m.goal,
    id: m.id,
    lastEventAt: m.at,
    legacy: { file: "matter-versions.jsonl", rev: m.rev },
    lifecycle,
    origin: "inferred",
    people: m.people,
    primary: { at: atOf(primaryRef, m.at), ref: primaryRef },
    projects: m.projects,
    splitInto: [],
    steps: m.steps
      .filter(
        (s) => ACTIONABLE_KINDS.has(s.kind) && s.kind !== "waiting_on_someone"
      )
      .map((s) => legacyStepOf(s, atOf(s.ref, m.at))),
    ...(lifecycle === "closed" && {
      closed: {
        at: closedAt,
        ending: isDropped ? "dropped" : "done",
        proof: isStored ? legacyProofOf(m, closedAt) : "legacy",
        refs: (m.closingRefs ?? []).map((ref) => ({
          at: atOf(ref, closedAt),
          ref,
        })),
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

/** Every live matter as `MatterNow`, read from `matter-versions.jsonl` (`readMatters`) until the matter log lands. */
export const readMattersNow = (d = deletionsNow(), file = MATTER_VERSIONS) =>
  readMatters(d, undefined, file).map(matterNowOfLegacy);

/** His event as today's control it maps to: his close, reopen, take, hand-back, snooze or deferral. */
function legacyControlOf(e: MatterEvent): MatterControl | undefined {
  if (e.by !== "owner") {
    return;
  }
  if (e.kind === "closed") {
    return { kind: e.ending === "done" ? "handled" : "dismiss" };
  }
  if (e.kind === "reopened") {
    return { kind: "reopen" };
  }
  if (e.kind !== "control" || e.action === "mode") {
    return;
  }
  return e.action === "snooze" && e.until
    ? { kind: "snooze", until: e.until }
    : { kind: e.action as "take" | "hand_back" | "defer" };
}

type Draft = MatterEvent extends infer E
  ? E extends MatterEvent
    ? Omit<E, "id">
    : never
  : never;

/**
 * Appends one event, its id minted here: today only his controls the snapshots hold (close, reopen, take, hand-back,
 * snooze, defer), through `recordMatterControl`; every other event is refused (`not_in_legacy_store`) until the matter
 * log lands (#2443, A1), which keeps this signature. Returns the matter as it now stands and whether this wrote it.
 */
export function appendMatterEvent(draft: Draft, file = MATTER_VERSIONS) {
  const event = MatterEvent.parse({ ...draft, id: newId("mev") });
  const control = legacyControlOf(event);
  if (!control) {
    return { refused: "not_in_legacy_store" as const };
  }
  const done = recordMatterControl(event.matterId, control, {
    file,
    now: new Date(event.at),
  });
  return done
    ? {
        event,
        isWritten: done.isWritten,
        matter: matterNowOfLegacy(done.matter),
      }
    : { refused: "no_such_matter" as const };
}
