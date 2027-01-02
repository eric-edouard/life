import { DAY } from "../../core/clock";
import type { Episode } from "../../records/episode";
import type { LedgerEntry } from "../../records/ledger-entry";
import { entryLine, isListed, stands } from "../../records/ledger-entry";
import type { MatterLifecycle } from "../../records/matter-event";
import type { Observation } from "../../records/observation";
import { KEEP_AT, TOP_AT } from "../../records/unit";
import type { LedgerTodoItem } from "../../todo-list/todo-items-from-ledger";
import {
  isOpenTodoItem,
  isTickedOrRemoved,
} from "../../todo-list/todo-items-from-ledger";
import { OWNER } from "../identity/read-truth";
import { successorsOf } from "../observations/re-read-succession";
import { dayStart, localDate } from "../time/zone-store";
import { isClosingMatter, isOpenMatter } from "./matter-events";

// Derive steps from current records. An unfinished to-do, promise or wait keeps its matter open.
// Matters without those steps stay open until QUIET_DAYS after the last step and date.
// Unassigned owner steps appear individually outside the book. matters.ts adds pins.

const STATUSES = [
  "done",
  "closing",
  "waiting_on_someone",
  "moving",
  "stuck",
  "dormant",
] as const;
type MatterStatus = (typeof STATUSES)[number];

/** A step in this many days or less: the matter is moving. */
const MOVING_DAYS = 14;
/** An open step's date passed this many days ago or less: the matter is stuck; an older one has no say (nor is it a your move card's deadline). */
export const STUCK_DAYS = 30;

/** Days without activity before a step-less matter goes quiet. */
export const QUIET_DAYS = 7;

type StepObservation = Pick<
  Observation,
  | "about"
  | "area"
  | "at"
  | "date"
  | "id"
  | "importance"
  | "modality"
  | "quote"
  | "speaker"
  | "subjects"
  | "text"
  | "type"
  | "unit"
  | "when"
> & { succeeds?: readonly string[] };
type StepTodoItem = Pick<
  LedgerTodoItem,
  "at" | "closedAt" | "fields" | "key" | "ref"
>;
interface Line {
  areas: readonly string[];
  id: string;
  name: string;
  projects: readonly string[];
  steps: readonly { ref: string }[];
}

/** The records a matter's steps are read from, as they stand today. */
export interface MatterRecords {
  /** Each unit's episode (`readBy`). */
  episodeOf: ReadonlyMap<string, Episode>;
  /** A person ref that is a mail sender no one answers: a no-reply address or his agents' reports (`isMailerHandle`). */
  isMailer: (ref: string) => boolean;
  ledger: readonly LedgerEntry[];
  observations: readonly StepObservation[];
  /** Who a person ref is as of today (`People.refOf`). */
  refOf: (ref: string) => string;
  /** The observations that ended for sure, by id: replaced by a newer one (`replacedBy`) or said outdated (`why`, his or an agent's note, null when either observation was deleted; `dropped`, his Drop); `at`, the instant of that evidence. */
  retired: ReadonlyMap<
    string,
    { at: string; dropped?: true; replacedBy?: string; why: string | null }
  >;
  /** Every to-do item the ledger holds, open or not. */
  todoItems: readonly StepTodoItem[];
}

/** How a step ended, and when (`at`, the instant of the evidence, never of the run that found it): its observation retired (replaced, or a word that it is done), its to-do item ticked or removed, or a link (`quote`: the later step's words), not yet his word. `dropped`: it won't be done (his Drop, or the item removed from his list), not done. */
type StepEnding = { at: string } & (
  | { by: "record"; dropped?: true; replacedBy?: string; why: string | null }
  | { by: "todo_item"; dropped?: true }
  | { by: "link"; quote: string }
);

export interface MatterStepNow {
  /** Model-chosen return time for when Life should ask again on this step, when set on the stored step. */
  askAgainAt?: string;
  at: string;
  /** A step made from a message, its sender as its source keeps it (`StoredMatterSource.by`); none otherwise. */
  by?: string;
  /** A step made from a matter's source: that source's channel. */
  channel?: string;
  day: string;
  /** How it ended; none while it is open (or for an episode or a list entry, which never end). */
  ending?: StepEnding;
  kind: "episode" | "ledger" | "todo_item" | Observation["type"];
  priority?: string;
  quote: string;
  ref: string;
  text: string;
  urgent?: boolean;
  when?: string;
  /** The one person a step is with: an observation's speaker when not him, else the first person it names; an episode's first person taking part. */
  with?: string;
}

/** A matter line read through the records on `today` (`matterOf`), his pins not applied: what the book (`MatterView`) and an owner step are read from. */
export interface MatterReading {
  areas: string[];
  /** An open step he said himself: his to-do item, or an observation he spoke (`isOneOfHis`). */
  hasOwnOpenStep: boolean;
  id: string;
  lifecycle: MatterLifecycle;
  name: string;
  /** The newest open step: a record, never what to do (that is `nextStep`). */
  newestOpenStep?: MatterStepNow;
  /** Its to-dos, promises, waits and to-do items with no ending, oldest first. */
  openSteps: MatterStepNow[];
  /** Whom he owes: who asked, or whom he promised. */
  owedTo: string[];
  projects: string[];
  status: MatterStatus;
  steps: MatterStepNow[];
  waitingOn: string[];
  /** Every other person its current steps are with (`matterOf`): its open steps, or every step of one with nothing to do. */
  with: string[];
}

/** The steps that can be open: a to-do, a promise, a wait, a to-do item. */
const ACTIONABLE: MatterStepNow["kind"][] = [
  "promise",
  "to_do",
  "todo_item",
  "waiting_on_someone",
];
/** Whether a step of `kind` can be open (`ACTIONABLE`), whatever record holds it. */
export const isActionable = (kind: string) =>
  (ACTIONABLE as readonly string[]).includes(kind);
const isPerson = (r: string) =>
  r.startsWith("person:") || r.startsWith("unknown:");
const uniq = <T>(list: T[]) => [...new Set(list)];
export const daysFrom = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);
/** An episode's instant, like an observation's: its local start in the zone of that day, else the day's start (before the day's timed steps). */
export const episodeAt = (m: Pick<Episode, "day" | "start">) => {
  const hm = m.start?.slice(11, 16);
  return dayStart(
    m.day,
    undefined,
    hm !== undefined && hm !== "" ? hm : undefined
  )
    .toISOString()
    .replace(".000", "");
};
/** Whether a step ended. */
export const isEnded = (s: Partial<Pick<MatterStepNow, "ending">>) =>
  s.ending !== undefined;
/** Whether a step is open: one that can be (`ACTIONABLE`) and has not ended. */
export const isOpenStep = (s: Pick<MatterStepNow, "ending" | "kind">) =>
  isActionable(s.kind) && !isEnded(s);
/** The steps that say who a matter is with now: its open ones, or all of them when none can be open. */
export const currentStepsOf = <
  S extends Partial<Pick<MatterStepNow, "ending" | "kind">>,
>(
  steps: readonly S[]
): S[] => {
  const actionable = steps.filter(
    (s) => s.kind !== undefined && isActionable(s.kind)
  );
  return actionable.length > 0
    ? actionable.filter((s) => !isEnded(s))
    : [...steps];
};
/** Whether a step still waits on his word to end: open, or ended only by a link ("probably", until his word). */
const isOpenUntilHisWord = (s: MatterStepNow) =>
  isOpenStep(s.ending?.by === "link" ? { ...s, ending: undefined } : s);

/** What his word that it is done closes: the steps of `v` still waiting on it (`isOpenUntilHisWord`), or only `onlyStep` among them. */
export const openStepsOf = (
  v: { steps: readonly MatterStepNow[] },
  onlyStep?: string
) =>
  v.steps.filter(
    (s) =>
      isOpenUntilHisWord(s) && (onlyStep === undefined || s.ref === onlyStep)
  );

/** Whether a matter still waits on his word: open, or closing (a step only a link ended, or a direction reads it over). What a card can be on and his answer can close (`openStepsOf`). */
export const isAwaitingHisWord = (v: Pick<MatterReading, "lifecycle">) =>
  isOpenMatter(v) || isClosingMatter(v);

/** The lookups over the records, built once for every matter. */
function indexOf(rec: MatterRecords) {
  return {
    byId: new Map(rec.observations.map((o) => [o.id, o])),
    byRef: Map.groupBy(
      rec.todoItems.filter(
        (t): t is StepTodoItem & { ref: string } =>
          typeof t.ref === "string" && t.ref !== ""
      ),
      (t) => t.ref
    ),
    byUnit: Map.groupBy(rec.observations, (o) => o.unit),
    rec: {
      ...rec,
      ledger: rec.ledger.filter(
        (a) => a.instruction !== undefined && isListed(a) && stands(a)
      ),
    },
    successors: successorsOf(rec.observations),
    todo: new Map(rec.todoItems.map((t) => [t.key, t])),
  };
}
type Index = ReturnType<typeof indexOf>;

/** The records a matter line names: the episodes holding its unit steps (an observation step is itself and brings none), the observations (any placed, and those at `KEEP_AT` or more of its units), the to-do items (placed, or made from one of those observations). */
function recordsOf(line: Line, ix: Index) {
  const episodes = new Map<string, Episode>();
  const observations = new Map<string, StepObservation>();
  const items = new Map<string, StepTodoItem>();
  for (const ref of line.steps.flatMap((s) => [
    s.ref,
    ...(ix.successors.get(s.ref) ?? []),
  ])) {
    const observation = ix.byId.get(ref);
    // A unit step is a unit's ref and brings its episode; an observation step is the step itself.
    const episode = observation ? undefined : ix.rec.episodeOf.get(ref);
    const item = ix.todo.get(ref);
    if (episode) {
      episodes.set(episode.id, episode);
    }
    for (const o of ix.byUnit.get(ref) ?? []) {
      if (o.importance >= KEEP_AT) {
        observations.set(o.id, o);
      }
    }
    if (observation) {
      observations.set(ref, observation);
    }
    if (item) {
      items.set(ref, item);
    }
  }
  for (const id of observations.keys()) {
    for (const item of ix.byRef.get(id) ?? []) {
      // One his lists only lost adds no second step: its observation still stands (case lost-item-of-a-promise).
      if (isOpenTodoItem(item) || isTickedOrRemoved(item)) {
        items.set(item.key, item);
      }
    }
  }
  return {
    episodes: [...episodes.values()],
    items: [...items.values()],
    observations: [...observations.values()],
  };
}

/** Matter status from actual steps: ended, stuck on a due step/deadline, waiting on a wait, moving within `MOVING_DAYS`, else dormant. Silence alone never means stuck. */
export function statusOf(
  v: {
    deadline?: string;
    lifecycle: MatterLifecycle;
    openSteps: readonly MatterStepNow[];
    since: string;
    steps: readonly MatterStepNow[];
  },
  today: string
): MatterStatus {
  if (isClosingMatter(v)) {
    return "closing";
  }
  if (!isOpenMatter(v)) {
    return "done";
  }
  const newestOpen = v.openSteps.at(-1);
  const isRecentlyPassed = (day?: string) =>
    Boolean(
      typeof day === "string" &&
      day !== "" &&
      day < today &&
      daysFrom(day, today) <= STUCK_DAYS
    );
  const newestWhen = newestOpen?.when;
  if (
    (typeof newestWhen === "string" &&
      newestWhen !== "" &&
      newestWhen < today) ||
    isRecentlyPassed(v.deadline) ||
    v.openSteps.some((s) => isRecentlyPassed(s.when))
  ) {
    return "stuck";
  }
  if (newestOpen?.kind === "waiting_on_someone") {
    return "waiting_on_someone";
  }
  const newestDay = v.steps.at(-1)?.day ?? v.since;
  return daysFrom(newestDay, today) <= MOVING_DAYS ? "moving" : "dormant";
}

/** Current people roles and his own-step flag, after endings. Use open steps (all steps when none are actionable); episode cast never counts. */
export function rolesOf(
  steps: readonly MatterStepNow[],
  speakerOf: (ref: string) => string | undefined,
  refOf: (ref: string) => string
): Pick<MatterReading, "hasOwnOpenStep" | "owedTo" | "waitingOn" | "with"> {
  const openSteps = steps.filter(isOpenStep);
  const current = currentStepsOf(steps);
  const roleOf = (isRole: (s: MatterStepNow) => boolean) =>
    uniq(
      current.flatMap((s) =>
        typeof s.with === "string" && s.with !== "" && isRole(s)
          ? [refOf(s.with)]
          : []
      )
    );
  // A to-do is owed to its person only when that person asked it (its speaker), never to whom his own or his agent's names.
  const owedTo = roleOf(
    (s) =>
      s.kind === "promise" ||
      (s.kind === "to_do" && speakerOf(s.ref) === s.with)
  );
  const waitingOn = roleOf((s) => s.kind === "waiting_on_someone");
  return {
    hasOwnOpenStep: openSteps.some(
      (s) => s.kind === "todo_item" || speakerOf(s.ref) === OWNER
    ),
    owedTo,
    waitingOn,
    with: roleOf(() => true).filter(
      (r) => !(owedTo.includes(r) || waitingOn.includes(r))
    ),
  };
}

/** How a step ended, as the records say now: an observation retired. */
function endingOf(ref: string, rec: MatterRecords): StepEnding | undefined {
  const retired = rec.retired.get(ref);
  return retired && { by: "record", ...retired };
}

/** The steps of a matter's records, in time order. */
function stepsOf(
  { episodes, items, observations }: ReturnType<typeof recordsOf>,
  rec: MatterRecords
): MatterStepNow[] {
  const isSomeone = (r: string) =>
    r !== OWNER && isPerson(r) && !rec.isMailer(r);
  const person = (o: StepObservation) =>
    [o.speaker, ...o.subjects.filter((s) => s !== o.speaker)].find(isSomeone);
  const held = new Set(observations.map((o) => o.id));
  const made = new Set(items.map((t) => t.key));
  return [
    ...episodes.map((m): MatterStepNow => ({
      at: episodeAt(m),
      day: (m.start ?? m.day).slice(0, 10),
      kind: "episode",
      quote: m.what,
      ref: m.id,
      text: m.title,
      with: m.people.find((p) => p.role !== "told" && isSomeone(p.ref))?.ref,
    })),
    ...observations.map((o): MatterStepNow => ({
      at: o.at,
      day: o.date,
      ending: endingOf(o.id, rec),
      kind: o.type,
      quote: o.quote,
      ref: o.id,
      text: o.text,
      when: o.when ?? undefined,
      with: person(o),
    })),
    ...items.map(({ at, closedAt, fields: f, key }): MatterStepNow => {
      const title = typeof f.title === "string" ? f.title : "";
      return {
        at,
        day: localDate(at),
        // One his lists only lost has not ended: he may still owe it (case lost-item-step-stays-open).
        ending: isTickedOrRemoved({ fields: f })
          ? {
              at: closedAt ?? at,
              by: "todo_item",
              // Removed without being ticked: dropped; ticked, then cleared from his list: still done.
              ...(f.deleted === true && f.completed !== true
                ? { dropped: true as const }
                : {}),
            }
          : undefined,
        kind: "todo_item",
        priority: typeof f.priority === "string" ? f.priority : undefined,
        quote: title,
        ref: key,
        text: title,
        urgent: Boolean(f.urgent) || Boolean(f.flagged),
        when:
          typeof f.due === "string" && f.due.length > 0
            ? f.due.slice(0, 10)
            : undefined,
      };
    }),
    ...rec.ledger
      .filter(
        (a) =>
          a.instruction !== undefined &&
          held.has(a.instruction.ref) &&
          !made.has(a.id)
      )
      .map((a): MatterStepNow => ({
        at: a.at,
        day: localDate(a.at),
        kind: "ledger",
        quote: a.instruction?.quote ?? "",
        ref: a.id,
        text: entryLine(a),
      })),
  ].toSorted((a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at));
}

/** Shared 7-day quiet rule: true when any day (`YYYY-MM-DD`) or ISO instant is within `QUIET_DAYS` of `today`. */
export const isActiveWithinQuietDays = (
  dates: readonly (string | null | undefined)[],
  today: string
) =>
  dates.some((d) => {
    if (typeof d !== "string" || d === "") {
      return false;
    }
    const day = d.length === 10 ? d : localDate(d);
    return daysFrom(day, today) <= QUIET_DAYS;
  });

/** Whether a matter with nothing to do is still going on `today`: a step or a date within `QUIET_DAYS`. */
const isGoingOn = (steps: MatterStepNow[], today: string) =>
  isActiveWithinQuietDays(
    steps.flatMap((s) => [s.day, s.when]),
    today
  );

/** Resolve a matter's chronological steps, roles, projects, status and newest open step for today; null when its records are gone. */
export function matterOf(
  line: Line,
  ix: Index,
  today: string
): MatterReading | null {
  const { rec } = ix;
  const records = recordsOf(line, ix);
  const steps = stepsOf(records, rec);
  const newest = steps.at(-1);
  if (!newest) {
    return null;
  }
  const openSteps = steps.filter(isOpenStep);
  const hasAction = steps.some((s) => isActionable(s.kind));
  const lifecycle: MatterLifecycle = (
    hasAction ? openSteps.length > 0 : isGoingOn(steps, today)
  )
    ? "open"
    : "closed";
  const newestOpenStep = openSteps.at(-1);
  return {
    areas: uniq([
      ...line.areas,
      ...records.observations.flatMap((o) =>
        typeof o.area === "string" && o.area !== "" ? [o.area] : []
      ),
    ]),
    ...rolesOf(steps, (ref) => ix.byId.get(ref)?.speaker, rec.refOf),
    id: line.id,
    lifecycle,
    name: line.name,
    newestOpenStep,
    openSteps,
    projects: uniq([
      ...line.projects,
      ...records.observations.flatMap((o) =>
        o.subjects
          .filter((s) => s.startsWith("project:"))
          .map((s) => s.slice(8))
      ),
    ]),
    status: statusOf({ lifecycle, openSteps, since: newest.day, steps }, today),
    steps,
  };
}

/** Everyone a matter involves, by role: whom he owes, whom he waits on, who else is with it. */
export const matterPeopleOf = (
  v: Pick<MatterReading, "owedTo" | "waitingOn" | "with">
) => uniq([...v.owedTo, ...v.waitingOn, ...v.with]);

/** Running: open and not dormant. What `read_matters` lists. */
export const isOpenAndNotDormant = (
  v: Pick<MatterReading, "lifecycle" | "status">
) => isOpenMatter(v) && v.status !== "dormant";

/** What makes a lone observation an owner step: any unconditional promise or to-do of his; waits require top importance. It is read, never carded (owner, 22 Dec 2026). Conditional promises owe nothing yet (`conditional-promise-no-matter`). `includeToldTodos` (the night look only) also takes unconditional `to_do`s about him said by someone else, cost-bounded to `when` today or later or recorded in the last `QUIET_DAYS`. */
const isOpenKind = (
  o: StepObservation,
  today: string,
  includeToldTodos = false
) =>
  o.modality !== "conditional" &&
  (o.type === "promise" ||
    (o.type === "to_do" &&
      (o.speaker === OWNER ||
        // Cost bound (not a judgment): skip old told to-dos unless dated today or later, or recorded in the last QUIET_DAYS.
        (includeToldTodos &&
          o.about === OWNER &&
          ((o.when !== null && o.when >= today) ||
            isActiveWithinQuietDays([o.at], today))))) ||
    (o.type === "waiting_on_someone" && o.importance === TOP_AT));

/** A matter as its finder finds it: its id and its steps. */
export interface FoundMatter {
  id: string;
  steps: readonly { ref: string }[];
}

/** Find by most held refs, then `prefer`, then fewest steps, then the earliest ref's first holder. Built once for repeated packet lookups. */
export function matterFinderOf<V extends FoundMatter>(book: readonly V[]) {
  const holders = new Map<string, V[]>();
  for (const v of book) {
    for (const ref of new Set([v.id, ...v.steps.map((s) => s.ref)])) {
      const held = holders.get(ref) ?? [];
      held.push(v);
      holders.set(ref, held);
    }
  }
  return (refs: readonly string[], prefer?: string) => {
    const held = new Map<V, number>();
    for (const ref of new Set(refs)) {
      for (const v of holders.get(ref) ?? []) {
        held.set(v, (held.get(v) ?? 0) + 1);
      }
    }
    let best: [V, number] | undefined;
    for (const [v, n] of held) {
      // On a tie of the most held: the one picked (`prefer`), then the fewest steps.
      const byPick = Number(v.id === prefer) - Number(best?.[0].id === prefer);
      if (
        !best ||
        n > best[1] ||
        (n === best[1] &&
          (byPick > 0 ||
            (byPick === 0 && v.steps.length < best[0].steps.length)))
      ) {
        best = [v, n];
      }
    }
    return best?.[0];
  };
}

/** The matter `refs` name (`matterFinderOf`, `prefer` its tie-breaker), for one lookup. */
export const matterOfSteps = <V extends FoundMatter>(
  book: readonly V[],
  refs: readonly string[],
  prefer?: string
) => matterFinderOf(book)(refs, prefer);

/** Every matter `lines` name as its records read on `today` (`matterOf`), his pins not applied: the book's step reading (`matterBookOf`). Pure. */
export function matterReadingsOf(
  lines: readonly Line[],
  rec: MatterRecords,
  today: string
) {
  const ix = indexOf(rec);
  return lines.flatMap((l) => matterOf(l, ix, today) ?? []);
}

/** Unheld owner observations/to-do items as single-step owner rows, joining an item to its observation. These appear beside the book and end on retirement or his word. */
export function ownerStepsOf(
  rec: MatterRecords,
  held: ReadonlySet<string>,
  today: string,
  opts?: { includeToldTodos?: boolean }
) {
  const ix = indexOf(rec);
  const taken = new Set(held);
  const one = (id: string, name: string) => {
    const r = matterOf(
      {
        areas: [],
        id,
        name: name.slice(0, 120),
        projects: [],
        steps: [{ ref: id }],
      },
      ix,
      today
    );
    if (!r || r.steps.some((s) => held.has(s.ref))) {
      return [];
    }
    for (const s of r.steps) {
      taken.add(s.ref);
    }
    return isOpenMatter(r) ? [r] : [];
  };
  const observations = rec.observations
    .filter(
      (o) =>
        isOpenKind(o, today, opts?.includeToldTodos) &&
        !taken.has(o.id) &&
        !rec.retired.has(o.id)
    )
    .flatMap((o) => one(o.id, o.text));
  const items = rec.todoItems
    .filter((t) => isOpenTodoItem(t) && !taken.has(t.key))
    .flatMap((t) =>
      one(t.key, typeof t.fields.title === "string" ? t.fields.title : "")
    );
  return [...observations, ...items];
}

/** A closed matter's step that ended last among its to-dos, promises, waits and to-do items; none while it is open. Pure. */
export const lastEndedStepOf = (
  v: Pick<MatterReading, "lifecycle" | "steps">
) =>
  isOpenMatter(v)
    ? undefined
    : v.steps
        .filter((s) => isActionable(s.kind) && s.ending !== undefined)
        .toSorted((a, b) =>
          (a.ending?.at ?? "").localeCompare(b.ending?.at ?? "")
        )
        .at(-1);

/** Closed outcome from the latest ended step, else newest step/closed instant after quiet closure or deletion. Closing stays closing; last Drop means dropped, else done. Open matters have none. */
export function matterEndOf(
  v: Pick<MatterReading, "lifecycle" | "openSteps" | "status" | "steps"> & {
    closedAt?: string;
  }
) {
  if (isOpenMatter(v)) {
    return undefined;
  }
  const ending = lastEndedStepOf(v)?.ending;
  const isDropped =
    ending !== undefined && "dropped" in ending && ending.dropped === true;
  const at =
    ending && v.openSteps.length === 0
      ? ending.at
      : (v.steps.at(-1)?.at ?? v.closedAt);
  let outcome: "done" | "dropped" | "closing" = isDropped ? "dropped" : "done";
  if (v.status === "closing") {
    outcome = "closing";
  }
  return { ...(typeof at === "string" && at !== "" && { at }), outcome };
}
