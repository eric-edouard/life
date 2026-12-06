import { DAY } from "../../core/clock";
import { newId } from "../../core/hash";
import {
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

/** The field an event sets, which his own event on it holds against Life's later ones. None: it sets nothing his. */
function fieldOf(e: MatterEvent): string | undefined {
  switch (e.kind) {
    case "watch":
      return "watch";
    case "closing":
    case "closed":
    case "reopened":
    case "merged_into":
      return "lifecycle";
    case "control":
      if (e.action === "take" || e.action === "hand_back") {
        return "control";
      }
      return e.action === "mode" ? "mode" : "snooze";
    case "pin":
      return `pin:${e.pin.field}`;
    case "step_ended":
      return `step:${e.step}`;
    default:
      return;
  }
}

/** Whether `e` may apply to `m` as it stands (no matter yet: only `opened`). */
const VALID: { [K in Kind]: (m: MatterNow, e: EventOf<K>) => boolean } = {
  closed: (m) => m.lifecycle !== "closed",
  closing: (m) => m.lifecycle === "open",
  control: (m, e) => {
    if (e.action === "take") {
      return m.lifecycle !== "closed" && m.control === "life";
    }
    return e.action !== "hand_back" || m.control === "owner";
  },
  legacy: () => true,
  merged_into: (m, e) => m.lifecycle !== "closed" && e.into !== m.id,
  opened: () => false,
  pin: () => true,
  reopened: (m) => m.lifecycle !== "open",
  split: () => true,
  step: (m) => m.lifecycle !== "closed",
  step_ended: (m, e) => m.steps.some((s) => s.id === e.step && !s.ending),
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
    steps: m.steps.map((s) =>
      s.id === e.step ? { ...s, ending: e.ending } : s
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

/** Whether Life's event `e` rests on at least one raw ref (a person's own line, his record), never Life's reading. */
const hasRawRef = (e: MatterEvent) =>
  !("refs" in e) || e.refs.some((r) => !isDerivedRefOf(r.ref));

/**
 * Whether Life's event `e` passes his hold on its field (`hold`, his last event on it): never, but a close or closing
 * after his reopen that cites a raw ref newer than the reopen (the safe reopen).
 */
const isPastHold = (e: MatterEvent, hold: MatterEvent) =>
  hold.kind === "reopened" &&
  (e.kind === "closed" || e.kind === "closing") &&
  e.refs.some(
    (r) => !isDerivedRefOf(r.ref) && Date.parse(r.at) > Date.parse(hold.at)
  );

/** Whether `e` applies to `m` (none yet: only an `opened` does), given his hold on its field. */
function isAcceptedOf(
  m: MatterNow | undefined,
  e: MatterEvent,
  hold: MatterEvent | undefined
) {
  if (!m) {
    return e.kind === "opened";
  }
  const isValid = VALID[e.kind] as (m: MatterNow, e: MatterEvent) => boolean;
  return (
    isValid(m, e) &&
    (e.by === "owner" || (hasRawRef(e) && (!hold || isPastHold(e, hold))))
  );
}

/**
 * The matters `events` (in log order) make, and the ids of the events refused. The combining rule: his event on a
 * field beats every later event of Life's (a model's, code's) on it until his next one on it (his hand-back gives
 * control back); Life's event citing refs needs a raw one; an event that changes nothing valid (a second close, a
 * take of what he holds) is refused. Pure.
 */
export function projectMatterEvents(events: readonly MatterEvent[]) {
  const byId = new Map<string, MatterNow>();
  /** His holds, by matter and field (`fieldOf`): his last event on it. */
  const holds = new Map<string, MatterEvent>();
  const refused: string[] = [];
  for (const e of events) {
    const m = byId.get(e.matterId);
    const field = fieldOf(e);
    const key = `${e.matterId} ${field}`;
    if (!isAcceptedOf(m, e, field ? holds.get(key) : undefined)) {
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
    if (e.by === "owner" && field && isHandBack) {
      holds.delete(key);
    } else if (e.by === "owner" && field) {
      holds.set(key, e);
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
const DORMANT_AFTER = 14 * DAY;

/**
 * `m`'s display status at `now`: `closing` or `closed` by its lifecycle; `stuck` once its watch's `until` or a step
 * he owes is past due; `waiting` on its watch while Life owes no step; `dormant` after `DORMANT_AFTER` with no event;
 * else `moving`. Pure.
 */
export function displayStatusOf(m: MatterNow, now: Date): MatterDisplayStatus {
  if (m.lifecycle !== "open") {
    return m.lifecycle;
  }
  const nowMs = now.getTime();
  const open = m.steps.filter((s) => !s.ending);
  const isOverdue = (s: MatterNowStep) =>
    s.owes === "owner" &&
    s.due !== undefined &&
    Date.parse(s.due) + DAY <= nowMs;
  if (
    (m.watch?.until !== undefined && Date.parse(m.watch.until) <= nowMs) ||
    open.some(isOverdue)
  ) {
    return "stuck";
  }
  if (m.watch && !open.some((s) => s.owes === "life")) {
    return "waiting";
  }
  return nowMs - Date.parse(m.lastEventAt) > DORMANT_AFTER
    ? "dormant"
    : "moving";
}

/**
 * The open matters breaking the invariant: each must carry a watch, an open step he owes, or a live worker lease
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
      !m.steps.some((s) => s.owes === "owner" && !s.ending) &&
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

/** The step kinds of a legacy matter that are his to do (the rest are evidence or another's part: its wait). */
const OWNER_STEP_KINDS = new Set(["to_do", "promise", "todo_item"]);

/**
 * Legacy version `m` as `MatterNow`: a close by Life (`closedBy`) reads as a model's proof, any other as his (closes
 * before 5 Dec 2026 lack `closedBy`); a step keeps its ref as its id, with no words of its own; its wait is its watch,
 * its next look the watch's `until`. Pure.
 */
export function matterNowOfLegacy(m: Matter): MatterNow {
  const primaryRef = m.primarySource ?? m.sources[0]?.sourceRef ?? m.id;
  const atOf = (ref: string, at: string) =>
    m.sources.find((s) => s.sourceRef === ref)?.at ?? at;
  const closedAt = m.closedAt ?? m.at;
  const lifecycle = LIFECYCLE_OF[m.state];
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
      .filter((s) => OWNER_STEP_KINDS.has(s.kind))
      .map((s) => ({
        id: s.ref,
        owes: "owner",
        refs: [{ at: atOf(s.ref, m.at), ref: s.ref }],
        ...(s.due && { due: s.due }),
        ...(s.ending === "done" && { ending: "done" }),
        ...(s.ending === "dismissed" && { ending: "dropped" }),
      })),
    ...(lifecycle === "closed" && {
      closed: {
        at: closedAt,
        ending: m.state === "done" ? "done" : "dropped",
        proof: m.closedBy === "life" ? "model" : "owner",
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
        ends: m.wait.ends,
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
