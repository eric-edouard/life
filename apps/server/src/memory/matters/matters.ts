import { clock, daysBefore } from "../../core/clock";
import { readChangeStamp } from "../../core/files";
import type { NextStep } from "../../records/matter";
import {
  type MatterNow,
  type MatterNowStep,
  type RawRef,
  sourcesOfMatter,
  titleOfMatter,
} from "../../records/matter-event";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { matterOverridesNow } from "../instructions";
import {
  deletionsNow,
  EPISODES,
  EXTRACTED,
  episodesWhere,
  LEDGER,
  MATTER_LOG,
  OBSERVATIONS,
  observationStatusOf,
  readBy,
  readLedger,
  SUPERSESSIONS,
  UNRESOLVED,
} from "../memory-files";
import { peopleStampOf } from "../people-stamp";
import { inheritEndings, READ_AGAIN, succeedsOf } from "../re-read-succession";
import { OWNER } from "../read-truth";
import { parseRef } from "../refs";
import {
  agentReportsRetiredOf,
  isAgentReportSpeaker,
  outdatedBy,
  reopenedAtOf,
} from "../retirements";
import { isAgentReport, isMailerHandle, UNKNOWN } from "../units";
import { observationsNow, type People } from "../who";
import { localDate } from "../zones";
import {
  type GateMatter,
  type MatterOverrides,
  matterGateOf,
  withOverridesOf,
} from "./matter-delivery";
import { isClosingMatter, isOpenMatter } from "./matter-events";
import {
  readUnmergedMattersIndexed,
  resolveMatterPeople,
} from "./matter-index-reads";
import {
  episodeAt,
  type FoundMatter,
  isActionable,
  isOpenStep,
  type MatterReading,
  type MatterRecords,
  type MatterStepNow,
  matterReadingsOf,
  ownerStepsOf,
  rolesOf,
  statusOf,
} from "./matter-steps";

// The one matter book (`matterBookOf`): the indexed matter log (`readUnmergedMattersIndexed`) read through the records
// as they stand (`matter-steps.ts`), for every `readMatterBook` reader (the desk, decisions, situations, icons, thread
// views). The steps he owes that no matter holds are his owner steps (`ownerStepsOf`), read beside it, never in it.

/** A matter in the book (`matterBookOf`): its steps as the records read now (`MatterReading`) and its stored line. */
export interface MatterView extends MatterReading {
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
}

/** The records every matter's steps are read from, as they stand today: episodes, observations, ledger. */
export async function readMatterRecords(people: People) {
  // Taken before the reads: a write during them moves it, so a later `isMatterRecordsCurrent` never trusts a mixed read.
  const stamp = matterRecordsStampOf();
  const [episodes, now] = await Promise.all([
    episodesWhere(() => true),
    observationsNow(people),
  ]);
  const { statusInputs } = now;
  const observations = succeedsOf(
    now.observations,
    now.all.filter((o) =>
      READ_AGAIN.includes(observationStatusOf(o, statusInputs).state)
    )
  );
  const ledger = readLedger();
  const atOf = new Map<string, string>([
    ...episodes.map((e): [string, string] => [e.id, episodeAt(e)]),
    ...observations.map((o): [string, string] => [o.id, o.at]),
  ]);
  const reopenedAt = reopenedAtOf(people.corrections);
  const succeeded = new Set(observations.flatMap((o) => o.succeeds ?? []));
  const retired = new Map(
    [
      // First, so a recorded retirement of the same fact (later in the list) wins.
      ...agentReportsRetiredOf(
        observations,
        isAgentReportSpeaker(isAgentReport)
      ),
      ...outdatedBy(people.corrections).filter((r) =>
        succeeded.has(r.observation)
      ),
      ...statusInputs.retired.values(),
    ].map((r) => [
      r.observation,
      r.by === r.observation
        ? { at: r.at, why: r.why, ...(r.dropped ? { dropped: r.dropped } : {}) }
        : { at: atOf.get(r.by) ?? r.at, replacedBy: r.by, why: r.why },
    ])
  );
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
    stamp,
    todoItems: [...todoItemsOf(ledger).values()],
  };
}

/** Whether no file `readMatterRecords` reads changed since `records` were read (their `stamp`): a correction, ledger line, pin or episode written since means a read again. */
export const isMatterRecordsCurrent = (records: { stamp: string }) =>
  records.stamp === matterRecordsStampOf();

/** Every matter on `today`, with the records it was read from and his owner steps (`ownerStepsOf`). */
export const readMatterBookAndRecords = async (people: People, today: string) =>
  matterBookAndRecordsOf(await readMatterRecords(people), today);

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
  today: string
) =>
  ownerStepsOf(
    records,
    new Set(book.flatMap((v) => v.steps.map((s) => s.ref))),
    today
  );

/** The book again on `today` from records already read. */
export const matterBookAgain = (
  records: Awaited<ReturnType<typeof readMatterRecords>>,
  today: string
) => liveMatterBook(records, today);

/** Every matter on `today`, as the stored lines and the records say now. */
export const readMatterBook = async (people: People, today: string) =>
  (await readMatterBookAndRecords(people, today)).book;

/** How many days from its first step a new matter is offered: Life's "Start an agent on this?" lapses after them, and nothing starts. */
export const NEW_MATTER_DAYS = 7;
/** The last day of a matter's offer window (`NEW_MATTER_DAYS` from its first step's day); none for a matter with no step. Pure. */
export const offerEndOf = (v: { steps: readonly { day: string }[] }) => {
  const [first] = v.steps;
  return first && daysBefore(first.day, 1 - NEW_MATTER_DAYS);
};

/** A matter's text in meaning: its name and goal. What its net (`netOf`) and its icon (`readIconPicks`) compare. Pure. */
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
      by?: "life";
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

const uniq = <T>(list: readonly T[]) => [...new Set(list)];

/** Every file the matter records (`readMatterRecords`) are read from but who people are (`peopleStampOf`) and units. */
const MATTER_RECORD_READS = [
  EPISODES,
  EXTRACTED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNRESOLVED,
];

/** What last changed in what the matter records are read from, units aside: the people stamp (the lid map and pictures' index too) and the records' files, with `extra`. */
const matterRecordsStampOf = (extra: readonly string[] = []) =>
  `${peopleStampOf()}/${readChangeStamp([...MATTER_RECORD_READS, ...extra])}`;

/** What last changed in what the matter book is read from (the records and the matter log), units aside, with `extra`: one key for every cache of the book. */
export const matterBookStampOf = (extra: readonly string[] = []) =>
  matterRecordsStampOf([MATTER_LOG, ...extra]);

/** The live matter book: the indexed matter log projected with his instructions and the records. */
export const liveMatterBook = (records: MatterRecords, today: string) =>
  matterBookOf(
    readUnmergedMattersIndexed(deletionsNow()).map((m) =>
      resolveMatterPeople(m, records.refOf)
    ),
    records,
    today,
    matterOverridesNow(clock())
  );

/** Each matter's move gate by id (`matterGateOf`), for `decisions.ts` and `matter-list.ts` (one gate, no split-brain). */
export function matterGatesOf(
  matters: readonly GateMatter[],
  now: Date,
  minImpact?: Parameters<typeof matterGateOf>[2],
  overrides = matterOverridesNow(now)
): (matterId: string) => ReturnType<typeof matterGateOf> {
  const byId = new Map(matters.map((m) => [m.id, m]));
  return (matterId: string) => {
    const m = byId.get(matterId);
    return m && matterGateOf(m, now, minImpact, overrides);
  };
}

const stepRefOf = (s: MatterNowStep) => s.refs[0]?.ref ?? s.id;

const isLifeClosed = (m: MatterNow) =>
  Boolean(
    m.closed && m.closed.proof !== "owner" && m.closed.proof !== "legacy"
  );

function stepEndingFromMatter(
  m: MatterNow,
  step?: MatterNowStep
): MatterStepNow["ending"] {
  const at = m.closed?.at ?? m.lastEventAt;
  if (step?.isClosing) {
    return {
      at: m.lastEventAt,
      by: "link",
      quote: sourcesOfMatter(m).at(-1)?.quote ?? titleOfMatter(m),
    };
  }
  if (step?.ending) {
    const dropped =
      step.ending === "dropped" &&
      (step.endedBy === "owner" ||
        step.endedBy === "legacy" ||
        !isLifeClosed(m));
    return {
      at,
      by: "record",
      ...(dropped ? { dropped: true as const } : {}),
      why: step.ending === "dropped" ? "Dismissed." : "Done.",
    };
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
  return {
    at,
    by: "record",
    ...(isDrop && !isLifeClosed(m) ? { dropped: true as const } : {}),
    why: isDrop ? "Dismissed." : "Done.",
  };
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
    at,
    by: source?.by,
    channel: source?.channel,
    day: localDate(at),
    ending: stepEndingFromMatter(m, step),
    kind,
    quote: source?.quote ?? titleOfMatter(m),
    ref,
    text: m.goal,
    when: step?.due ?? (m.deadline ? localDate(m.deadline) : undefined),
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
    byRef.set(s.ref, {
      ...s,
      // Its own stored ending (the observer's), else the matter's.
      ending: s.ending ?? stepEndingFromMatter(m, stored.get(s.ref)),
    });
  }
  const sources = sourcesOfMatter(m);
  const sourceByRef = new Map(sources.map((s) => [s.ref, s]));
  const hasResolved = (resolved?.steps.length ?? 0) > 0;
  for (const step of m.steps) {
    const ref = stepRefOf(step);
    if (byRef.has(ref)) {
      continue;
    }
    // Migrated `unit_...` container anchors resolve to episodes/observations in `resolved`: never synthesize a fake step when resolved already holds them.
    if (ref.startsWith("unit_") && hasResolved) {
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

/**
 * Where a stored matter stands now (docs/glossary.md, "matter phase"): closed by its stored lifecycle; else closed
 * once every to-do, promise, wait and to-do item has ended (probably done while a link alone ended one: his word still
 * closes it); else open, where `statusOf` says. Pure.
 */
export function matterPhaseOf(
  m: Pick<MatterNow, "deadline" | "lastEventAt" | "lifecycle">,
  steps: readonly MatterStepNow[],
  today: string
): { open: boolean; openSteps: MatterStepNow[]; status: MatterView["status"] } {
  const openSteps = steps.filter(isOpenStep);
  const closed = (status: MatterView["status"]) => ({
    open: false,
    openSteps,
    status,
  });
  if (isClosingMatter(m)) {
    return closed("probably_done");
  }
  if (!isOpenMatter(m)) {
    return closed("done");
  }
  const actionable = steps.filter((s) => isActionable(s.kind));
  if (actionable.length > 0 && openSteps.length === 0) {
    return closed(
      actionable.some((s) => s.ending?.by === "link") ? "probably_done" : "done"
    );
  }
  const deadline = m.deadline ? localDate(m.deadline) : undefined;
  return {
    open: true,
    openSteps,
    status: statusOf(
      {
        deadline,
        open: true,
        openSteps,
        since: localDate(m.lastEventAt),
        steps,
      },
      today
    ),
  };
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
  const { open, openSteps, status } = matterPhaseOf(m, steps, today);
  const effective = withOverridesOf(m, overrides);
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
    ...(open ? {} : { closedAt: m.closed?.at ?? m.lastEventAt }),
    ...(isClosingMatter(m) && m.closingRefs?.length
      ? { endingRecords: m.closingRefs.map((r) => r.ref) }
      : {}),
    goal: { at: contentAt, by: "life", text: m.goal },
    hasOwnOpenStep: roles.hasOwnOpenStep,
    id: m.id,
    important: open && (effective.impact ?? "medium") === "high",
    name: titleOfMatter(m),
    newestOpenStep: openSteps.at(-1),
    ...(m.nextStep
      ? { nextStep: { ...m.nextStep, at: contentAt, by: "life" as const } }
      : {}),
    open,
    openSteps,
    owedTo: roles.owedTo,
    projects: uniq([...m.projects, ...(resolved?.projects ?? [])]),
    status,
    steps,
    waitingOn: roles.waitingOn,
    with: uniq([...roles.with, ...extraWith]),
  };
}

/**
 * The one matter book: `storedMatters` read through their records (`matterReadingsOf`), with `overrides` applied to
 * impact for `important`. The newest step first. Pure.
 */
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
