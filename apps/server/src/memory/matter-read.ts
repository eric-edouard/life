import { DAY, daysBefore } from "../core/clock";
import type { Episode } from "../records/episode";
import { entryLine, isListed, stands } from "../records/ledger-entry";
import type { DirectionPin, NextStep } from "../records/matter";
import type { MatterIconKey } from "../records/matter-icon";
import type { Observation } from "../records/observation";
import { TOP_AT } from "../records/unit";
import { isOpenTodoItem } from "../todo-list/todo-items-from-ledger";
import {
  indexOf,
  type Line,
  type MatterIndex,
  type MatterRecords,
  recordsOf,
  type StepObservation,
} from "./matter-records";

export type { MatterRecords } from "./matter-records";

import {
  chosenIconsOf,
  chosenProjectsOf,
  type Finder,
  type Found,
  importantIdsOf,
  pinnedOf,
} from "./matter-pins";
import { locate } from "./quote-check";
import { OWNER } from "./read-truth";
import { dayStart, localDate } from "./zones";

// A matter as it reads now (docs/glossary.md: matter, matter status): everything about it is worked out here from the
// stored line (its steps, `matters.ts`) and the records as they stand, never stored. One rule for "open": a matter is
// open while any of its to-dos, promises or waits has no ending; one with none of them (a trip, an event) is open until
// it has been quiet `QUIET_DAYS` past its last step and date. Life's latest direction reading it over, with nothing newer,
// closes it as probably done (`matterBookOf`). A lone open observation or to-do item that no matter holds
// is a matter of one.

const STATUSES = [
  "done",
  "probably_done",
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
/** A matter with nothing to do is done once its last step and every date are this many days past. */
const QUIET_DAYS = 7;

/** A matter's goal or next step as it reads now, who said it (Life's draft or his word) and when. */
export type ByWhom<T> = T & { at: string; by: "life" | "owner" };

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

export interface MatterView {
  areas: string[];
  /** The records its latest direction cites as showing it over (a "looks over" draft has no `nextStep`); within the links step's reach (`isOutOfReach`). */
  endingRecords?: readonly string[];
  followupEnd?: {
    at: string;
    text: string;
    dropped?: boolean;
    probable?: boolean;
  };
  /** Quoted records of follow-ups waiting for extraction or a later resolution. */
  followupEvidence?: MatterStepNow[];
  /** Where it is going (`directionsOf`); none until Life drafts one or he says it. */
  goal?: ByWhom<{ text: string }>;
  /** An open step he said himself: his to-do item, or an observation he spoke (`isOneOfHis`). */
  hasOwnOpenStep: boolean;
  id: string;
  /** Open and marked important by his word (`importantIdsOf`): ranks with his urgent flag, and keeps it running while open. */
  important: boolean;
  /** When links last discovered an effective move or follow-up, for invalidating a direction written first. */
  linksJudgedAt?: string;
  /** A matter of one: no matter line holds its record. */
  lone: boolean;
  name: string;
  /** The newest open step: a record, never what to do (that is `nextStep`). */
  newestOpenStep?: MatterStepNow;
  /** What moves it now (`directionsOf`); none until Life drafts one or he says it. */
  nextStep?: ByWhom<NextStep>;
  open: boolean;
  /** Its to-dos, promises, waits and to-do items with no ending, oldest first. */
  openSteps: MatterStepNow[];
  /** Whom he owes: who asked, or whom he promised. */
  owedTo: string[];
  /** His pick of its icon (`chosenIconsOf`); none while Life picks (`iconNow`). */
  ownerIcon?: MatterIconKey;
  projects: string[];
  status: MatterStatus;
  steps: MatterStepNow[];
  waitingOn: string[];
  /** Every other person its current steps are with (`matterOf`): its open steps, or every step of one with nothing to do. */
  with: string[];
}

/** The steps that can be open: a to-do, a promise, a wait, a to-do item. */
export const ACTIONABLE: MatterStepNow["kind"][] = [
  "promise",
  "to_do",
  "todo_item",
  "waiting_on_someone",
];
const isPerson = (r: string) =>
  r.startsWith("person:") || r.startsWith("unknown:");
const uniq = <T>(list: T[]) => [...new Set(list)];
export const daysFrom = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);
/** An episode's instant, like an observation's: its local start in the zone of that day, else the day's start (before the day's timed steps). */
export const episodeAt = (m: Pick<Episode, "day" | "start">) =>
  dayStart(m.day, undefined, m.start?.slice(11, 16) || undefined)
    .toISOString()
    .replace(".000", "");
/** Whether a step ended. */
export const isEnded = (s: Pick<MatterStepNow, "ending">) =>
  s.ending !== undefined;
const isOpenStep = (s: MatterStepNow) =>
  ACTIONABLE.includes(s.kind) && !isEnded(s);
/** Whether a step still waits on his word to end: open, or ended only by a link ("probably", until his word). */
const isOpenUntilHisWord = (s: MatterStepNow) =>
  isOpenStep(s.ending?.by === "link" ? { ...s, ending: undefined } : s);

/** What his word that it is done closes: the steps of `v` still waiting on it (`isOpenUntilHisWord`), or only `onlyStep` among them. */
export const openStepsOf = (
  v: {
    followupEvidence?: readonly MatterStepNow[];
    steps: readonly MatterStepNow[];
  },
  onlyStep?: string
): (MatterStepNow & { closesFollowups?: true })[] => {
  const meetings = new Set(
    onlyStep === undefined ? v.followupEvidence?.map((e) => e.earlier) : []
  );
  return v.steps
    .filter(
      (s) =>
        meetings.has(s.ref) ||
        (isOpenUntilHisWord(s) &&
          (onlyStep === undefined || s.ref === onlyStep))
    )
    .map((s) =>
      meetings.has(s.ref) ? { ...s, closesFollowups: true as const } : s
    );
};

/** Whether a matter still waits on his word: open, or probably done (a step only a link ended, or a direction reads it over). What a card can be on and his answer can close (`openStepsOf`). */
export const isAwaitingHisWord = (v: Pick<MatterView, "open" | "status">) =>
  v.open || v.status === "probably_done";

/** Where a matter stands on `today`: done when ended, probably done when a link ended one of its steps; stuck when the newest open step's date has passed, or another open step's within `STUCK_DAYS`; waiting when the newest open step is a wait (never the drafted `nextStep`); moving with a step in `MOVING_DAYS`; else dormant. Silence alone is never stuck. */
function statusOf(
  open: boolean,
  steps: MatterStepNow[],
  newestOpen: MatterStepNow | undefined,
  today: string,
  linkEndings: MatterRecords["linkEndings"],
  followup?: FollowupEnd
): MatterStatus {
  if (!open) {
    const probable =
      followup?.probable ||
      steps.some(
        (s) =>
          s.ending?.by === "link" &&
          linkEndings.get(s.ref)?.relation !== "ended_with_followups"
      );
    return probable ? "probably_done" : "done";
  }
  const passed = (s: MatterStepNow) => Boolean(s.when && s.when < today);
  if (
    (newestOpen && passed(newestOpen)) ||
    steps.some(
      (s) =>
        isOpenStep(s) &&
        passed(s) &&
        daysFrom(s.when as string, today) <= STUCK_DAYS
    )
  ) {
    return "stuck";
  }
  if (newestOpen?.kind === "waiting_on_someone") {
    return "waiting_on_someone";
  }
  const newest = steps.at(-1) as MatterStepNow;
  return daysFrom(newest.day, today) <= MOVING_DAYS ? "moving" : "dormant";
}

/** How a step ended, as the records say now: an observation retired or found ended by a link, a to-do item ticked. */
function endingOf(ref: string, rec: MatterRecords): StepEnding | undefined {
  const retired = rec.retired.get(ref);
  if (retired) {
    return { by: "record", ...retired };
  }
  const link = rec.linkEndings.get(ref);
  return link && { at: link.at, by: "link", quote: link.quote };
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
    ...episodes.map(
      (m): MatterStepNow => ({
        at: episodeAt(m),
        day: (m.start ?? m.day).slice(0, 10),
        kind: "episode",
        quote: m.what,
        ref: m.id,
        text: m.title,
        with: m.people.find((p) => p.role !== "told" && isSomeone(p.ref))?.ref,
      })
    ),
    ...observations.map((o): MatterStepNow => {
      const move = rec.moves?.get(o.id);
      return {
        at: o.at,
        day: o.date,
        ending: endingOf(o.id, rec),
        kind: o.type,
        quote: o.quote,
        ref: o.id,
        text: o.text,
        when: move ? move.when : (o.when ?? undefined),
        ...(move ? { movedAt: move.at } : {}),
        with: person(o),
      };
    }),
    ...items.map(({ at, closedAt, fields: f, key }): MatterStepNow => {
      const title = String(f.title ?? "");
      return {
        at,
        day: localDate(at),
        ending: isOpenTodoItem({ fields: f })
          ? undefined
          : {
              at: closedAt ?? at,
              by: "todo_item",
              // Removed without being ticked: dropped; ticked, then cleared from his list: still done.
              ...(f.deleted && !f.completed ? { dropped: true as const } : {}),
            },
        kind: "todo_item",
        priority: (f.priority as string | null) ?? undefined,
        quote: title,
        ref: key,
        text: title,
        urgent: Boolean(f.urgent || f.flagged),
        when: f.due ? `${f.due}`.slice(0, 10) : undefined,
      };
    }),
    ...rec.ledger
      .filter(
        (a) =>
          isListed(a) &&
          stands(a) &&
          a.instruction &&
          held.has(a.instruction.ref) &&
          !made.has(a.id)
      )
      .map(
        (a): MatterStepNow => ({
          at: a.at,
          day: localDate(a.at),
          kind: "ledger",
          quote: a.instruction?.quote ?? "",
          ref: a.id,
          text: entryLine(a),
        })
      ),
  ].toSorted((a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at));
}

/** Whether a matter with nothing to do is still going on `today`: a step or a date within `QUIET_DAYS`. */
const isGoingOn = (steps: MatterStepNow[], today: string) =>
  steps.some(
    (s) =>
      daysFrom(s.day, today) <= QUIET_DAYS ||
      (s.when !== undefined && daysFrom(s.when, today) <= QUIET_DAYS)
  );

type FollowupEnd = NonNullable<MatterView["followupEnd"]>;
function latestFollowupEnd(ends: FollowupEnd[]) {
  const [last] = ends.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return last && { ...last, probable: ends.some((e) => e.probable) };
}
/** Only an unambiguous actionable observation quoting each named task can account for the whole meeting. */
function followupEndOf(
  tasks: readonly string[] | undefined,
  candidates: MatterRecords["observations"],
  rec: MatterRecords
): MatterView["followupEnd"] {
  if (!tasks?.length) {
    return;
  }
  const ends = new Map<string, FollowupEnd>();
  for (const text of tasks) {
    const matches = candidates.filter((o) => locate(text, [o.quote]));
    const task = matches.length === 1 ? matches[0] : undefined;
    const end = task && endingOf(task.id, rec);
    if (!(end && task) || ends.has(task.id)) {
      return;
    }
    ends.set(task.id, {
      at: end.at,
      probable: end.by === "link",
      text: task.text,
    });
  }
  return latestFollowupEnd([...ends.values()]);
}

const isStaleLinkDraft = (
  v: Pick<MatterView, "linksJudgedAt">,
  pin: DirectionPin
) =>
  pin.by === "life" && Date.parse(v.linksJudgedAt ?? "") > Date.parse(pin.at);

function followupStateOf(steps: MatterStepNow[], ix: MatterIndex) {
  const { rec } = ix;
  const judgments: string[] = [];
  const resolved: FollowupEnd[] = [];
  const followupEvidence = steps.flatMap((s): MatterStepNow[] => {
    const link = rec.linkEndings.get(s.ref);
    const judgedAt =
      link?.relation === "ended_with_followups"
        ? link.judgedAt
        : rec.moves?.get(s.ref)?.judgedAt;
    if (judgedAt) {
      judgments.push(judgedAt);
    }
    if (link?.relation !== "ended_with_followups") {
      return [];
    }
    const later = ix.byId.get(ix.successors.get(link.later)?.[0] ?? link.later);
    const units = later
      ? [later.unit]
      : (ix.episodesById.get(link.later)?.units ?? []);
    const tasks = units
      .flatMap((u) => ix.byUnit.get(u) ?? [])
      .filter((o) => o.id !== s.ref && ACTIONABLE.includes(o.type));
    const his = rec.followupsClosed?.get(s.ref);
    const end =
      his && Date.parse(his.at) >= Date.parse(link.at)
        ? { ...his, text: s.text }
        : followupEndOf(link.followups, tasks, rec);
    if (end) {
      resolved.push(end);
      return [];
    }
    return [
      {
        at: link.at,
        day: localDate(link.at),
        earlier: s.ref,
        kind: later?.type ?? "episode",
        quote: link.quote,
        ref: link.later,
        text: link.quote,
        with: s.with,
      },
    ];
  });
  const followupEnd = latestFollowupEnd(resolved);
  return {
    ...(followupEnd && { followupEnd }),
    ...(followupEvidence.length ? { followupEvidence } : {}),
    linksJudgedAt: judgments.sort().at(-1),
  };
}

/** A later direction may settle the remaining work; its cited record supplies the completion date. */
function directionEndingOf(
  v: MatterView,
  pin: DirectionPin | undefined,
  evidenceOf: (ref: string) => { at: string; text: string } | undefined
) {
  if (
    (!v.open && v.followupEnd) ||
    pin?.by !== "life" ||
    !pin.endingRecords?.length
  ) {
    return;
  }
  const times = [
    ...v.openSteps.flatMap((s) => s.movedAt ?? []),
    ...(v.followupEvidence ?? []).map((s) => s.at),
  ];
  const after = Math.max(...times.map((t) => Date.parse(t)));
  const [resolution] = pin.endingRecords
    .flatMap((ref) => evidenceOf(ref) ?? [])
    .filter((e) => Date.parse(e.at) > after)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  if (times.length && !resolution) {
    return;
  }
  return {
    open: false,
    status: "probably_done" as const,
    ...(resolution && v.followupEvidence?.length
      ? { followupEnd: { ...resolution, probable: true } }
      : {}),
  };
}

/**
 * One matter as it reads on `today` (a day): its steps in time order (`stepsOf`), whether it is open, its people by
 * role, projects and areas, matter status and newest open step. Null when none of its records is left. Pure.
 */
export function matterOf(
  line: Line,
  ix: MatterIndex,
  today: string,
  lone = false
): MatterView | null {
  const { rec } = ix;
  const records = recordsOf(line, ix);
  const steps = stepsOf(records, rec);
  const newest = steps.at(-1);
  if (!newest) {
    return null;
  }
  const openSteps = steps.filter(isOpenStep);
  const hasAction = steps.some((s) => ACTIONABLE.includes(s.kind));
  // Before extraction places actions from the cited conversation, the quote itself keeps the matter open.
  const followups = followupStateOf(steps, ix);
  const open = hasAction
    ? openSteps.length > 0 || !!followups.followupEvidence
    : isGoingOn(steps, today);
  const newestOpenStep = openSteps.at(-1);
  // Its people are where it stands now: the people its open steps are with (every step's, for one with nothing to do,
  // by the rule of `open`). History stays on the steps; an episode's cast (a sitting, on any subject) never counts.
  const current = hasAction ? openSteps : steps;
  const roleOf = (isRole: (s: MatterStepNow) => boolean) =>
    uniq(
      current.flatMap((s) => (s.with && isRole(s) ? [rec.refOf(s.with)] : []))
    );
  // A to-do is owed to its person only when that person asked it (its speaker), never to whom his own or his agent's names.
  const owedTo = roleOf(
    (s) =>
      s.kind === "promise" ||
      (s.kind === "to_do" && ix.byId.get(s.ref)?.speaker === s.with)
  );
  const waitingOn = roleOf((s) => s.kind === "waiting_on_someone");
  return {
    areas: uniq([
      ...line.areas,
      ...records.observations.flatMap((o) => (o.area ? [o.area] : [])),
    ]),
    ...followups,
    hasOwnOpenStep: openSteps.some(
      (s) => s.kind === "todo_item" || ix.byId.get(s.ref)?.speaker === OWNER
    ),
    id: line.id,
    // Only the book reads his marks (`matterBookOf`).
    important: false,
    lone,
    name: line.name,
    newestOpenStep,
    open,
    openSteps,
    owedTo,
    projects: uniq([
      ...line.projects,
      ...records.observations.flatMap((o) =>
        o.subjects
          .filter((s) => s.startsWith("project:"))
          .map((s) => s.slice(8))
      ),
    ]),
    status: statusOf(
      open,
      steps,
      newestOpenStep,
      today,
      rec.linkEndings,
      followups.followupEnd
    ),
    steps,
    waitingOn,
    with: roleOf(() => true).filter(
      (r) => !(owedTo.includes(r) || waitingOn.includes(r))
    ),
  };
}

/** `refs` read as one matter on `today` (`matterOf`) when every step it holds has ended, else none: steps no matter holds now (a lone matter that closed leaves the book). Pure. */
export function endedStepsOf(
  refs: readonly string[],
  rec: MatterRecords,
  today: string
) {
  const line = { areas: [], id: "", name: "", projects: [] };
  const v = matterOf(
    { ...line, steps: refs.map((ref) => ({ ref })) },
    indexOf(rec, new Set()),
    today,
    true
  );
  return v && !v.open && v.steps.every(isEnded) ? v : undefined;
}

/** Everyone a matter involves, by role: whom he owes, whom he waits on, who else is with it. */
export const matterPeopleOf = (
  v: Pick<MatterView, "owedTo" | "waitingOn" | "with">
) => uniq([...v.owedTo, ...v.waitingOn, ...v.with]);

/** The steps he owes, that a card asks: a task of his (`to_do`), a promise, an item open in his to-do list; never a wait on someone. */
export const OWED_BY_HIM: MatterStepNow["kind"][] = [
  "promise",
  "to_do",
  "todo_item",
];

/** Running: open and not dormant, or open and marked important. What `read_matters` lists. */
export const isRunning = (
  v: Pick<MatterView, "open" | "status"> &
    Partial<Pick<MatterView, "important">>
) => v.open && (v.status !== "dormant" || v.important === true);

/** What a lone observation is: his own promise or to-do at any importance (his decision of 27 Nov 2026: every open one gets a row), or a wait at the top importance. */
const isOpenKind = (o: StepObservation) =>
  o.type === "promise" ||
  (o.type === "to_do" && o.speaker === OWNER) ||
  (o.type === "waiting_on_someone" && o.importance === TOP_AT);

/**
 * The finder of the matter `refs` name, over `book`: the one holding the most of them (as its id or its steps' ids: a
 * unit can be a step of several matters), on a tie the one with the fewest steps (a matter inside a bigger one keeps
 * its own), then the first holder of the earliest ref (an agent's anchors, a pinned direction, a single id). `prefer`,
 * the matter id a pin or an assignment (`matter_id`) was given, breaks only a tie of the most held, before the size
 * rule. Pure; built once for many lookups.
 */
export function matterFinderOf<V extends Found>(book: readonly V[]) {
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
export const matterOfSteps = <V extends Found>(
  book: readonly V[],
  refs: readonly string[],
  prefer?: string
) => matterFinderOf(book)(refs, prefer);

/** Whether `v` got a step, or a step's ending, that `pin` was not drafted on: its next step is then out of date. Pure. */
export const isNewerThan = (
  v: { steps: readonly MatterStepNow[]; linksJudgedAt?: string },
  pin: DirectionPin,
  today: string
) =>
  isStaleLinkDraft(v, pin) ||
  v.steps.some(
    (s) =>
      !pin.steps.includes(s.ref) ||
      (s.movedAt && s.movedAt > pin.at) ||
      (s.ending && s.ending.at > pin.at) ||
      // An open step's date passed since the pin: his rule of 21 Nov 2026, a dated thing past is looked into again.
      (isOpenStep(s) &&
        localDate(pin.at) <= (s.when ?? "") &&
        (s.when ?? "") < today)
  );

/** How many days from its first step a new matter is offered: Life's "Start an agent on this?" lapses after them, and nothing starts. */
export const NEW_MATTER_DAYS = 7;
/** The last day of a matter's offer window (`NEW_MATTER_DAYS` from its first step's day); none for a matter with no step. Pure. */
export const offerEndOf = (v: { steps: readonly { day: string }[] }) => {
  const [first] = v.steps;
  return first && daysBefore(first.day, 1 - NEW_MATTER_DAYS);
};

/**
 * Each matter's goal and next step from the pins as written (`directionsOf`): a pin belongs to the matter its steps find
 * (`matterFinderOf`), so a re-group keeps it. The goal: his latest word, else Life's latest draft. The next step: the
 * latest pin's, his or Life's (a Life draft replaces it even with none: the matter looks over); Life drafts again once
 * `isDirectionDue`. Pure.
 */
export function directionsOf<V extends Found>(
  find: Finder<V>,
  pins: readonly DirectionPin[]
) {
  const out = new Map<
    V,
    Pick<MatterView, "goal" | "nextStep"> & { latest?: DirectionPin }
  >();
  for (const [v, p] of pinnedOf(find, pins)) {
    const was = out.get(v) ?? {};
    out.set(v, {
      goal:
        p.goal && !(was.goal?.by === "owner" && p.by === "life")
          ? { at: p.at, by: p.by, text: p.goal }
          : was.goal,
      ...(p.nextStep || p.by === "life"
        ? {
            latest: p,
            nextStep: p.nextStep && {
              ...contextKeptOf(p, was.nextStep),
              ...p.nextStep,
              at: p.at,
              by: p.by,
            },
          }
        : { latest: was.latest, nextStep: was.nextStep }),
    });
  }
  return out;
}

/**
 * The earlier step's context his edit keeps (life#1005): his step with no context of its own, of the same kind and wait,
 * is the same step reworded, so its "why" still holds; another kind or wait replaces its meaning, and Life's draft writes
 * its own. ponytail: a `do` reworded into another action keeps the old context; telling them apart needs a model.
 */
const contextKeptOf = (p: DirectionPin, was: NextStep | undefined) =>
  p.by === "owner" &&
  p.nextStep &&
  p.nextStep.context === undefined &&
  was?.context !== undefined &&
  was.kind === p.nextStep.kind &&
  was.waitsOn === p.nextStep.waitsOn
    ? { context: was.context }
    : {};

/** A matter's text in meaning: its name and goal. What its net (`netOf`) and its icon (`readLifeIcons`) compare. Pure. */
export const matterTextOf = (v: Pick<MatterView, "goal" | "name">) =>
  v.goal ? `${v.name}: ${v.goal.text}` : v.name;

/**
 * `v`'s next step as it reads now: waiting on his decision while one he has not answered is about one of its steps
 * (`wait_decision`, never stored), else its `nextStep`. Pure.
 */
export function nextStepNow(
  v: Pick<MatterView, "nextStep"> & { steps: readonly { ref: string }[] },
  openDecisions: readonly { question: string; subject?: string }[]
):
  | (Omit<NextStep, "kind"> & {
      by?: "life" | "owner";
      kind: NextStep["kind"] | "wait_decision";
    })
  | undefined {
  const refs = new Set(v.steps.map((s) => s.ref));
  const d = openDecisions.find((x) => x.subject && refs.has(x.subject));
  return d
    ? {
        kind: "wait_decision" as const,
        text: d.question,
        waitsOn: "his decision",
      }
    : v.nextStep;
}

/**
 * Every matter as it reads on `today`, the newest step first: the stored ones (`mattersNow`'s), then a matter of one for each
 * open observation and open to-do item no matter holds (a to-do item made from an observation joins it). Pure.
 */
export function matterBookOf(
  {
    matters: lines,
    offered,
  }: { matters: readonly Line[]; offered: ReadonlySet<string> },
  rec: MatterRecords,
  today: string
) {
  const ix = indexOf(rec, offered);
  const views = lines.flatMap((l) => matterOf(l, ix, today) ?? []);
  const evidenceOf = (ref: string) => {
    const e = rec.episodeOf.get(ref) ?? ix.episodesById.get(ref);
    const o = ix.byId.get(ref);
    return e
      ? { at: episodeAt(e), text: e.what }
      : o && { at: o.at, text: o.text };
  };
  const held = new Set(views.flatMap((v) => v.steps.map((s) => s.ref)));
  const lone = (id: string, name: string) => {
    const view = matterOf(
      {
        areas: [],
        id,
        name: name.slice(0, 120),
        projects: [],
        steps: [{ ref: id }],
      },
      ix,
      today,
      true
    );
    for (const s of view?.steps ?? []) {
      held.add(s.ref);
    }
    return view && (view.open || view.followupEnd) ? [view] : [];
  };
  const loneObservations = rec.observations
    .filter((o) => isOpenKind(o) && !held.has(o.id))
    .flatMap((o) => lone(o.id, o.text));
  const loneItems = rec.todoItems
    .filter((t) => isOpenTodoItem(t) && !held.has(t.key))
    .flatMap((t) => lone(t.key, String(t.fields.title ?? "")));
  const book = [...views, ...loneObservations, ...loneItems];
  const find = matterFinderOf(book);
  const directions = directionsOf(find, rec.directions);
  const marked = importantIdsOf(find, rec.important);
  const icons = chosenIconsOf(find, rec.icons);
  const projects = chosenProjectsOf(find, rec.projects);
  return book
    .map((v) => {
      const d = directions.get(v);
      const hasProof = Boolean(d?.latest?.endingRecords?.length);
      // Life's latest draft reads it over citing a record (none is no evidence, his rule of 27 Nov 2026), and nothing came since: probably done, like a link's ending (his word of 21 Nov 2026).
      const staleLink = d?.latest && isStaleLinkDraft(v, d.latest);
      const over =
        d?.latest && !isNewerThan(v, d.latest, today)
          ? directionEndingOf(v, d.latest, evidenceOf)
          : undefined;
      const ownerIcon = icons.get(v.id);
      const project = projects.get(v.id);
      return {
        ...v,
        ...over,
        important: !over && v.open && marked.has(v.id),
        // His word of its project is its one project: what it shows under and the agent that takes it follow.
        ...(project ? { projects: [project] } : {}),
        ...(d?.goal ? { goal: d.goal } : {}),
        ...(d?.nextStep && !staleLink ? { nextStep: d.nextStep } : {}),
        ...(hasProof ? { endingRecords: d?.latest?.endingRecords } : {}),
        ...(ownerIcon ? { ownerIcon } : {}),
      };
    })
    .toSorted((a, b) =>
      (b.steps.at(-1)?.day ?? "").localeCompare(a.steps.at(-1)?.day ?? "")
    );
}
