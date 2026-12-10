import { appendJsonl, readAppended } from "../../core/files";
import { newId } from "../../core/hash";
import { InstructionId } from "../../records/fields";
import {
  type MatterClosureProof,
  MatterEvent,
  type MatterNow,
  type MatterNowStep,
  type RawRef,
} from "../../records/matter-event";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import {
  type Deletions,
  type HoldsDeleted,
  isCut,
  isGone,
  sourceRefOf,
} from "../deletions";
import { deletionsNow, MATTER_LOG, readLedger } from "../memory-files";
import { messageSenderOf } from "../message-by-id";
import { unsupportedNumbersOf } from "../quote-check";
import { isDerivedRefOf } from "../refs";
import { type FreshRead, isRawReadOf } from "./matter-support";

// A matter's events folded into `MatterNow` (#2443): the combining rule, the safe reopen and the
// open-matter invariant, all pure; the matter log (`memory/matter-log.jsonl`), its writers and its read. The log is the
// matters' one live store; deletion previews match its events, and matter readers use its SQLite index.

type Kind = MatterEvent["kind"];
type EventOf<K extends Kind> = Extract<MatterEvent, { kind: K }>;

/** The fields an event sets, which his own event on them holds against Life's later ones. */
function fieldsOf(e: MatterEvent): string[] {
  switch (e.kind) {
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
      if (e.action === "dismissed") {
        return ["dismissed"];
      }
      if (e.action === "reject_close") {
        return ["rejectedClosures"];
      }
      if (e.action === "feedback") {
        return ["feedback"];
      }
      return ["snooze"];
    case "pin":
      return e.pin.field === "feedback" || e.pin.field === "rejectedClosures"
        ? [e.pin.field]
        : [];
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
  watch: (m, e) => m.lifecycle !== "closed" && (e.watch !== null || !!m.watch),
};

/** `m` without the given optional keys. Pure. */
const without = (m: MatterNow, ...keys: (keyof MatterNow)[]): MatterNow =>
  Object.fromEntries(
    Object.entries(m).filter(([k]) => !keys.includes(k as keyof MatterNow))
  ) as MatterNow;

const NON_ACTIONABLE_STEP_KINDS = new Set(["episode", "news"]);
const isActionableStepKind = (kind?: string) =>
  !(kind && NON_ACTIONABLE_STEP_KINDS.has(kind));

/**
 * Applies `step_ended` and fold-closes an open matter once its last actionable step ends, obeying the same guards as
 * `closed` (`rejectedClosures`, `isOnRaisingLineOnly`, and `isPastHold` after his reopen). Pure.
 */
function foldStepEnded(
  m: MatterNow,
  e: EventOf<"step_ended">,
  holds: ReadonlyMap<string, MatterEvent>,
  instants: InstantOf
): MatterNow {
  const steps = m.steps.map(({ isClosing: _c, ...s }) =>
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
    const rejected = new Set(m.rejectedClosures ?? []);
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
    ...without(
      next,
      "closingRefs",
      "deferredAt",
      "heldSince",
      "snoozedUntil",
      "watch"
    ),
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
  control: (m, e, d) => {
    if (e.action === "take") {
      return { ...m, control: "owner", heldSince: e.at };
    }
    if (e.action === "hand_back") {
      return { ...without(m, "heldSince"), control: "life" };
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
  legacy: (m, e) => ({ ...m, legacy: { file: e.file, rev: e.rev } }),
  merged_into: (m, e) => ({
    ...without(m, "watch"),
    lifecycle: "closed",
    mergedInto: e.into,
  }),
  // Retired: delivery marks are derived state (`matter-delivery.ts`); an old line changes nothing.
  notified: (m) => m,
  pin: (m, { pin }, d) => {
    if (pin.field === "feedback") {
      return { ...m, feedback: pin.value };
    }
    if (pin.field === "rejectedClosures") {
      return {
        ...m,
        rejectedClosures: [
          ...new Set([
            ...(m.rejectedClosures ?? []),
            ...pin.value.filter((ref) => !(isGone(ref, d) || isCut(ref, d))),
          ]),
        ],
      };
    }
    // Legacy `pin: goal` lines stay parseable and reachable by deletion (`wordsOf`), but are ignored at fold.
    return m;
  },
  // Reopened, it is new to him again: a delivery mark older than this counts as none.
  reopened: (m, e) => ({
    ...without(m, "closed", "closingRefs"),
    lifecycle: "open",
    reopenedAt: e.at,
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
  watch: (m, e) =>
    e.watch
      ? { ...m, watch: { ...e.watch, since: e.at } }
      : without(m, "watch"),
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
 * The records' own instants Life knows: a to-do item key's latest close in the ledger (`lastClosedAt`, which only moves
 * forward, so a fold decides the same on every read); other records none yet. The ledger is read once, at the first ask.
 */
export const recordInstantsNow = (): InstantOf => {
  let closes: Map<string, string> | undefined;
  return (ref) => {
    closes ??= new Map(
      [...todoItemsOf(readLedger()).values()].flatMap((it) =>
        it.lastClosedAt ? [[it.key, it.lastClosedAt]] : []
      )
    );
    return closes.get(ref);
  };
};

/**
 * Whether Life's event `e` passes his hold on its field (`hold`, his last event on it): never, but a close or closing
 * after his reopen, or a step's ending after his reopen of that step (his Undo, then a re-tick), citing a raw record
 * whose own instant (`instants`) is newer than his word (the safe reopen).
 */
const isPastHold = (e: MatterEvent, hold: MatterEvent, instants: InstantOf) =>
  ((hold.kind === "reopened" &&
    (e.kind === "closed" || e.kind === "closing")) ||
    (hold.kind === "step_reopened" && e.kind === "step_ended")) &&
  e.refs.some((r) => {
    const at = isDerivedRefOf(r.ref) ? undefined : instants(r.ref);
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
  instants: InstantOf
) {
  const isValid = m
    ? (VALID[e.kind] as (m: MatterNow, e: MatterEvent) => boolean)(m, e)
    : e.kind === "opened";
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
  ...("step" in e && { step: e.step }),
  ...("undoes" in e && e.undoes && { undoes: e.undoes }),
});

export const emptyMatterFold = (): MatterFold => ({
  accepted: new Map(),
  byId: new Map(),
  holds: new Map(),
  refused: [],
});

function applyOneEvent(
  m: MatterNow | undefined,
  e: MatterEvent,
  holds: ReadonlyMap<string, MatterEvent>,
  instants: InstantOf,
  d: Deletions
): MatterNow {
  if (!m) {
    return openedOf(e as EventOf<"opened">);
  }
  const apply = APPLY[e.kind as Exclude<Kind, "opened">] as (
    cur: MatterNow,
    ev: MatterEvent,
    del: Deletions
  ) => MatterNow;
  const next =
    e.kind === "step_ended"
      ? foldStepEnded(m, e, holds, instants)
      : apply(m, e, d);
  return { ...next, lastEventAt: e.at, revision: m.revision + 1 };
}

/**
 * `events` (in log order) folded into `fold`, in place, and returned. The combining rule: his event on a field beats
 * every later event of Life's (a model's, code's) on it until his next one on it (his hand-back gives control back),
 * and his ending corrects Life's; Life's events rest on raw evidence (an opening's primary too), a close or closing on
 * Life's needs a record newer than it by `instants`, the record's own instant; a merged matter is never reopened; an
 * event that changes nothing valid is refused. Resumable: the matter index (`matter-index.ts`) folds only new lines.
 */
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
    byId.set(e.matterId, applyOneEvent(m, e, holds, instants, d));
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
  const { byId, refused } = foldMatterEvents(
    emptyMatterFold(),
    events,
    instants,
    d
  );
  return { matters: [...byId.values()], refused };
}

/** Whether `m` is open (not closing, closed, or merged). The one "is open" predicate. Pure. */
export const isOpenMatter = (m: Pick<MatterNow, "lifecycle" | "mergedInto">) =>
  m.lifecycle === "open" && !m.mergedInto;

/** A step by its id or first ref, which owns it; later refs only cite evidence. */
export const stepOfRef = (m: MatterNow, ref: string) =>
  m.steps.find((s) => s.id === ref || s.refs[0]?.ref === ref);

/** Whether `m` is closing (an indirect ending clue awaiting confirmation, not merged). Pure. */
export const isClosingMatter = (
  m: Pick<MatterNow, "lifecycle" | "mergedInto">
) => m.lifecycle === "closing" && !m.mergedInto;

/** A step still owed: not ended, nor ended on an unconfirmed clue. */
const isOwed = (s: MatterNowStep) => !(s.ending || s.isClosing);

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
      isOpenMatter(m) &&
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

/**
 * The records event `e` rests on. His instruction a closure cites (`by`) is his rule, not evidence: deleting the rule
 * never undoes what it did, as ending it does not.
 */
const citedOf = (e: MatterEvent): string[] => {
  const refs = "refs" in e ? e.refs : [];
  if (e.kind === "opened") {
    refs.push(e.primary);
  }
  return refs
    .flatMap((r) =>
      InstructionId.safeParse(r.ref).success
        ? []
        : [r.ref, sourceRefOf(r.channel, r.ref)]
    )
    .filter((r): r is string => Boolean(r));
};

/** The words event `e` writes, never its cited quotes or `said`. */
function wordsOf(e: MatterEvent): string[] {
  if (e.kind === "opened") {
    return [e.goal, e.title, e.matterKey].filter((word): word is string =>
      Boolean(word)
    );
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
  if (e.kind !== "watch" || !e.watch) {
    return [];
  }
  const { expects, triggers, who } = e.watch;
  return [expects, who ?? "", ...triggers.flatMap((t) => t.text_matches ?? [])];
}

/** Every ref whose deletion changes `e` or its folded rejection list, for index invalidation. */
export const eventRefsOf = (e: MatterEvent) => [
  e.id,
  e.matterId,
  ...citedOf(e),
  ...(e.kind === "control" && e.action === "reject_close"
    ? (e.rejectedRefs ?? [])
    : []),
  ...(e.kind === "pin" && e.pin.field === "rejectedClosures"
    ? e.pin.value
    : []),
];

/**
 * Whether a deletion takes event `e`: its id (`matterEventsReachedOf`) or its matter deleted, or a record it cites
 * deleted or cut. Only that event goes: a matter whose opening goes goes whole, as nothing after it applies.
 */
export const isEventDeleted = (e: MatterEvent, d: Deletions) =>
  isGone(e.id, d) ||
  isGone(e.matterId, d) ||
  citedOf(e).some((r) => isGone(r, d) || isCut(r, d));

/**
 * The log's matters as they read now: its events less the ones a deletion takes (`isEventDeleted`), folded
 * (`projectMatterEvents`), with each record's own instant from `instants` (`recordInstantsNow`: unknown, Life never
 * ends past his reopen). The writer checks against this same read.
 */
// ponytail: folds the whole log per read (parsed once per process); reads of open matters go through the matter
// index (`matter-index.ts`), which folds only new lines.
export const projectMatterLog = (
  d: Deletions = deletionsNow(),
  instants: InstantOf = recordInstantsNow(),
  file = MATTER_LOG
) =>
  projectMatterEvents(
    readMatterLog(file).filter((e) => !isEventDeleted(e, d)),
    instants,
    d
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
    .filter((e) => {
      const refs = "refs" in e ? e.refs : [];
      const quotes = refs.flatMap((r) => (r.quote ? [r.quote] : []));
      if (e.kind === "opened" && e.primary.quote) {
        quotes.push(e.primary.quote);
      }
      return (
        citedOf(e).some(isReached) ||
        holdsWords([...wordsOf(e), ...quotes, e.said ?? null], [])
      );
    })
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

/** `r` (a ref, or a source as a matter holds it, citing `ref`) with its message's sender (`by`, `messageSenderOf`) when it has none. */
export function withSenderOf<R extends { by?: string }>(
  r: R,
  ref: string,
  senderOf = messageSenderOf
): R {
  const by = r.by ?? senderOf(ref);
  return by ? { ...r, by } : r;
}

/** Event `e` (parsed, or a stored line as read) with each message it cites carrying its sender (`withSenderOf`). */
export function withSendersOf<E extends object>(
  e: E,
  senderOf = messageSenderOf
): E {
  const of = (r: RawRef) => withSenderOf(r, r.ref, senderOf);
  return {
    ...e,
    ...("primary" in e && { primary: of(e.primary as RawRef) }),
    ...("refs" in e && Array.isArray(e.refs) && { refs: e.refs.map(of) }),
  };
}

/**
 * Appends one event to the matter log, each message it cites with its sender (`withSendersOf`), its id minted here, a single-line synchronous append, when it rests on its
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
    /** Each record's own instant, for tests alone: Life reads `recordInstantsNow`. */
    instantOf?: InstantOf;
  } = {}
) {
  const { file = MATTER_LOG } = opts;
  const d = opts.d ?? deletionsNow();
  const event = withSendersOf(
    MatterEvent.parse({ ...draft, id: newId("mev") })
  );
  const instants = opts.instantOf ?? recordInstantsNow();
  const kept = readMatterLog(file).filter((e) => !isEventDeleted(e, d));
  const before = projectMatterEvents(kept, instants, d).matters.find(
    (m) => m.id === event.matterId
  );
  if (!before && event.kind !== "opened") {
    return { refused: "no_such_matter" as const };
  }
  const unsupported = unsupportedEventOf(event, before, opts.evidence);
  if (unsupported) {
    return { refused: unsupported };
  }
  const after = projectMatterEvents([...kept, event], instants, d);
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
