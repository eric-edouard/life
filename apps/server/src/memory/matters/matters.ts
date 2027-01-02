import { clock, daysBefore } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import type { Episode } from "../../records/episode";
import type { NextStep } from "../../records/matter";
import type {
  MatterNow,
  MatterNowStep,
  RawRef,
} from "../../records/matter-event";
import { sourcesOfMatter, titleOfMatter } from "../../records/matter-event";
import type { Observation } from "../../records/observation";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { deletionsNow } from "../corrections/corrections";
import { isGone, isObservationDeleted, whyNow } from "../corrections/deletions";
import {
  agentReportsRetiredOf,
  isAgentReportSpeaker,
  observationStatusOf,
  outdatedBy,
  reopenedAtOf,
} from "../corrections/status-folds";
import { readBy } from "../episodes/read-episodes";
import { OWNER } from "../identity/read-truth";
import {
  readEpisodesForUnits,
  readMatterRecordInputs,
  readStepBookInputs,
  readStepObservationRefs,
} from "../index/memory-reads";
import { readLedger } from "../ledger/read-ledger";
import {
  inheritEndings,
  READ_AGAIN,
  succeedsOf,
} from "../observations/re-read-succession";
import { peopleReadsOf } from "../people/people-reads";
import { readPeopleStamp } from "../people/people-stamp";
import type { People, Shown } from "../people/read-people";
import { peopleStampOf } from "../people/read-people";
import { parseRef } from "../refs/refs";
import { letWaitingRequestsRun } from "../store/event-loop";
import {
  EPISODES,
  EXTRACTED,
  LEDGER,
  MATTER_LOG,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNRESOLVED,
} from "../store/memory-paths";
import { dayNow, localDate } from "../time/zone-store";
import { isAgentReport, isMailerHandle, UNKNOWN } from "../units/units";
import { matterOverridesNow } from "./instructions";
import { asleepUntilOf } from "./matter-asleep";
import type { GateMatter, MatterOverrides } from "./matter-delivery";
import { matterGateOf, withOverridesOf } from "./matter-delivery";
import { isClosingMatter, isOpenMatter } from "./matter-events";
import {
  readMatterById,
  readStepHolders,
  readUnmergedMatters,
  resolveMatterPeople,
} from "./matter-index-reads";
import type {
  FoundMatter,
  MatterReading,
  MatterRecords,
  MatterStepNow,
} from "./matter-steps";
import {
  episodeAt,
  isOpenStep,
  matterReadingsOf,
  ownerStepsOf,
  rolesOf,
  statusOf,
} from "./matter-steps";

export { asleepUntilOf } from "./matter-asleep";

// The one matter book (`matterBookOf`): the indexed matter log (`readUnmergedMatters`) read through the records
// as they stand (`matter-steps.ts`), for every `readMatterBook` reader (the agent service, requests for the owner, situations, icons, thread
// views). The steps he owes that no matter holds are his owner steps (`ownerStepsOf`), read beside it, never in it.

/** A matter in the book (`matterBookOf`): its steps as the records read now (`MatterReading`) and its stored line. */
export interface MatterView extends MatterReading {
  /** Model-chosen return time for when Life should ask again on this matter, when set. */
  askAgainAt?: string | null;
  /** Until when it may sleep (`asleepUntilOf`): out of the running list while that is ahead (`isAsleepUntil`). */
  asleepUntil?: string;
  /** When a matter closed (its stored `closed.at`): its end when no step is left to tell it (`matterEndOf`). */
  closedAt?: string;
  /** The records its latest direction cites as showing it over (a "looks over" draft has no `nextStep`); within the links step's reach (`isOutOfReach`). */
  endingRecords?: readonly string[];
  /** Where it is going (Life's reading). */
  goal?: { at: string; by: "life"; text: string };
  /** Open and high-impact (Life's reading after his instructions). */
  important: boolean;
  /** What moves it now (Life's reading). */
  nextStep?: NextStep & { at: string; by: "life" };
  /** What its latest reading rests on, with the words quoted from each (`sourcesOfMatter`): not filtered for deletions of one record. */
  sources?: readonly RawRef[];
}

let keptMatterRecords:
  | {
      promise: Promise<ReturnType<typeof recordsOf>>;
      stamp: string;
    }
  | undefined;

const retiredOf = (
  observations: ReturnType<typeof succeedsOf<Shown>>,
  allObservations: readonly Observation[],
  people: People,
  statusInputs: Awaited<
    ReturnType<typeof readStepBookInputs<Shown>>
  >["now"]["statusInputs"],
  atOf: ReadonlyMap<string, string>
) => {
  const succeeded = new Set(observations.flatMap((o) => o.succeeds ?? []));
  const d = statusInputs.deleted ?? deletionsNow();
  const hasDeletions =
    d.refs.size > 0 || d.cuts.size > 0 || d.oldHashes.size > 0;
  const retiredList = [
    // First, so a recorded retirement of the same fact (later in the list) wins.
    ...agentReportsRetiredOf(observations, isAgentReportSpeaker(isAgentReport)),
    ...outdatedBy(people.corrections).filter((r) =>
      succeeded.has(r.observation)
    ),
    ...statusInputs.retired.values(),
  ];
  const obsById = hasDeletions
    ? new Map([...allObservations, ...observations].map((o) => [o.id, o]))
    : null;
  const gone = obsById
    ? new Set(
        retiredList.flatMap((r) =>
          [r.observation, r.by].filter((id) => {
            if (!id) {
              return false;
            }
            const o = obsById.get(id);
            return (
              isGone(id, d) || (o !== undefined && isObservationDeleted(o, d))
            );
          })
        )
      )
    : null;
  return new Map(
    retiredList.map((r) => {
      const why = gone ? whyNow(r, gone).why : r.why;
      return [
        r.observation,
        r.by === r.observation
          ? { at: r.at, why, ...(r.dropped ? { dropped: r.dropped } : {}) }
          : { at: atOf.get(r.by) ?? r.at, replacedBy: r.by, why },
      ];
    })
  );
};

/** Computes retired observation ids for a hydrated observation slice (matching `recordsOf`'s re-read succession + `inheritEndings`). */
export function retiredObservationIdsOf(
  people: People,
  now: Pick<
    Awaited<ReturnType<typeof readStepBookInputs<Shown>>>["now"],
    "all" | "observations" | "statusInputs"
  >
): ReadonlySet<string> {
  const { statusInputs } = now;
  const observations = succeedsOf(
    now.observations,
    now.all.filter((o) =>
      READ_AGAIN.includes(observationStatusOf(o, statusInputs).state)
    )
  );
  const atOf = new Map<string, string>(observations.map((o) => [o.id, o.at]));
  const reopenedAt = reopenedAtOf(people.corrections);
  const retired = retiredOf(observations, now.all, people, statusInputs, atOf);
  inheritEndings(retired, observations, reopenedAt);
  return new Set(retired.keys());
}

/** The records every matter's steps and open owner steps are read from, as they stand on `today`: indexed step/actionable observations, step episodes, ledger. Kept until their stamp moves. */
export async function readMatterRecords(
  people: People & { peopleStamp?: string },
  today = dayNow()
) {
  const load = async () => {
    const stored = readUnmergedMatters(deletionsNow());
    const { episodes, now } = await readMatterRecordInputs(
      {
        recentFromDay: daysBefore(today, 1),
        stepRefs: stored.flatMap((m) => m.steps.map(stepRefOf)),
      },
      peopleReadsOf(people)
    );
    await letWaitingRequestsRun();
    return recordsOf(people, episodes, now, readLedger());
  };
  const peopleStamp = people.peopleStamp ?? peopleStampOf(people);
  if (peopleStamp === undefined) {
    return { ...(await load()), stamp: undefined };
  }
  const stamp = `${matterRecordsStampOf(peopleStamp)}|${today}`;
  if (keptMatterRecords?.stamp !== stamp) {
    const promise = load();
    const entry = { promise, stamp };
    keptMatterRecords = entry;
    promise.catch(() => {
      if (keptMatterRecords === entry) {
        keptMatterRecords = undefined;
      }
    });
  }
  return {
    ...(await keptMatterRecords.promise),
    stamp:
      typeof people.peopleStamp === "string" && people.peopleStamp !== ""
        ? stamp
        : undefined,
  };
}

const recordsOf = (
  people: People,
  episodes: Episode[],
  now: Awaited<ReturnType<typeof readStepBookInputs<Shown>>>["now"],
  ledger: ReturnType<typeof readLedger>
): Omit<MatterRecords, "observations"> & {
  episodes: typeof episodes;
  observations: ReturnType<typeof succeedsOf<Shown>>;
} => {
  const { statusInputs } = now;
  const observations = succeedsOf(
    now.observations,
    now.all.filter((o) =>
      READ_AGAIN.includes(observationStatusOf(o, statusInputs).state)
    )
  );
  const atOf = new Map<string, string>([
    ...episodes.map((e): [string, string] => [e.id, episodeAt(e)]),
    ...observations.map((o): [string, string] => [o.id, o.at]),
    ...now.extraAtById,
  ]);
  const reopenedAt = reopenedAtOf(people.corrections);
  const retired = retiredOf(observations, now.all, people, statusInputs, atOf);
  inheritEndings(retired, observations, reopenedAt);
  return {
    episodeOf: readBy(episodes),
    episodes,
    isMailer: (ref: string) =>
      ref.startsWith(UNKNOWN) && isMailerHandle(ref.slice(UNKNOWN.length)),
    ledger,
    observations,
    refOf: people.refOf,
    retired,
    todoItems: [...todoItemsOf(ledger).values()],
  };
};

const readBookFor = async (
  stored: readonly MatterNow[],
  people: People,
  today: string,
  ledger = readLedger()
): Promise<
  { book: MatterView[]; records: ReturnType<typeof recordsOf> } | undefined
> => {
  if (stored.length === 0) {
    return undefined;
  }
  const { episodes, now } = await readStepBookInputs(
    stored.flatMap((m) => m.steps.map(stepRefOf)),
    peopleReadsOf(people)
  );
  const records = recordsOf(people, episodes, now, ledger);
  return { book: liveMatterBook(records, today, stored), records };
};

/** These stored matters as the book shows them, their steps' records alone read (`matter-titles.ts`). */
export const readMatterViews = async (
  stored: readonly MatterNow[],
  people: People,
  today: string
): Promise<MatterView[]> =>
  (await readBookFor(stored, people, today))?.book ?? [];

/** Only the stored lines that can hold this thread, projected by the same rules as the whole book. */
export const readThreadBook = async (
  id: string,
  people: People,
  today: string
): Promise<Awaited<ReturnType<typeof readBookFor>>> => {
  const ledger = readLedger();
  const row = id.startsWith("matter_") ? readMatterById(id) : undefined;
  const linked = ledger.find((a) => a.id === id)?.instruction?.ref;
  // An episode is a step by the units it holds: the stored lines name those, never the episode.
  const units = id.startsWith("ep_")
    ? readEpisodesForUnits(
        { extraIds: [id], unitIds: [] },
        people.corrections
      ).flatMap((e) => e.units)
    : [];
  const stored = id.startsWith("matter_")
    ? [row].filter((m): m is MatterNow =>
        Boolean(m && m.mergedInto === undefined)
      )
    : readStepHolders(
        await readStepObservationRefs(
          [
            id,
            ...(typeof linked === "string" && linked !== "" ? [linked] : []),
            ...units,
          ],
          peopleReadsOf(people)
        )
      );
  return await readBookFor(stored, people, today, ledger);
};

export const isMatterRecordsCurrent = (
  { stamp }: { stamp?: string },
  today = dayNow()
) => stamp === `${matterRecordsStampOf(readPeopleStamp())}|${today}`;
/** Every matter on `today`, with the records it was read from and his owner steps (`ownerStepsOf`). */
export const readMatterBookAndRecords = async (people: People, today: string) =>
  matterBookAndRecordsOf(await readMatterRecords(people, today), today);
/** Every matter on `today` and his owner steps, from records already read (`readMatterBookAndRecords`). Pure. */
export const matterBookAndRecordsOf = (
  records: Awaited<ReturnType<typeof readMatterRecords>>,
  today: string
) => {
  const book = liveMatterBook(records, today);
  return { book, ownerSteps: ownerStepsAgain(records, book, today), records };
};
/** The book, his owner steps and the records they were read from (`readMatterBookAndRecords`). */
export type MatterBookAndRecords = ReturnType<typeof matterBookAndRecordsOf>;
/** His owner steps on `today` beside `book` (`ownerStepsOf`), from records already read. */
export const ownerStepsAgain = (
  records: MatterRecords,
  book: readonly FoundMatter[],
  today: string,
  opts?: { includeToldTodos?: boolean }
) =>
  ownerStepsOf(
    records,
    new Set(book.flatMap((v) => v.steps.map((s) => s.ref))),
    today,
    opts
  );
/** `readMatterBook` with his to-do items as the ledger read for it holds them. */
export const readMatterBookAndTodoItems = async (
  people: People,
  today: string
) => {
  const read = await readBookFor(
    readUnmergedMatters(deletionsNow()),
    people,
    today
  );
  return { book: read?.book ?? [], todoItems: read?.records.todoItems ?? [] };
};
/** Every matter on `today`, as the stored lines and the records say now. */
export const readMatterBook = async (
  people: People,
  today: string
): Promise<MatterView[]> =>
  (await readMatterBookAndTodoItems(people, today)).book;

/** Read the next step, substituting a derived `wait_owner_request` while an unanswered request was asked on this matter, else names one of its steps (another matter can share a step). */
export function nextStepNow(
  v: Pick<MatterView, "nextStep"> & {
    id?: string;
    steps: readonly { ref: string }[];
  },
  openRequestsForOwner: readonly {
    matter?: string;
    question: string;
    subject?: string;
  }[]
):
  | (Omit<NextStep, "kind"> & {
      by?: "life";
      kind: NextStep["kind"] | "wait_owner_request";
    })
  | undefined {
  const refs = new Set(v.steps.map((s) => s.ref));
  const d =
    openRequestsForOwner.find(
      (x) => x.matter !== undefined && x.matter === v.id
    ) ??
    openRequestsForOwner.find(
      (x) =>
        typeof x.subject === "string" && x.subject !== "" && refs.has(x.subject)
    );
  return d
    ? {
        kind: "wait_owner_request" as const,
        text: d.question,
        waitsOn: "his answer",
      }
    : v.nextStep;
}

const uniq = <T>(list: readonly T[]) => [...new Set(list)];
const matterRecordsStampOf = (
  peopleStamp: string,
  extra: readonly string[] = []
) =>
  `${peopleStamp}/${readChangeStamp([EPISODES, EXTRACTED, LEDGER, MATTER_LOG, OBSERVATIONS, SUPERSESSIONS, UNRESOLVED, ...extra])}`;
/** What last changed in what the matter book is read from (the records and the matter log), units aside, with `extra`: one key for every cache of the book. */
export const matterBookStampOf = (extra: readonly string[] = []) =>
  matterRecordsStampOf(readPeopleStamp(), extra);

/** The live matter book: the indexed matter log projected with his instructions and the records. */
export const liveMatterBook = (
  records: MatterRecords,
  today: string,
  stored: readonly MatterNow[] = readUnmergedMatters(deletionsNow())
): MatterView[] =>
  matterBookOf(
    stored.map((m) => resolveMatterPeople(m, records.refOf)),
    records,
    today,
    matterOverridesNow(clock())
  );

/** Each matter's move gate by id (`matterGateOf`), for `owner-request-model.ts` and `matter-list.ts` (one gate, no split-brain). */
export function matterGatesOf(
  matters: readonly GateMatter[],
  now: Date,
  level?: Parameters<typeof matterGateOf>[2],
  overrides = matterOverridesNow(now)
): (matterId: string) => ReturnType<typeof matterGateOf> {
  const byId = new Map(matters.map((m) => [m.id, m]));
  return (matterId: string) => {
    const m = byId.get(matterId);
    return m && matterGateOf(m, now, level, overrides);
  };
}

const stepRefOf = (s: MatterNowStep) => s.refs[0]?.ref ?? s.id;

const recordEndingOf = (
  at: string,
  isDrop: boolean,
  isHisDrop: boolean
): MatterStepNow["ending"] => ({
  at,
  by: "record",
  ...(isHisDrop ? { dropped: true as const } : {}),
  why: isDrop ? "Dismissed." : "Done.",
});

function stepEndingFromMatter(
  m: MatterNow,
  step?: MatterNowStep
): MatterStepNow["ending"] {
  const at = m.closed?.at ?? m.lastEventAt;
  const isLifeClosed = Boolean(m.closed && m.closed.proof !== "owner");
  if (step?.ending) {
    const isDrop = step.ending === "dropped";
    return recordEndingOf(
      at,
      isDrop,
      isDrop && (step.endedBy === "owner" || !isLifeClosed)
    );
  }
  if (isOpenMatter(m)) {
    return undefined;
  }
  if (isClosingMatter(m)) {
    return {
      at: m.lastEventAt,
      by: "link",
      quote: sourcesOfMatter(m).at(-1)?.quote ?? titleOfMatter(m),
    };
  }
  // His Drop only: Life's own dismissal (`closed.proof !== "owner"`) is no word of his (case life-dismissal-read-as-his-drop).
  const isDrop = m.closed?.ending === "dropped";
  return recordEndingOf(at, isDrop, isDrop && !isLifeClosed);
}

function synthesizeStep(
  m: MatterNow,
  ref: string,
  kind: MatterStepNow["kind"],
  source: RawRef | undefined,
  step?: MatterNowStep
): MatterStepNow {
  const at = source?.at ?? m.lastEventAt;
  return {
    ...(step?.askAgainAt === undefined ? {} : { askAgainAt: step.askAgainAt }),
    at,
    by: source?.by,
    channel: source?.channel,
    day: localDate(at),
    ending: stepEndingFromMatter(m, step),
    kind,
    quote: source?.quote ?? titleOfMatter(m),
    ref,
    text: step?.text ?? m.goal,
    when:
      step?.due ??
      (typeof m.deadline === "string" && m.deadline !== ""
        ? localDate(m.deadline)
        : undefined),
    with: m.people[0],
  };
}

/** An observation's id: a step that stands only as its record (`resolveSteps`). */
const isObservationRef = (ref: string) => ref.startsWith("obs_");

function resolveSteps(
  m: MatterNow,
  resolved: MatterReading | null
): MatterStepNow[] {
  const byRef = new Map<string, MatterStepNow>();
  const stored = new Map(m.steps.map((s) => [stepRefOf(s), s]));
  for (const s of resolved?.steps ?? []) {
    const step = stored.get(s.ref);
    byRef.set(s.ref, {
      ...s,
      ...(step?.askAgainAt === undefined
        ? {}
        : { askAgainAt: step.askAgainAt }),
      // Its own stored ending (the observer's), else the matter's.
      ending: s.ending ?? stepEndingFromMatter(m, step),
    });
  }
  const sources = sourcesOfMatter(m);
  const sourceByRef = new Map(sources.map((s) => [s.ref, s]));
  for (const step of m.steps) {
    const ref = stepRefOf(step);
    if (byRef.has(ref)) {
      continue;
    }
    // A step with no record and no source of its own is not made up from another source's words and day: that read a
    // September fact as a December step due in September (#2120). Nor is an observation with no record now: it stands
    // only as itself, and absent it was read again away (replaced: its successor is its step; gone) or deleted. Made up
    // from its own source it read as one more copy of the goal that nothing could end (stale-7).
    const source = sourceByRef.get(ref);
    if (!source || isObservationRef(ref)) {
      continue;
    }
    byRef.set(ref, synthesizeStep(m, ref, step.kind ?? "to_do", source, step));
  }
  if (byRef.size === 0) {
    for (const s of sources.filter((x) => !isObservationRef(x.ref))) {
      byRef.set(s.ref, synthesizeStep(m, s.ref, "to_do", s));
    }
  }
  return [...byRef.values()].toSorted(
    (a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at)
  );
}

const HIS_OWN_RECORD_KINDS = new Set(["conversation", "matter", "payments"]);
const isHisOwnRecordRef = (ref: string) => {
  const r = parseRef(ref);
  return !("error" in r) && HIS_OWN_RECORD_KINDS.has(r.kind);
};

function projectMatter(
  m: MatterNow,
  resolved: MatterReading | null,
  rec: Pick<MatterRecords, "refOf"> & { speakerOf: Map<string, string> },
  today: string,
  overrides: MatterOverrides = []
): MatterView {
  const steps = resolveSteps(m, resolved);
  const openSteps = steps.filter(isOpenStep);
  const { lifecycle } = m;
  const open = isOpenMatter(m);
  const deadline =
    typeof m.deadline === "string" && m.deadline !== ""
      ? localDate(m.deadline)
      : undefined;
  const status = statusOf(
    { deadline, lifecycle, openSteps, since: localDate(m.lastEventAt), steps },
    today
  );
  const effective = withOverridesOf(m, overrides);
  const asleepUntil = asleepUntilOf(m, clock());
  // Roles from the steps as they end on his card (`resolveSteps`), never the book's view, which never saw the endings
  // (case card-contradicts-itself). A step with no record is Life's own, made from the matter's source: his only when
  // that source is his own record (his ask, a payment, a to-do item); one made from anything else (a message, a voice
  // turn, a unit, a file) has no known speaker, so an unknown sender's matter never reads as his and waits for his
  // Start (#2276).
  const roles = rolesOf(
    steps,
    (ref) =>
      rec.speakerOf.get(ref) ?? (isHisOwnRecordRef(ref) ? OWNER : undefined),
    rec.refOf
  );
  const extraWith = m.people.filter(
    (p) => !(roles.owedTo.includes(p) || roles.waitingOn.includes(p))
  );
  const sources = sourcesOfMatter(m);
  const contentAt =
    sources.reduce((best, s) => (s.at > best ? s.at : best), "") ||
    m.lastEventAt;
  return {
    areas: uniq([...(m.areas ?? []), ...(resolved?.areas ?? [])]),
    ...(m.askAgainAt === undefined ? {} : { askAgainAt: m.askAgainAt }),
    ...(asleepUntil === undefined ? {} : { asleepUntil }),
    ...(open ? {} : { closedAt: m.closed?.at ?? m.lastEventAt }),
    ...(isClosingMatter(m) &&
    m.closingRefs !== undefined &&
    m.closingRefs.length > 0
      ? { endingRecords: m.closingRefs.map((r) => r.ref) }
      : {}),
    goal: { at: contentAt, by: "life", text: m.goal },
    hasOwnOpenStep: roles.hasOwnOpenStep,
    id: m.id,
    important: open && (effective.impact ?? "medium") === "high",
    lifecycle,
    name: titleOfMatter(m),
    newestOpenStep: openSteps.at(-1),
    ...(m.nextStep
      ? { nextStep: { ...m.nextStep, at: contentAt, by: "life" as const } }
      : {}),
    openSteps,
    owedTo: roles.owedTo,
    projects: uniq([...m.projects, ...(resolved?.projects ?? [])]),
    sources,
    status,
    steps,
    waitingOn: roles.waitingOn,
    with: uniq([...roles.with, ...extraWith]),
  };
}

/** Project stored matters through their records and impact overrides, newest step first. */
export function matterBookOf(
  storedMatters: readonly MatterNow[],
  rec: MatterRecords,
  today: string,
  overrides: MatterOverrides = []
): MatterView[] {
  const views = matterReadingsOf(
    storedMatters.map((m) => ({
      areas: m.areas ?? [],
      id: m.id,
      name: titleOfMatter(m),
      projects: m.projects,
      steps: m.steps.map((s) => ({ ref: stepRefOf(s) })),
    })),
    rec,
    today
  );
  const resolvedById = new Map(views.map((v) => [v.id, v]));
  const speakers = {
    refOf: rec.refOf,
    speakerOf: new Map(rec.observations.map((o) => [o.id, o.speaker])),
  };
  return storedMatters
    .map((m) =>
      projectMatter(
        m,
        resolvedById.get(m.id) ?? null,
        speakers,
        today,
        overrides
      )
    )
    .toSorted((a, b) =>
      (b.steps.at(-1)?.day ?? "").localeCompare(a.steps.at(-1)?.day ?? "")
    );
}
