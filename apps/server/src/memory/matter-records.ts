import type { Episode } from "../records/episode";
import type { LedgerEntry } from "../records/ledger-entry";
import type { Link } from "../records/link";
import type {
  DirectionPin,
  IconPin,
  ImportantPin,
  Matter,
  ProjectPin,
} from "../records/matter";
import type { Observation } from "../records/observation";
import { KEEP_AT } from "../records/unit";
import type { LedgerTodoItem } from "../todo-list/todo-items-from-ledger";
import { locate } from "./quote-check";
import { offeredNowOf, successorsOf } from "./re-read-succession";
export type StepObservation = Pick<
  Observation,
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
export type Line = Pick<Matter, "areas" | "id" | "name" | "projects"> & {
  steps: Pick<Matter["steps"][number], "ref">[];
};

/** The records a matter's steps are read from, as they stand today. */
export interface MatterRecords {
  /** Every record id as it stands now: observations and episodes (what a link's two ends must be). */
  current: ReadonlySet<string>;
  /** The directions pinned to matters' steps: Life's drafts (memory/matter-directions.jsonl) and his word (`matter-direction`). */
  directions: readonly DirectionPin[];
  /** Each unit's episode (`readBy`). */
  episodeOf: ReadonlyMap<string, Episode>;
  /** Meetings whose pending follow-ups his whole-matter Done or Drop explicitly closed. */
  followupsClosed?: ReadonlyMap<string, { at: string; dropped?: boolean }>;
  /** His icons, a key or null (Life picks again), pinned to matters' steps (`matter-icon`). */
  icons: readonly IconPin[];
  /** His important marks, on or off, pinned to matters' steps (`matter-important`). */
  important: readonly ImportantPin[];
  /** A person ref that is a mail sender no one answers: a no-reply address or his agents' reports (`isMailerHandle`). */
  isMailer: (ref: string) => boolean;
  ledger: readonly LedgerEntry[];
  /** The links' endings not yet his word (`endingsRead`), by the observation they end: it ends "probably". `at`: the later record's instant. */
  linkEndings: ReadonlyMap<
    string,
    {
      at: string;
      judgedAt?: string;
      later: string;
      quote: string;
      relation?: Link["relation"];
      followups?: string[];
    }
  >;
  moves?: ReadonlyMap<string, { at: string; judgedAt?: string; when?: string }>;
  observations: readonly StepObservation[];
  /** His word of which project a matter is of, pinned to its steps (`matter-project`). */
  projects: readonly ProjectPin[];
  /** Who a person ref is as of today (`People.refOf`). */
  refOf: (ref: string) => string;
  /** When he rejected a proposed ending, including on a previous reading of the step. */
  refusedAt?: ReadonlyMap<string, string>;
  /** The observations that ended for sure, by id: replaced by a newer one (`replacedBy`) or said outdated (`why`, his or an agent's note; `dropped`, his Drop); `at`, the instant of that evidence. */
  retired: ReadonlyMap<
    string,
    { at: string; dropped?: true; replacedBy?: string; why: string }
  >;
  /** Every to-do item the ledger holds, open or not. */
  todoItems: readonly StepTodoItem[];
}

/** The lookups over the records, built once for every matter. `offered`: every record a matters call was shown (`mattersNow`). */
export function indexOf(rec: MatterRecords, offered: ReadonlySet<string>) {
  return {
    byId: new Map(rec.observations.map((o) => [o.id, o])),
    byRef: Map.groupBy(
      rec.todoItems.filter((t) => t.ref),
      (t) => t.ref as string
    ),
    byUnit: Map.groupBy(rec.observations, (o) => o.unit),
    episodesById: new Map([...rec.episodeOf.values()].map((e) => [e.id, e])),
    offered: offeredNowOf(offered, rec.observations),
    rec,
    successors: successorsOf(rec.observations),
    todo: new Map(rec.todoItems.map((t) => [t.key, t])),
  };
}
export type MatterIndex = ReturnType<typeof indexOf>;

/** The records a matter line names: the episodes holding its unit steps (an observation step is itself and brings none), the observations (any placed, and those at `KEEP_AT` or more of its units that no matters call was shown: one it was shown and left out stays out), the to-do items (placed, or made from one of those observations). */
export function recordsOf(line: Line, ix: MatterIndex) {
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
      if (o.importance >= KEEP_AT && !ix.offered.has(o.id)) {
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
      items.set(item.key, item);
    }
  }
  return {
    episodes: [...episodes.values()],
    items: [...items.values()],
    observations: [...observations.values()],
  };
}

/** How a step ended, and when (`at`, the instant of the evidence, never of the run that found it): its observation retired (replaced, or a word that it is done), its to-do item ticked or removed, or a link (`quote`: the later step's words), not yet his word. `dropped`: it won't be done (his Drop, or the item removed from his list), not done. */
type StepEnding = { at: string } & (
  | { by: "record"; dropped?: true; replacedBy?: string; why: string }
  | { by: "todo_item"; dropped?: true }
  | { by: "link"; quote: string }
);

export interface MatterStepNow {
  at: string;
  day: string;
  /** For quoted follow-up evidence, the meeting step it continues. */
  earlier?: string;
  /** How it ended; none while it is open (or for an episode or a list entry, which never end). */
  ending?: StepEnding;
  kind: "episode" | "ledger" | "todo_item" | Observation["type"];
  movedAt?: string;
  priority?: string;
  quote: string;
  ref: string;
  text: string;
  urgent?: boolean;
  when?: string;
  /** The one person a step is with: an observation's speaker when not him, else the first person it names; an episode's first person taking part. */
  with?: string;
}

/** The steps that can be open: a to-do, a promise, a wait, a to-do item. */
export const ACTIONABLE: MatterStepNow["kind"][] = [
  "promise",
  "to_do",
  "todo_item",
  "waiting_on_someone",
];
/** How a step ended, as the records say now: an observation retired or found ended by a link, a to-do item ticked. */
export function endingOf(
  ref: string,
  rec: MatterRecords
): StepEnding | undefined {
  const retired = rec.retired.get(ref);
  if (retired) {
    return { by: "record", ...retired };
  }
  const link = rec.linkEndings.get(ref);
  return link && { at: link.at, by: "link", quote: link.quote };
}

export interface FollowupEnd {
  at: string;
  dropped?: boolean;
  probable?: boolean;
  text: string;
}

export function latestFollowupEnd(ends: FollowupEnd[]) {
  const [last] = ends.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return last && { ...last, probable: ends.some((e) => e.probable) };
}
/** An updated actionable fact replaces the task, not its completion. Follow it until its effective ending. */
function currentTaskOf(task: StepObservation, ix: MatterIndex) {
  const seen = new Set<string>();
  let current = task;
  for (;;) {
    if (seen.has(current.id)) {
      return;
    }
    seen.add(current.id);
    const replacedBy = ix.rec.retired.get(current.id)?.replacedBy;
    if (!replacedBy) {
      return current;
    }
    const successors = ix.successors.get(replacedBy);
    const replacement =
      ix.byId.get(replacedBy) ??
      (successors?.length === 1
        ? ix.byId.get(successors[0] as string)
        : undefined);
    if (!replacement) {
      return;
    }
    if (!ACTIONABLE.includes(replacement.type)) {
      return current;
    }
    current = replacement;
  }
}

/** Only an unambiguous actionable observation quoting each named task can account for the whole meeting. */
export function followupEndOf(
  tasks: readonly string[] | undefined,
  candidates: MatterRecords["observations"],
  ix: MatterIndex
): FollowupEnd | undefined {
  if (!tasks?.length) {
    return;
  }
  const ends = new Map<string, FollowupEnd>();
  for (const text of tasks) {
    const matches = candidates.filter((o) => locate(text, [o.quote]));
    const task =
      matches.length === 1 && matches[0] && currentTaskOf(matches[0], ix);
    const end = task && endingOf(task.id, ix.rec);
    if (!(end && task) || ends.has(task.id)) {
      return;
    }
    ends.set(task.id, {
      at: end.at,
      dropped: "dropped" in end && end.dropped === true,
      probable: end.by === "link",
      text: task.text,
    });
  }
  return latestFollowupEnd([...ends.values()]);
}
