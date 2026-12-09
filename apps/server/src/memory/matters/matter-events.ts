import { appendJsonl, readAppended } from "../../core/files";
import { newId } from "../../core/hash";
import { InstructionId } from "../../records/fields";
import {
  type MatterClosureProof,
  MatterEvent,
  type MatterNow,
  type MatterNowStep,
} from "../../records/matter-event";
import { type Deletions, type HoldsDeleted, isCut, isGone } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { unsupportedNumbersOf } from "../quote-check";
import { isDerivedRefOf } from "../refs";
import { type FreshRead, isRawReadOf } from "./matter-support";

// A matter's events folded into `MatterNow` (#2443): the combining rule, the safe reopen, the display status and the
// open-matter invariant, all pure; the matter log (`memory/matter-log.jsonl`), its writers and its read. The log is the
// matters' one live store (#2443, E2b-2); `matter-versions.jsonl` is read-only history, read by the migration alone.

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
    case "step_reopened":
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
  notified: (m) => m.lifecycle !== "closed",
  opened: () => false,
  pin: () => true,
  // A merged matter stays where it went: its holder carries it.
  reopened: (m) => m.lifecycle !== "open" && !m.mergedInto,
  revised: () => true,
  split: () => true,
  step: (m) => m.lifecycle !== "closed",
  step_ended: (m, e) =>
    m.steps.some(
      (s) =>
        s.id === e.step &&
        (!s.ending || isCorrection(e.by, s.endedBy, s.ending === e.ending))
    ),
  step_reopened: (m, e) =>
    e.by === "owner" && m.steps.some((s) => s.id === e.step && s.ending),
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
    ...without(
      m,
      "closingRefs",
      "deferredAt",
      "heldSince",
      "snoozedUntil",
      "watch"
    ),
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
  closing: (m, e) => ({ ...m, closingRefs: e.refs, lifecycle: "closing" }),
  control: (m, e) => {
    if (e.action === "take") {
      return { ...m, control: "owner", heldSince: e.at };
    }
    if (e.action === "hand_back") {
      return { ...without(m, "heldSince"), control: "life" };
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
  // Shown to him: his snooze that ended and his Later from before it are spent.
  notified: (m, e) => ({
    ...without(
      m,
      ...(Date.parse(m.snoozedUntil ?? e.at) <= Date.parse(e.at)
        ? (["snoozedUntil"] as const)
        : []),
      ...(Date.parse(m.deferredAt ?? e.at) < Date.parse(e.at)
        ? (["deferredAt"] as const)
        : [])
    ),
    notified: { at: e.at, deadline: e.deadline, versions: e.versions },
  }),
  pin: (m, { pin }) => ({ ...m, [pin.field]: pin.value }),
  // Reopened, it is new to him again: shown afresh.
  reopened: (m) => ({
    ...without(m, "closed", "closingRefs", "notified"),
    lifecycle: "open",
  }),
  revised: (
    m,
    { at: _a, by: _b, id: _i, kind: _k, matterId: _m, refs, said: _s, ...read }
  ) => ({ ...m, ...read, sources: refs }),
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
        ...(e.stepKind && { kind: e.stepKind }),
      },
    ],
  }),
  step_ended: (m, e) => ({
    ...m,
    steps: m.steps.map(({ isClosing: _c, ...s }) =>
      s.id === e.step ? { ...s, endedBy: e.by, ending: e.ending } : s
    ),
  }),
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
  watch: (m, e) => ({ ...m, watch: { ...e.watch, since: e.at } }),
};

const openedOf = ({
  at,
  by: _b,
  id: _i,
  kind: _k,
  matterId,
  said: _s,
  ...e
}: EventOf<"opened">): MatterNow => ({
  ...e,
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

/**
 * Whether Life's close or closing of `m` rests only on the line that raised it (3A, root cause 1), Life's own readings
 * beside it proving nothing: any other raw line may prove it, its instant shared too (a recording's turns can share
 * one); a drop needs no new line.
 */
const isOnRaisingLineOnly = (m: MatterNow, e: MatterEvent) =>
  (e.kind === "closing" || (e.kind === "closed" && e.ending === "done")) &&
  e.refs.every((r) => isDerivedRefOf(r.ref) || r.ref === m.primary.ref);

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
      (hasRawRef(e) &&
        !(m && isOnRaisingLineOnly(m, e)) &&
        holds.every((h) => isPastHold(e, h, instantOf))))
  );
}

/** A fold of the log so far: each matter as it stands, his holds by matter and field (`fieldsOf`), the events refused. */
export interface MatterFold {
  byId: Map<string, MatterNow>;
  /** His last event on a field, keyed `<matter id> <field>`. */
  holds: Map<string, MatterEvent>;
  refused: string[];
}

export const emptyMatterFold = (): MatterFold => ({
  byId: new Map(),
  holds: new Map(),
  refused: [],
});

/**
 * `events` (in log order) folded into `fold`, in place, and returned. The combining rule: his event on a field (his
 * opening holds its goal and projects) beats every later event of Life's (a model's, code's) on it until his next one
 * on it (his hand-back gives control back), and his ending corrects Life's; Life's events rest on raw evidence (an
 * opening's primary too), a close or closing on another line than the one that raised it; after his reopen, a close of
 * Life's needs a record newer than it by `instantOf`, the record's own instant; a merged matter is never reopened; an
 * event that changes nothing valid is refused. Resumable: the open-matter index (`matter-index.ts`) folds only new lines.
 */
export function foldMatterEvents(
  fold: MatterFold,
  events: readonly MatterEvent[],
  instantOf: InstantOf
) {
  const { byId, holds, refused } = fold;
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
        ? { ...apply(m, e), lastEventAt: e.at, revision: m.revision + 1 }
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
  return fold;
}

/** The matters `events` (in log order) make, and the ids of the events refused (`foldMatterEvents`). Pure. */
export function projectMatterEvents(
  events: readonly MatterEvent[],
  instantOf: InstantOf
) {
  const { byId, refused } = foldMatterEvents(
    emptyMatterFold(),
    events,
    instantOf
  );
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

/** The log's events in order, each line parsed once per process (`readAppended`). */
export const readMatterLog = (file = MATTER_LOG) =>
  readAppended(
    file,
    MatterEvent,
    (last?: MatterEvent[]) => [...(last ?? [])],
    (all, e) => {
      all.push(e);
    }
  );

/** The raw records event `e` cites: its refs, an opening's primary. */
/**
 * The records event `e` rests on. His instruction a closure cites (`by`) is his rule, not evidence: deleting the rule
 * never undoes what it did, as ending it does not.
 */
const citedOf = (e: MatterEvent) => {
  if (e.kind === "opened") {
    return [e.primary.ref];
  }
  return "refs" in e
    ? e.refs.flatMap((r) =>
        InstructionId.safeParse(r.ref).success ? [] : [r.ref]
      )
    : [];
};

/** The words event `e` writes (a goal, a step, a watch), never his `said`. */
function wordsOf(e: MatterEvent): string[] {
  if (e.kind === "opened") {
    return [e.goal, e.title ?? "", e.matterKey ?? ""].filter(Boolean);
  }
  if (e.kind === "pin" && e.pin.field === "goal") {
    return [String(e.pin.value)];
  }
  if (e.kind === "step") {
    return [e.text];
  }
  if (e.kind === "revised") {
    const n = e.nextStep;
    return [
      e.title ?? "",
      e.matterKey ?? "",
      ...(n ? [n.text, n.waitsOn ?? "", n.context ?? ""] : []),
      ...(e.unknowns ?? []),
    ].filter(Boolean);
  }
  if (e.kind !== "watch") {
    return [];
  }
  const { expects, triggers, who } = e.watch;
  return [expects, who ?? "", ...triggers.flatMap((t) => t.text_matches ?? [])];
}

/**
 * Whether a deletion takes event `e`: its id (`matterEventsReachedOf`) or its matter deleted, or a record it cites
 * deleted or cut. Only that event goes: a matter whose opening goes goes whole, as nothing after it applies.
 */
export const isEventDeleted = (e: MatterEvent, d: Deletions) =>
  isGone(e.id, d) ||
  isGone(e.matterId, d) ||
  citedOf(e).some((r) => isGone(r, d) || isCut(r, d));

const NO_INSTANTS: InstantOf = () => undefined;

/**
 * The log's matters as they read now: its events less the ones a deletion takes (`isEventDeleted`), folded
 * (`projectMatterEvents`), with each record's own instant from `instantOf` (none known: Life never closes past his
 * reopen). The writer checks against this same read.
 */
// ponytail: folds the whole log per read (parsed once per process); reads of open matters go through the open-matter
// index (`matter-index.ts`), which folds only new lines.
export const projectMatterLog = (
  d: Deletions = deletionsNow(),
  instantOf: InstantOf = NO_INSTANTS,
  file = MATTER_LOG
) =>
  projectMatterEvents(
    readMatterLog(file).filter((e) => !isEventDeleted(e, d)),
    instantOf
  );

/**
 * The log's events a deletion takes by id (its door writes them among its refs): each citing a reached record (a fact
 * or a unit read from the deleted words too: `isReached`) or holding the deleted words in its own or his `said`.
 */
export const matterEventsReachedOf = (
  isReached: (ref: string) => boolean,
  holdsWords: HoldsDeleted,
  file = MATTER_LOG
) =>
  readMatterLog(file)
    .filter(
      (e) =>
        citedOf(e).some(isReached) ||
        holdsWords([...wordsOf(e), e.said ?? null], [])
    )
    .map((e) => e.id);

type Draft = MatterEvent extends infer E
  ? E extends MatterEvent
    ? Omit<E, "id">
    : never
  : never;

/** Why the writer refused an event. */
export type MatterEventRefusal =
  | "derived_only"
  | "no_such_matter"
  | "not_accepted"
  | "number_not_in_source"
  | "unverified";

/**
 * Why a model's event `e` on `m` doesn't rest on what its run read (`evidence`, prompts audit R1 and R2), or undefined:
 * no evidence given; a cited record, none read now as someone's own words or his record (`isRawReadOf`); a long number
 * in its words that neither `m`'s words, its year nor anything read now holds. His word is its own proof; code's is
 * its own match.
 */
function unsupportedEventOf(
  e: MatterEvent,
  m: MatterNow | undefined,
  evidence: ReadonlyMap<string, FreshRead> | undefined
): MatterEventRefusal | undefined {
  if (e.by !== "model") {
    return;
  }
  if (!evidence) {
    return "unverified";
  }
  const cited = citedOf(e);
  if (
    cited.length > 0 &&
    !cited.some((ref) => isRawReadOf(ref, evidence.get(ref)))
  ) {
    return "derived_only";
  }
  const known = m
    ? [
        m.goal,
        m.title ?? "",
        m.watch?.expects ?? "",
        ...m.steps.map((s) => s.text ?? ""),
      ]
    : [];
  const numbers = unsupportedNumbersOf(
    wordsOf(e),
    [...known, e.at.slice(0, 4)],
    [...evidence.values()].flatMap((r) => r.text ?? [])
  );
  return numbers.length > 0 ? "number_not_in_source" : undefined;
}

/**
 * Appends one event to the matter log, its id minted here, a single-line synchronous append, when it rests on its
 * evidence (`unsupportedEventOf`) and the log's own read accepts it (`projectMatterLog`: the combining rule, the safe
 * reopen, the raising line), so the writer and every read agree; a racing write is settled the same way at read.
 * Returns the matter as it now stands, or why it was refused (none: the log holds no such matter).
 */
export function appendMatterEvent(
  draft: Draft,
  opts: {
    d?: Deletions;
    /** What the run read: a model's event is refused without it. */
    evidence?: ReadonlyMap<string, FreshRead>;
    file?: string;
    instantOf?: InstantOf;
  } = {}
) {
  const { file = MATTER_LOG } = opts;
  const d = opts.d ?? deletionsNow();
  const event = MatterEvent.parse({ ...draft, id: newId("mev") });
  const instantOf = opts.instantOf ?? NO_INSTANTS;
  const kept = readMatterLog(file).filter((e) => !isEventDeleted(e, d));
  const before = projectMatterEvents(kept, instantOf).matters.find(
    (m) => m.id === event.matterId
  );
  if (!before && event.kind !== "opened") {
    return { refused: "no_such_matter" as const };
  }
  const unsupported = unsupportedEventOf(event, before, opts.evidence);
  if (unsupported) {
    return { refused: unsupported };
  }
  const after = projectMatterEvents([...kept, event], instantOf);
  if (after.refused.includes(event.id)) {
    return { refused: "not_accepted" as const };
  }
  appendJsonl(file, MatterEvent, [event]);
  return {
    event,
    isWritten: true,
    matter: after.matters.find((m) => m.id === event.matterId) as MatterNow,
  };
}

/**
 * Appends the events of one matter its legacy writer worked out (`legacyEventsOf`, `matter-carry.ts`), each only when
 * the log's own fold of that matter (`existing`, its kept events) accepts it: the legacy writers checked their words
 * against their sources already (`unsupportedOf`), so no run's evidence is asked again. The events written.
 */
export function appendCarriedEvents(
  existing: readonly MatterEvent[],
  events: readonly MatterEvent[],
  file = MATTER_LOG
) {
  const fold = foldMatterEvents(emptyMatterFold(), existing, NO_INSTANTS);
  const accepted = events.filter((e) => {
    foldMatterEvents(fold, [e], NO_INSTANTS);
    return !fold.refused.includes(e.id);
  });
  if (accepted.length > 0) {
    appendJsonl(file, MatterEvent, accepted);
  }
  return accepted;
}
