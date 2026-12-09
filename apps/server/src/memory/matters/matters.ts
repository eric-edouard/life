import { clock, daysBefore } from "../../core/clock";
import { readAppended, readChangeStamp } from "../../core/files";
import type { LifeIconKey } from "../../records/life-icon";
import type {
  DirectionPin,
  IconPin,
  ImportantPin,
  NextStep,
  ProjectPin,
} from "../../records/matter";
import type {
  Matter,
  MatterStep,
  StoredMatterSource,
} from "../../records/matter-version";
import { Correction } from "../../records/observation";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { readHomeArrival } from "../arrival-home";
import { matterOverridesNow } from "../instructions";
import {
  CORRECTIONS,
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
import {
  inheritEndings,
  READ_AGAIN,
  succeedsOf,
  successorsOf,
} from "../re-read-succession";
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
import { matterGateOf } from "./matter-delivery";
import { readMatterNow } from "./matter-folds";
import {
  episodeAt,
  type Finder,
  type FoundMatter,
  isActionable,
  isOpenStep,
  type MatterReading,
  type MatterRecords,
  type MatterStepNow,
  matterFinderOf,
  matterReadingsOf,
  ownerStepsOf,
  rolesOf,
  statusOf,
} from "./matter-steps";
import { readMattersNow } from "./matter-store";

// The one matter book (`matterBookOf`): the matter log (`readMattersNow`) read through the records as they stand
// (`matter-steps.ts`), with his pins (`matter-direction`, `matter-important`, `matter-icon`, `matter-project`,
// `deferred`), for every `readMatterBook` reader (the desk, decisions, situations, icons, thread views). The steps he
// owes that no matter holds are his owner steps (`ownerStepsOf`), read beside it, never in it.

/** A matter's goal or next step as it reads now, who said it (Life's draft or his word) and when. */
export type ByWhom<T> = T & { at: string; by: "life" | "owner" };

/** A matter in the book (`matterBookOf`): its steps as the records read now (`MatterReading`), its stored line, his pins on top. */
export interface MatterView extends MatterReading {
  /** When a matter closed (its stored `closedAt`): its end when no step is left to tell it (`matterEndOf`). */
  closedAt?: string;
  /** The records its latest direction cites as showing it over (a "looks over" draft has no `nextStep`); within the links step's reach (`isOutOfReach`). */
  endingRecords?: readonly string[];
  /** Where it is going (`directionsOf`); none until Life drafts one or he says it. */
  goal?: ByWhom<{ text: string }>;
  /** Open and marked important by his word (`importantIdsOf`): ranks with his urgent flag, and keeps it running while open. */
  important: boolean;
  /** What moves it now (`directionsOf`); none until Life drafts one or he says it. */
  nextStep?: ByWhom<NextStep>;
  /** His pick of its icon (`chosenIconsOf`); none while Life picks (`iconNow`). */
  ownerIcon?: LifeIconKey;
}

/** His pins as folded from his corrections (`readMatterPins`). */
interface HisPins {
  deferred: Map<string, string>;
  deferredHome: Map<string, string>;
  /** The matter his latest Later on each check held, as its `deferred` line named it then. */
  deferredMatter: Map<string, string>;
  directions: DirectionPin[];
  icons: IconPin[];
  important: ImportantPin[];
  projects: ProjectPin[];
  reopened: Correction[];
}

function addDeferred(
  pins: HisPins,
  c: Extract<Correction, { kind: "deferred" }>
) {
  const key = c.ref.replace(MOVE_STEP, "$1");
  pins.deferred.set(key, c.until);
  if (c.matter) {
    pins.deferredMatter.set(key, c.matter);
  } else {
    pins.deferredMatter.delete(key);
  }
  if (c.home) {
    pins.deferredHome.set(key, c.at);
  } else {
    pins.deferredHome.delete(key);
  }
}

const pinOf = (c: { at: string; matter?: string; steps: string[] }) => ({
  at: c.at,
  steps: c.steps,
  ...(c.matter ? { matter: c.matter } : {}),
});

/** His pins as folded from his corrections; cached by `readAppended`, so his Later and the matter pins share one fold. */
const readHisPins = () =>
  readAppended(
    CORRECTIONS,
    Correction,
    (last?: HisPins) => ({
      deferred: new Map(last?.deferred),
      deferredHome: new Map(last?.deferredHome),
      deferredMatter: new Map(last?.deferredMatter),
      directions: [...(last?.directions ?? [])],
      icons: [...(last?.icons ?? [])],
      important: [...(last?.important ?? [])],
      projects: [...(last?.projects ?? [])],
      reopened: [...(last?.reopened ?? [])],
    }),
    (pins, c) => {
      if (c.kind === "matter-direction") {
        pins.directions.push({
          ...pinOf(c),
          by: "owner",
          ...(c.goal ? { goal: c.goal } : {}),
          ...(c.nextStep ? { nextStep: c.nextStep } : {}),
        });
      } else if (c.kind === "matter-important") {
        pins.important.push({ ...pinOf(c), important: c.important });
      } else if (c.kind === "matter-icon") {
        pins.icons.push({ ...pinOf(c), icon: c.icon });
      } else if (c.kind === "matter-project") {
        pins.projects.push({ ...pinOf(c), project: c.project });
      } else if (c.kind === "deferred") {
        addDeferred(pins, c);
      } else if (c.kind === "matter-reopened") {
        pins.reopened.push(c);
      }
    }
  );

/** What is pinned to matters' steps (`pinnedOf` finds each one's matter): directions, important marks, icons, projects. Reads no matter log. */
export function readMatterPins(
  successors: ReadonlyMap<string, readonly string[]> = new Map()
) {
  const pinned = <P extends { steps: readonly string[] }>(list: readonly P[]) =>
    list.map((p) => ({
      ...p,
      steps: p.steps.flatMap((r) => [r, ...(successors.get(r) ?? [])]),
    }));
  const { directions, icons, important, projects, reopened } = readHisPins();
  return {
    directions: pinned(directions),
    icons: pinned(icons),
    important: pinned(important),
    projects: pinned(projects),
    reopened,
  };
}

/** His Later by the key it holds on now (`laterKeyOf`): until when (`deferred`), and since when it waits for home (`deferredHome`). */
export function readLaterPins(matterNow = readMatterNow()) {
  // Keyed outside the cached fold, which sees only the corrections file: a fold since moves his Later along.
  const his = readHisPins();
  const now = <V>(
    m: ReadonlyMap<string, V>,
    isNewer: (a: V, b: V) => boolean
  ) => {
    const out = new Map<string, V>();
    for (const [k, v] of m) {
      const key = laterKeyOf(k, matterNow);
      const had = out.get(key);
      if (had === undefined || isNewer(v, had)) {
        out.set(key, v);
      }
    }
    return out;
  };
  return {
    deferred: now(his.deferred, (a, b) => a > b),
    deferredHome: now(his.deferredHome, (a, b) => a > b),
  };
}

const MOVE = "move:";
const MOVE_STEP = /^(move:[^/]*)\/.*$/;
/** The key his Later holds on: a your move check's matter (`move:<matter>`, the matter it was folded into since), else the check. */
const laterKeyOf = (ref: string, matterNow = readMatterNow()) => {
  const key = ref.replace(MOVE_STEP, "$1");
  return key.startsWith(MOVE)
    ? `${MOVE}${matterNow(key.slice(MOVE.length))}`
    : key;
};

/**
 * The matter his Later on check `ref` holds now: the one its `deferred` line named, followed to where it was folded;
 * for a line from before it named one, a your move check's own (`laterKeyOf`) or a new matter check's, also followed.
 */
export const laterMatterOf = (ref: string, matterNow = readMatterNow()) => {
  const named = readHisPins().deferredMatter.get(ref.replace(MOVE_STEP, "$1"));
  if (named) {
    return matterNow(named);
  }
  const key = laterKeyOf(ref, matterNow);
  if (key.startsWith(MOVE)) {
    return key.slice(MOVE.length);
  }
  return key.startsWith("matter_") ? matterNow(key) : undefined;
};

/** Until when his Later holds check `ref` at `now` (its latest `deferred`), or undefined once it passed. */
export const laterUntilOf = (ref: string, now = clock()) =>
  readLaterUntil(now)(ref);

/**
 * His Later as it stands at `now`, read once: until when it holds a check (`laterUntilOf`), for a reader that asks of
 * many checks (his thread asks hundreds).
 */
export function readLaterUntil(now = clock()) {
  const matterNow = readMatterNow();
  const pins = readLaterPins(matterNow);
  const arrived = readHomeArrival() ?? "";
  return (ref: string) => {
    const key = laterKeyOf(ref, matterNow);
    const until = pins.deferred.get(key);
    if (!until || Date.parse(until) <= now.getTime()) {
      return;
    }
    const home = pins.deferredHome.get(key);
    return home && arrived > home ? undefined : until;
  };
}

/** The records every matter's steps are read from, as they stand today: episodes, observations, ledger, pins. */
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
    ...readMatterPins(successorsOf(observations)),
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
) => {
  const r = {
    ...records,
    ...readMatterPins(successorsOf(records.observations)),
  };
  return liveMatterBook(r, today);
};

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

/**
 * Each matter's goal and next step from his pins (`directionsOf`): a pin belongs to the matter its steps find
 * (`matterFinderOf`), so a re-group keeps it. His latest goal and his latest next step win. Pure.
 */
export function directionsOf<V extends FoundMatter>(
  find: Finder<V>,
  pins: readonly DirectionPin[]
) {
  const out = new Map<V, Pick<MatterView, "goal" | "nextStep">>();
  for (const [v, p] of pinnedOf(find, pins)) {
    const was = out.get(v) ?? {};
    out.set(v, {
      goal: p.goal ? { at: p.at, by: p.by, text: p.goal } : was.goal,
      nextStep: p.nextStep
        ? {
            ...contextKeptOf(p, was.nextStep),
            ...p.nextStep,
            at: p.at,
            by: p.by,
          }
        : was.nextStep,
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
  p.nextStep &&
  p.nextStep.context === undefined &&
  was?.context !== undefined &&
  was.kind === p.nextStep.kind &&
  was.waitsOn === p.nextStep.waitsOn
    ? { context: was.context }
    : {};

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
 * Each pin of his or Life's, oldest first, with the matter `find` finds by its steps (so a re-group keeps it); the
 * matter's id when written only breaks a tie (between matters holding as many of its steps, the one picked); a pin no
 * matter holds is left out. Pure.
 */
export function pinnedOf<
  V extends FoundMatter,
  P extends { at: string; matter?: string; steps: readonly string[] },
>(find: Finder<V>, pins: readonly P[]) {
  return pins
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .flatMap((p) => {
      const v = find(p.steps, p.matter);
      return v ? [[v, p] as const] : [];
    });
}

/** The ids of the matters `find` finds that his marks hold important (`pinnedOf`): the latest for a matter wins. Pure. */
export function importantIdsOf<V extends FoundMatter>(
  find: Finder<V>,
  pins: readonly ImportantPin[]
) {
  const marked = new Map(
    pinnedOf(find, pins).map(([v, p]) => [v.id, p.important])
  );
  return new Set([...marked].flatMap(([id, on]) => (on ? [id] : [])));
}

/** His project for each matter `find` finds (`pinnedOf`), by id: the latest pin for a matter wins. Pure. */
export const chosenProjectsOf = <V extends FoundMatter>(
  find: Finder<V>,
  pins: readonly ProjectPin[]
) => new Map(pinnedOf(find, pins).map(([v, p]) => [v.id, p.project]));

/** His icon for each matter `find` finds (`pinnedOf`), by id: the latest pin for a matter wins; null gives it back to Life. Pure. */
export const chosenIconsOf = <V extends FoundMatter>(
  find: Finder<V>,
  pins: readonly IconPin[]
) => new Map(pinnedOf(find, pins).map(([v, p]) => [v.id, p.icon]));

/** The ids of the matters he dismissed as new matter checks, each found (`find`, over the whole book, so the hand-out, the new matter check and the report agree) by the steps it was pinned to (`pins`). Pure. */
export const dismissedIdsOf = (
  find: Finder<FoundMatter>,
  pins: readonly (readonly string[])[]
) => new Set(pins.flatMap((p) => find(p)?.id ?? []));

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

/** The live matter book: the matter log (`readMattersNow`) projected with his pins and the records. */
export const liveMatterBook = (records: MatterRecords, today: string) =>
  matterBookOf(readMattersNow(deletionsNow(), records.refOf), records, today);

/** Each matter's move gate by id (`matterGateOf`), for `decisions.ts` and `matter-list.ts` (one gate, no split-brain). */
export function matterGatesOf(
  matters: readonly Matter[],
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

function stepEndingFromMatter(
  m: Matter,
  step?: MatterStep
): MatterStepNow["ending"] {
  const state =
    step?.ending ??
    (m.state === "open" || m.state === "offered" ? undefined : m.state);
  if (!state) {
    return undefined;
  }
  const at = m.closedAt ?? m.at;
  if (state === "ending_unconfirmed") {
    return { at, by: "link", quote: m.sources.at(-1)?.quote ?? m.title };
  }
  // His Drop only: Life's own dismissal (`closedBy`) is no word of his (case life-dismissal-read-as-his-drop).
  return {
    at,
    by: "record",
    ...(state === "dismissed" && !m.closedBy ? { dropped: true as const } : {}),
    why: state === "dismissed" ? "Dismissed." : "Done.",
  };
}

function synthesizeStep(
  m: Matter,
  ref: string,
  kind: MatterStepNow["kind"],
  source: StoredMatterSource | undefined,
  step?: MatterStep
): MatterStepNow {
  const at = source?.at ?? m.at;
  return {
    at,
    ...(source?.by && { by: source.by }),
    ...(source?.channel && { channel: source.channel }),
    day: localDate(at),
    ending: stepEndingFromMatter(m, step),
    kind,
    quote: source?.quote ?? m.title,
    ref,
    text: m.goal,
    when: step?.due ?? (m.deadline ? localDate(m.deadline) : undefined),
    with: m.people[0],
  };
}

/** An observation's id: a step that stands only as its record (`resolveSteps`). */
const isObservationRef = (ref: string) => ref.startsWith("obs_");

function resolveSteps(
  m: Matter,
  resolved: MatterReading | null
): MatterStepNow[] {
  const byRef = new Map<string, MatterStepNow>();
  const stored = new Map(m.steps.map((s) => [s.ref, s]));
  for (const s of resolved?.steps ?? []) {
    byRef.set(s.ref, {
      ...s,
      // Its own stored ending (the observer's), else the matter's.
      ending: s.ending ?? stepEndingFromMatter(m, stored.get(s.ref)),
    });
  }
  const sourceByRef = new Map(m.sources.map((s) => [s.sourceRef, s]));
  const hasResolved = (resolved?.steps.length ?? 0) > 0;
  for (const step of m.steps) {
    if (byRef.has(step.ref)) {
      continue;
    }
    // Migrated `unit_...` container anchors resolve to episodes/observations in `resolved`: never synthesize a fake step when resolved already holds them.
    if (step.ref.startsWith("unit_") && hasResolved) {
      continue;
    }
    // A step with no record and no source of its own is not made up from another source's words and day: that read a
    // September fact as a December step due in September (#2120). Nor is an observation with no record now: it stands
    // only as itself, and absent it was read again away (replaced: its successor is its step; gone) or deleted. Made up
    // from its own source it read as one more copy of the goal that nothing could end (stale-7).
    const source = sourceByRef.get(step.ref);
    if (!source || isObservationRef(step.ref)) {
      continue;
    }
    byRef.set(step.ref, synthesizeStep(m, step.ref, step.kind, source, step));
  }
  if (byRef.size === 0) {
    for (const s of m.sources.filter((x) => !isObservationRef(x.sourceRef))) {
      byRef.set(s.sourceRef, synthesizeStep(m, s.sourceRef, "to_do", s));
    }
  }
  return [...byRef.values()].toSorted(
    (a, b) => a.day.localeCompare(b.day) || a.at.localeCompare(b.at)
  );
}

/**
 * Where a stored matter stands now (docs/glossary.md, "matter phase"): closed by its stored state (`done` and
 * `dismissed` read done, `ending_unconfirmed` probably done); else closed once every to-do, promise, wait and to-do
 * item has ended (probably done while a link alone ended one: his word still closes it), though the log reads it open
 * until the night writes its close (`closeRetiredMatters`, the one place that decides it; case matter-open-after-steps-ended);
 * else open, where `statusOf` says. Pure.
 */
export function matterPhaseOf(
  m: Pick<Matter, "at" | "deadline" | "state">,
  steps: readonly MatterStepNow[],
  today: string
): { open: boolean; openSteps: MatterStepNow[]; status: MatterView["status"] } {
  const openSteps = steps.filter(isOpenStep);
  const closed = (status: MatterView["status"]) => ({
    open: false,
    openSteps,
    status,
  });
  if (m.state === "done" || m.state === "dismissed") {
    return closed("done");
  }
  if (m.state === "ending_unconfirmed") {
    return closed("probably_done");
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
      { deadline, open: true, openSteps, since: localDate(m.at), steps },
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
  m: Matter,
  resolved: MatterReading | null,
  rec: Pick<MatterRecords, "refOf"> & { speakerOf: Map<string, string> },
  today: string
): MatterView {
  const steps = resolveSteps(m, resolved);
  const { open, openSteps, status } = matterPhaseOf(m, steps, today);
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
  const contentAt =
    m.sources.reduce((best, s) => (s.at > best ? s.at : best), "") || m.at;
  return {
    areas: uniq([...m.areas, ...(resolved?.areas ?? [])]),
    ...(open ? {} : { closedAt: m.closedAt ?? m.at }),
    ...(m.state === "ending_unconfirmed" && m.closingRefs?.length
      ? { endingRecords: m.closingRefs }
      : {}),
    goal: { at: contentAt, by: "life", text: m.goal },
    hasOwnOpenStep: roles.hasOwnOpenStep,
    id: m.id,
    // His pin alone (`matterBookOf`); `impact` is the observer's, never his mark.
    important: false,
    name: m.title,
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
 * The one matter book: `storedMatters` read through their records (`matterReadingsOf`), his pins on top, once: his goal, his next step unless Life's is newer
 * (`directionsOf`), his important mark, icon and project. The newest step first. Pure.
 */
export function matterBookOf(
  storedMatters: readonly Matter[],
  rec: MatterRecords,
  today: string
): MatterView[] {
  const views = matterReadingsOf(
    storedMatters.map((m) => ({
      areas: m.areas,
      id: m.id,
      name: m.title,
      projects: m.projects,
      steps: m.steps.map((s) => ({ ref: s.ref })),
    })),
    rec,
    today
  );
  const resolvedById = new Map(views.map((v) => [v.id, v]));
  const speakers = {
    refOf: rec.refOf,
    speakerOf: new Map(rec.observations.map((o) => [o.id, o.speaker])),
  };
  const projected = storedMatters.map((m) =>
    projectMatter(m, resolvedById.get(m.id) ?? null, speakers, today)
  );
  const book = projected;
  const find = matterFinderOf(book);
  const directions = directionsOf(find, rec.directions);
  const marked = importantIdsOf(find, rec.important);
  const icons = chosenIconsOf(find, rec.icons);
  const projects = chosenProjectsOf(find, rec.projects);
  return book
    .map((v): MatterView => {
      const d = directions.get(v);
      const ownerIcon = icons.get(v.id);
      const project = projects.get(v.id);
      const nextStep =
        d?.nextStep && !(v.nextStep && v.nextStep.at > d.nextStep.at)
          ? d.nextStep
          : v.nextStep;
      return {
        ...v,
        important: v.open && marked.has(v.id),
        // His word of its project is its one project: what it shows under and the agent that takes it follow.
        ...(project ? { projects: [project] } : {}),
        ...(d?.goal ? { goal: d.goal } : {}),
        ...(nextStep ? { nextStep } : {}),
        ...(ownerIcon ? { ownerIcon } : {}),
      };
    })
    .toSorted((a, b) =>
      (b.steps.at(-1)?.day ?? "").localeCompare(a.steps.at(-1)?.day ?? "")
    );
}
