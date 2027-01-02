import { readAppended } from "../../core/jsonl";
import type {
  MatterClosureProof,
  MatterNow,
  MatterNowStep,
} from "../../records/matter-event";
import { MatterEvent } from "../../records/matter-event";
import {
  isTickOrRemoval,
  todoItemsOf,
} from "../../todo-list/todo-items-from-ledger";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone, NO_DELETIONS } from "../corrections/deletions";
import { readLedger } from "../ledger/read-ledger";
import { isDerivedRefOf } from "../refs/refs";
import { withWritersOf } from "../replies/reply-matter";
import { MATTER_LOG } from "../store/memory-paths";
import { citedOfEvent, wordsOfEvent } from "./matter-support";

// Fold events into MatterNow (#2443). Only matter-writer.ts writes memory/matter-log.jsonl.
// Deletion previews match log events. Readers use the SQLite index.

type Kind = MatterEvent["kind"];
type EventOf<K extends Kind> = Extract<MatterEvent, { kind: K }>;

const CONTROL_FIELD = new Map<string, string>([
  ["dismissed", "dismissed"],
  ["feedback", "feedback"],
  ["hand_back", "control"],
  ["reject_close", "rejectedClosures"],
  ["take", "control"],
]);

/** The fields an event sets, which his own event on them holds against Life's later ones. */
function fieldsOf(e: MatterEvent): string[] {
  switch (e.kind) {
    case "watch": {
      return ["watch"];
    }
    case "closing":
    case "closed":
    case "reopened":
    case "merged_into": {
      return ["lifecycle"];
    }
    case "control": {
      return [CONTROL_FIELD.get(e.action) ?? "snooze"];
    }
    case "step_ended":
    case "step_reopened": {
      return [`step:${e.step}`];
    }
    case "opened":
    case "owner_note":
    case "revised":
    case "split":
    case "step": {
      break;
    }
  }
  return [];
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
    (m.mergedInto ?? "") === "" &&
    (m.lifecycle !== "closed" ||
      isCorrection(e.by, m.closed?.proof, m.closed?.ending === e.ending)),
  closing: (m, e) =>
    m.lifecycle === "open" ||
    (m.lifecycle === "closing" &&
      (Boolean(e.ask && (m.closingAskedAt ?? "") === "") ||
        e.nextLook !== undefined)),
  control: (m, e) => {
    if (e.action === "take") {
      return m.lifecycle !== "closed" && m.control === "life";
    }
    return e.action !== "hand_back" || m.control === "owner";
  },
  merged_into: (m) => m.lifecycle !== "closed",
  opened: () => false,
  owner_note: () => true,
  // A merged matter stays where it went: its holder carries it.
  reopened: (m) => m.lifecycle !== "open" && (m.mergedInto ?? "") === "",
  revised: (m, e) => e.by === "owner" || isChangeOf(m, e),
  split: () => true,
  step: (m) => m.lifecycle !== "closed",
  step_ended: (m, e) =>
    m.steps.some(
      (s) =>
        s.id === e.step &&
        (!s.ending || isCorrection(e.by, s.endedBy, s.ending === e.ending))
    ),
  step_reopened: (m, e) =>
    e.by === "owner" &&
    m.steps.some((s) => s.id === e.step && s.ending !== undefined),
  watch: (m, e) =>
    m.lifecycle !== "closed" &&
    (e.watch !== null || !!m.watch) &&
    (e.by === "owner" || isChangeOf(m, e)),
};

/** Whether Life's `revised` or `watch` changes a field of `m` (`nextLook` and `policyHash` count): a re-run's same event is refused, so a pass over unchanged input appends nothing; his own are never refused. */
function isChangeOf(m: MatterNow, e: EventOf<"revised" | "watch">) {
  const next =
    e.kind === "revised"
      ? APPLY.revised(m, e, NO_DELETIONS)
      : APPLY.watch(m, e, NO_DELETIONS);
  return !Bun.deepEquals(next, m);
}

type OptionalKeyOf<T> = {
  [K in keyof T]-?: undefined extends T[K] ? K : never;
}[keyof T];

/** `m` without the given optional keys. Pure. */
const without = (
  m: MatterNow,
  ...keys: OptionalKeyOf<MatterNow>[]
): MatterNow => {
  const next = { ...m };
  for (const k of keys) {
    Reflect.deleteProperty(next, k);
  }
  return next;
};

const clearOnClose = [
  "closingRefs",
  "deferredAt",
  "handBack",
  "heldSince",
  "snoozedUntil",
  "waits",
  "watch",
] as const;
const ACTIONABLE_STEP_KINDS = new Set([
  "promise",
  "to_do",
  "todo_item",
  "waiting_on_someone",
]);
export const isActionableStepKind = (kind?: string) =>
  kind === undefined || ACTIONABLE_STEP_KINDS.has(kind);

/** Applies `step_ended` and fold-closes an open matter once its last actionable step ends, obeying the same guards as `closed` (`rejectedClosures`, `isOnRaisingLineOnly`, and `isPastHold` after his reopen). Pure. */
function foldStepEnded(
  m: MatterNow,
  e: EventOf<"step_ended">,
  holds: ReadonlyMap<string, MatterEvent>,
  instants: InstantOf
): MatterNow {
  const steps = m.steps.map((s) =>
    s.id === e.step ? { ...s, endedBy: e.by, ending: e.ending } : s
  );
  const next = { ...m, steps };
  if (!isOpenMatter(m)) {
    return next;
  }
  const actionable = steps.filter((s) => isActionableStepKind(s.kind));
  if (actionable.length === 0 || actionable.some((s) => !s.ending)) {
    return next;
  }
  const ending = actionable.every((s) => s.ending === "dropped")
    ? ("dropped" as const)
    : ("done" as const);
  if (e.by !== "owner") {
    const rejected = new Set(m.rejectedClosures);
    if (e.refs.some((r) => rejected.has(r.ref))) {
      return next;
    }
    const syntheticClose = { ...e, ending, kind: "closed" as const };
    if (isOnRaisingLineOnly(m, syntheticClose)) {
      return next;
    }
    const hold = holds.get(`${e.matterId} lifecycle`);
    if (hold && !isPastHold(syntheticClose, hold, instants)) {
      return next;
    }
  }
  return {
    ...without(next, ...clearOnClose),
    closed: { at: e.at, ending, proof: e.by, refs: e.refs },
    control: "life",
    lifecycle: "closed",
  };
}

/** `m` once `e` is applied. Pure. */
const APPLY: {
  [K in Exclude<Kind, "opened">]: (
    m: MatterNow,
    e: EventOf<K>,
    d: Deletions
  ) => MatterNow;
} = {
  closed: (m, e) => ({
    ...without(m, "closingAskedAt", ...clearOnClose),
    closed: {
      at: e.at,
      ending: e.ending,
      proof: e.by,
      refs: e.refs,
      ...(e.why && { why: e.why }),
    },
    control: "life",
    lifecycle: "closed",
  }),
  closing: (m, e) => ({
    ...m,
    ...(e.ask ? { closingAskedAt: m.closingAskedAt ?? e.at } : {}),
    closingRefs: e.refs,
    lifecycle: "closing",
    ...(e.nextLook === undefined ? {} : { nextLook: e.nextLook }),
  }),
  control: (m, e, d) => {
    if (e.action === "take") {
      return { ...without(m, "handBack"), control: "owner", heldSince: e.at };
    }
    if (e.action === "hand_back") {
      return {
        ...without(m, "heldSince"),
        control: "life",
        ...(e.by === "owner" && m.heldSince !== undefined && m.heldSince !== ""
          ? { handBack: { at: e.at, heldSince: m.heldSince, id: e.id } }
          : {}),
      };
    }
    if (e.action === "dismissed") {
      return { ...m, dismissedAt: e.at };
    }
    if (e.action === "reject_close") {
      return {
        ...m,
        rejectedClosures: [
          ...new Set([
            ...(m.rejectedClosures ?? []),
            ...(e.rejectedRefs ?? []).filter(
              (ref) => !(isGone(ref, d) || isCut(ref, d))
            ),
          ]),
        ],
      };
    }
    if (e.action === "feedback") {
      return { ...m, feedback: e.feedback };
    }
    if (e.action === "defer") {
      return { ...without(m, "snoozedUntil"), deferredAt: e.at };
    }
    // A snooze ended at its own instant (his Undo of a Later) lifts: neither snoozed nor deferred.
    return Date.parse(e.until ?? e.at) <= Date.parse(e.at)
      ? without(m, "snoozedUntil", "deferredAt")
      : { ...without(m, "deferredAt"), snoozedUntil: e.until };
  },
  merged_into: (m, e) => ({
    ...without(m, "watch"),
    lifecycle: "closed",
    mergedInto: e.into,
  }),
  owner_note: (m, e) => {
    const kept = (m.ownerNotes ?? []).filter((n) => n.id !== e.replaces);
    return {
      ...m,
      ownerNotes: [...kept, { at: e.at, id: e.id, text: e.text }],
    };
  },
  // Reopened, it is new to him again: a delivery mark older than this counts as none.
  reopened: (m, e) => ({
    ...without(m, "closed", "closingAskedAt", "closingRefs"),
    lifecycle: "open",
    reopenedAt: e.at,
  }),
  revised: (
    m,
    {
      at,
      body,
      by,
      id: _i,
      kind: _k,
      matterId: _m,
      opId: _o,
      refs,
      said: _s,
      ...read
    }
  ) => {
    const base = body === undefined ? m : without(m, "bodySuppressed");
    return {
      ...base,
      ...read,
      ...(body === undefined ? {} : { body, bodyAt: at, bodyBy: by }),
      ...(refs.length > 0 ? { sources: refs } : {}),
    };
  },
  split: (m, e) => ({
    ...m,
    splitInto: [...new Set([...m.splitInto, ...e.into])],
  }),
  step: (m, e) => ({
    ...m,
    steps: [
      ...m.steps,
      {
        ...(e.askAgainAt !== undefined && e.askAgainAt !== ""
          ? { askAgainAt: e.askAgainAt }
          : {}),
        id: e.id,
        owes: e.owes,
        refs: e.refs,
        text: e.text,
        ...(e.due !== undefined && e.due !== "" ? { due: e.due } : {}),
        ...(e.stepKind && { kind: e.stepKind }),
      },
    ],
  }),
  step_ended: (m, e) =>
    withWaits(
      {
        ...m,
        steps: m.steps.map((s) =>
          s.id === e.step ? { ...s, endedBy: e.by, ending: e.ending } : s
        ),
      },
      Object.fromEntries(
        Object.entries(m.waits ?? {}).filter(
          ([key, w]) => key !== e.step && w.stepId !== e.step
        )
      )
    ),
  step_reopened: (m, e) => ({
    ...m,
    steps: m.steps.map((s) => {
      if (s.id !== e.step) {
        return s;
      }
      const { endedBy: _b, ending: _e, ...owed } = s;
      return owed;
    }),
  }),
  // Independent per-wait updates/cancels (`waitId ?? watch.stepId ?? "default"`); unchanged keeps `since`.
  watch: (m, e) => {
    const key = e.waitId ?? e.watch?.stepId ?? "default";
    const prior: Record<string, NonNullable<MatterNow["watch"]>> = {
      ...(m.waits ?? (m.watch ? { default: m.watch } : {})),
    };
    if (e.watch === null) {
      return withWaits(
        m,
        Object.fromEntries(Object.entries(prior).filter(([k]) => k !== key))
      );
    }
    const { since = e.at, ...was } = prior[key] ?? {};
    const kept = Bun.deepEquals(was, e.watch) ? since : e.at;
    return withWaits(m, { ...prior, [key]: { ...e.watch, since: kept } });
  },
};

const withWaits = (
  m: MatterNow,
  waits: Record<string, NonNullable<MatterNow["watch"]>>
): MatterNow => {
  const entries = Object.entries(waits);
  const primary = waits.default ?? entries[0]?.[1];
  return {
    ...without(m, "waits", "watch"),
    ...(entries.length > 0 ? { waits } : {}),
    ...(primary ? { watch: primary } : {}),
  };
};

const openedOf = ({
  at,
  body,
  by,
  id: _i,
  kind: _k,
  matterId,
  opId: _o,
  said: _s,
  ...e
}: EventOf<"opened">): MatterNow => ({
  ...e,
  ...(body === undefined ? {} : { body, bodyAt: at, bodyBy: by }),
  control: "life",
  id: matterId,
  lastEventAt: at,
  lifecycle: "open",
  openedAt: at,
  revision: 1,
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
export type InstantOf = (ref: string) => string | undefined;

/** The records' own instants Life knows: a to-do item key's latest close in the ledger (`lastClosedAt`, which only moves forward, so a fold decides the same on every read) and each ledger line that ticked or removed one; other records none yet. The ledger is read once, at the first ask. */
export const recordInstantsNow = (): InstantOf => {
  let closes: Map<string, string> | undefined;
  return (ref) => {
    if (!closes) {
      const ledger = readLedger();
      closes = new Map([
        ...ledger.flatMap((l): [string, string][] =>
          isTickOrRemoval(l) ? [[l.id, l.at]] : []
        ),
        ...[...todoItemsOf(ledger).values()].flatMap(
          (it): [string, string][] =>
            it.lastClosedAt !== undefined && it.lastClosedAt !== ""
              ? [[it.key, it.lastClosedAt]]
              : []
        ),
      ]);
    }
    return closes.get(ref);
  };
};

/** Whether Life's event `e` passes his hold on its field (`hold`, his last event on it): never, but a close or closing after his reopen, or a step's ending after his reopen of that step (his Undo, then a re-tick), citing a raw record whose own instant (`instants`) is newer than his word (the safe reopen). */
const isPastHold = (e: MatterEvent, hold: MatterEvent, instants: InstantOf) =>
  ((hold.kind === "reopened" &&
    (e.kind === "closed" || e.kind === "closing")) ||
    (hold.kind === "step_reopened" && e.kind === "step_ended")) &&
  e.refs.some((r) => {
    const at = isDerivedRefOf(r.ref) ? undefined : instants(r.ref);
    return at !== undefined && Date.parse(at) > Date.parse(hold.at);
  });

/** Whether Life's close or closing of `m` rests only on the line that raised it (3A, root cause 1), Life's own readings beside it proving nothing: any other raw line may prove it, its instant shared too (a recording's turns can share one); a drop needs no new line. */
const isOnRaisingLineOnly = (m: MatterNow, e: MatterEvent) =>
  (e.kind === "closing" ||
    (e.kind === "closed" && e.ending === "done" && !e.why)) &&
  e.refs.every((r) => isDerivedRefOf(r.ref) || r.ref === m.primary.ref);

/** Whether `e` applies to `m` (none yet: only an `opened`), given his holds on its fields. */
function isValidForMatter(m: MatterNow, e: MatterEvent): boolean {
  switch (e.kind) {
    case "closed":
      return VALID.closed(m, e);
    case "closing":
      return VALID.closing(m, e);
    case "control":
      return VALID.control(m, e);
    case "merged_into":
      return VALID.merged_into(m, e);
    case "opened":
      return VALID.opened(m, e);
    case "owner_note":
      return VALID.owner_note(m, e);
    case "reopened":
      return VALID.reopened(m, e);
    case "revised":
      return VALID.revised(m, e);
    case "split":
      return VALID.split(m, e);
    case "step":
      return VALID.step(m, e);
    case "step_ended":
      return VALID.step_ended(m, e);
    case "step_reopened":
      return VALID.step_reopened(m, e);
    case "watch":
      return VALID.watch(m, e);
    default: {
      const unreachable: never = e;
      return unreachable;
    }
  }
}

function isAcceptedOf(
  m: MatterNow | undefined,
  e: MatterEvent,
  holds: readonly MatterEvent[],
  instants: InstantOf
) {
  const isValid = m ? isValidForMatter(m, e) : e.kind === "opened";
  return (
    isValid &&
    (e.by === "owner" ||
      (hasRawRef(e) &&
        !(m && isOnRaisingLineOnly(m, e)) &&
        holds.every((h) => isPastHold(e, h, instants))))
  );
}

/** One accepted event as the fold and the index keep it: who wrote it, its kind, its step, and the end event an Undo cites (`undoes`). */
export interface AcceptedMatterEvent {
  by: MatterEvent["by"];
  id: string;
  kind: MatterEvent["kind"];
  opId?: string;
  step?: string;
  undoes?: string;
}

/** A fold of the log so far: each matter as it stands, his holds by matter and field (`fieldsOf`), accepted events per matter, and the events refused. */
export interface MatterFold {
  /** Accepted event identities and Undo citations per matter, in log order (`revision` equals the list's length). */
  accepted: Map<string, AcceptedMatterEvent[]>;
  byId: Map<string, MatterNow>;
  /** His last event on a field, keyed `<matter id> <field>`. */
  holds: Map<string, MatterEvent>;
  refused: string[];
}

const acceptedEventOf = (e: MatterEvent): AcceptedMatterEvent => ({
  by: e.by,
  id: e.id,
  kind: e.kind,
  ...(e.opId !== undefined && e.opId !== "" ? { opId: e.opId } : {}),
  ...("step" in e && { step: e.step }),
  ...("undoes" in e && e.undoes !== undefined && e.undoes !== ""
    ? { undoes: e.undoes }
    : {}),
});

export const emptyMatterFold = (): MatterFold => ({
  accepted: new Map(),
  byId: new Map(),
  holds: new Map(),
  refused: [],
});

function applyExistingEvent(
  m: MatterNow,
  e: MatterEvent,
  holds: ReadonlyMap<string, MatterEvent>,
  instants: InstantOf,
  d: Deletions
): MatterNow {
  switch (e.kind) {
    case "closed":
      return APPLY.closed(m, e, d);
    case "closing":
      return APPLY.closing(m, e, d);
    case "control":
      return APPLY.control(m, e, d);
    case "merged_into":
      return APPLY.merged_into(m, e, d);
    case "opened":
      return m;
    case "owner_note":
      return APPLY.owner_note(m, e, d);
    case "reopened":
      return APPLY.reopened(m, e, d);
    case "revised":
      return APPLY.revised(m, e, d);
    case "split":
      return APPLY.split(m, e, d);
    case "step":
      return APPLY.step(m, e, d);
    case "step_ended":
      return foldStepEnded(m, e, holds, instants);
    case "step_reopened":
      return APPLY.step_reopened(m, e, d);
    case "watch":
      return APPLY.watch(m, e, d);
    default: {
      const unreachable: never = e;
      return unreachable;
    }
  }
}

function applyOneEvent(
  m: MatterNow | undefined,
  e: MatterEvent,
  holds: ReadonlyMap<string, MatterEvent>,
  instants: InstantOf,
  d: Deletions
): MatterNow {
  if (!m) {
    if (e.kind !== "opened") {
      throw new Error(`expected opened event for ${e.matterId}, got ${e.kind}`);
    }
    return openedOf(e);
  }
  const next = applyExistingEvent(m, e, holds, instants, d);
  // A look's own mark is no activity: a matter looked at each week still goes quiet.
  const isLookMark = e.kind === "revised" && e.lookedAt !== undefined;
  return {
    ...next,
    lastEventAt: isLookMark ? m.lastEventAt : e.at,
    revision: m.revision + 1,
  };
}

/** `events` (in log order) folded into `fold`, in place, and returned. The combining rule: his event on a field beats every later event of Life's (a model's, code's) on it until his next one on it (his hand-back gives control back), and his ending corrects Life's; Life's events rest on raw evidence (an opening's primary too), a close or closing on Life's needs a record newer than it by `instants`, the record's own instant; a merged matter is never reopened; an event that changes nothing valid is refused. Resumable: the matter index (`matter-index.ts`) folds only new lines. */
export function foldMatterEvents(
  fold: MatterFold,
  events: readonly MatterEvent[],
  instants: InstantOf,
  d: Deletions
) {
  const { accepted, byId, holds, refused } = fold;
  for (const e of events) {
    const m = byId.get(e.matterId);
    const keys = fieldsOf(e).map((f) => `${e.matterId} ${f}`);
    const held = keys.flatMap((k) => holds.get(k) ?? []);
    if (!isAcceptedOf(m, e, held, instants)) {
      refused.push(e.id);
      continue;
    }
    byId.set(
      e.matterId,
      withWritersOf(applyOneEvent(m, e, holds, instants, d), e)
    );
    const list = accepted.get(e.matterId);
    if (list) {
      list.push(acceptedEventOf(e));
    } else {
      accepted.set(e.matterId, [acceptedEventOf(e)]);
    }
    const isHandBack = e.kind === "control" && e.action === "hand_back";
    for (const k of e.by === "owner" ? keys : []) {
      if (isHandBack) {
        holds.delete(k);
      } else {
        holds.set(k, e);
      }
    }
  }
  return fold;
}

/** The matters `events` (in log order) make, and the ids of the events refused (`foldMatterEvents`). Pure. */
export function projectMatterEvents(
  events: readonly MatterEvent[],
  instants: InstantOf,
  d: Deletions
) {
  const { byId, refused } = foldVisibleMatterEvents(
    emptyMatterFold(),
    events,
    instants,
    d
  );
  return { matters: [...byId.values()], refused };
}

/** Whether `m` is open (not closing, closed, or merged). Pure. */
export const isOpenMatter = (m: Pick<MatterNow, "lifecycle" | "mergedInto">) =>
  m.lifecycle === "open" && (m.mergedInto ?? "") === "";
/** Whether `m` is closing (an indirect ending clue awaiting confirmation, not merged). Pure. */
export const isClosingMatter = (
  m: Pick<MatterNow, "lifecycle" | "mergedInto">
) => m.lifecycle === "closing" && (m.mergedInto ?? "") === "";
/** Whether `m` is affirmatively closed (not open, closing, merged, or missing). Pure. */
export const isClosedMatterNow = <
  T extends Pick<MatterNow, "lifecycle" | "mergedInto">,
>(
  m: T | null | undefined
): m is T =>
  m !== null &&
  m !== undefined &&
  m.lifecycle === "closed" &&
  (m.mergedInto ?? "") === "";
/** Whether `m` is still active in screening: open or closing, never closed or merged. Pure. */
export const isEligibleForMatterReview = (
  m: Pick<MatterNow, "lifecycle" | "mergedInto">
) => isOpenMatter(m) || isClosingMatter(m);
/** A step by its id or first ref, which owns it; later refs only cite evidence. */
export const stepOfRef = (m: MatterNow, ref: string) =>
  m.steps.find((s) => s.id === ref || s.refs[0]?.ref === ref);
const isOwed = (s: MatterNowStep) => !s.ending;
/** Open matters breaking the invariant: each must carry a watch, an owner step, or a live worker lease. Pure. */
export const uncarriedOpenMattersOf = (
  matters: readonly MatterNow[],
  hasLiveLease: (matterId: string) => boolean
) =>
  matters.filter(
    (m) =>
      isOpenMatter(m) &&
      !m.watch &&
      !m.steps.some((s) => s.owes === "owner" && isOwed(s)) &&
      !hasLiveLease(m.id)
  );
/** The log's events in order, each line parsed once per process (`readAppended`). */
export const readMatterLog = (file = MATTER_LOG): readonly MatterEvent[] =>
  readAppended(
    file,
    MatterEvent,
    (): MatterEvent[] => [],
    (all, e) => {
      all.push(e);
    }
  );
/** Every ref whose deletion changes `e` or its folded rejection list, for index invalidation. */
export const eventRefsOf = (e: MatterEvent) => [
  e.id,
  e.matterId,
  ...citedOfEvent(e),
  ...(e.kind === "control" && e.action === "reject_close"
    ? (e.rejectedRefs ?? [])
    : []),
];
/** Whether a deletion takes event `e`: its id, matter, or any cited record deleted/cut. */
export const isEventDeleted = (e: MatterEvent, d: Deletions) =>
  isGone(e.id, d) ||
  isGone(e.matterId, d) ||
  citedOfEvent(e).some((r) => isGone(r, d) || isCut(r, d));
/** Folds visible events in log order; deleting a `revised` prose body sets `bodySuppressed` instead of restoring stale prose. */
export function foldVisibleMatterEvents(
  fold: MatterFold,
  events: readonly MatterEvent[],
  instants: InstantOf,
  d: Deletions
) {
  for (const e of events) {
    if (isEventDeleted(e, d)) {
      if (e.kind === "revised" && e.body !== undefined) {
        const cur = fold.byId.get(e.matterId);
        if (cur) {
          fold.byId.set(e.matterId, {
            ...without(cur, "body", "bodyAt", "bodyBy"),
            bodySuppressed: true,
          });
        }
      }
      continue;
    }
    foldMatterEvents(fold, [e], instants, d);
  }
  return fold;
}

/** The log's events a deletion takes (`isReached` or holding deleted words). */
export const matterEventsReachedOf = (
  isReached: (ref: string) => boolean,
  holdsWords: (
    texts: readonly (string | null)[],
    refs: readonly string[],
    event: MatterEvent
  ) => boolean,
  file = MATTER_LOG
) =>
  readMatterLog(file).filter((e) => {
    const refs = "refs" in e ? e.refs : [];
    const quotes = refs.flatMap((r) =>
      r.quote !== undefined && r.quote !== "" ? [r.quote] : []
    );
    if (
      e.kind === "opened" &&
      e.primary.quote !== undefined &&
      e.primary.quote !== ""
    ) {
      quotes.push(e.primary.quote);
    }
    return (
      citedOfEvent(e).some(isReached) ||
      holdsWords([...wordsOfEvent(e), ...quotes, e.said ?? null], [], e)
    );
  });
