import {
  type Matter,
  type MatterSource,
  type MatterStep,
  replyChatsOf,
} from "../../records/matter-version";
import { readHisChats } from "../his-chats";
import { effectOf, instructionsNow, instructionsOn } from "../instructions";
import {
  CONTACT_PEOPLE,
  CORRECTIONS,
  deletionsNow,
  EPISODES,
  EXTRACTED,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INFERRED,
  LEDGER,
  MATTER_VERSIONS,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNRESOLVED,
} from "../memory-files";
import { OWNER, TRUTH } from "../read-truth";
import { localDate } from "../zones";
import { matterGateOf } from "./matter-delivery";
import { subjectOfMatter } from "./matter-filter";
import { chosenIconsOf, chosenProjectsOf, importantIdsOf } from "./matter-pins";
import { readMatters } from "./matter-store";
import type { MatterRecords, MatterStepNow, MatterView } from "./matter-view";
import {
  directionsOf,
  isActionable,
  isOpenStep,
  matterFinderOf,
  matterViewsOf,
  rolesOf,
  statusOf,
} from "./matter-view";

// The one matter book (`matterBookOf`): `memory/matter-versions.jsonl` read through the records as they stand, with
// his pins, for every `readMatterBook` reader (the desk, checks, situations, icons, thread views).

const uniq = <T>(list: readonly T[]) => [...new Set(list)];

/** Every file the matter book is read from, units aside (for change-stamp invalidation). */
export const MATTER_BOOK_READS = [
  MATTER_VERSIONS,
  CONTACT_PEOPLE,
  CORRECTIONS,
  EPISODES,
  EXTRACTED,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  INFERRED,
  LEDGER,
  OBSERVATIONS,
  SUPERSESSIONS,
  TRUTH,
  UNRESOLVED,
];

/** The live matter book: `matter-versions.jsonl` projected with his pins and the records. */
export const liveMatterBook = (records: MatterRecords, today: string) =>
  matterBookOf(readMatters(deletionsNow(), records.refOf), records, today);

/**
 * Each matter's move gate by id (`matterGateOf`), for `decisions.ts` and `matter-list.ts` (one gate, no split-brain). A
 * reply he owes in a chat he has written in (`readHisChats`) is never `quiet`: it is handed out for a draft and shown like
 * any, by default (his yes of 6 Dec 2026), unless his `no-drafts` is in force on it (`instructionsNow`); his snooze or Later still
 * hides it. A stranger's stays quiet.
 */
export function matterGatesOf(
  matters: readonly Matter[],
  now: Date,
  { hisChats, live } = { hisChats: readHisChats(), live: instructionsNow() }
): (matterId: string) => ReturnType<typeof matterGateOf> {
  const byId = new Map(matters.map((m) => [m.id, m]));
  return (matterId: string) => {
    const m = byId.get(matterId);
    const gate = m && matterGateOf(m, now);
    return gate === "quiet" &&
      m &&
      replyChatsOf(m).some((c) => hisChats.has(c)) &&
      effectOf(
        instructionsOn(live, subjectOfMatter(m)),
        "drafts",
        "no-drafts"
      ) !== false
      ? undefined
      : gate;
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
  source: MatterSource | undefined,
  step?: MatterStep
): MatterStepNow {
  const at = source?.at ?? m.at;
  return {
    at,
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

function resolveSteps(m: Matter, resolved: MatterView | null): MatterStepNow[] {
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
 * item has ended (probably done while a link alone ended one: his word still closes it), though its state still reads
 * open until the next look (case matter-open-after-steps-ended); else open, where `statusOf` says. Pure.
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

function projectMatter(
  m: Matter,
  resolved: MatterView | null,
  rec: Pick<MatterRecords, "refOf"> & { speakerOf: Map<string, string> },
  today: string
): MatterView {
  const steps = resolveSteps(m, resolved);
  const { open, openSteps, status } = matterPhaseOf(m, steps, today);
  // Roles from the steps as they end on his card (`resolveSteps`), never the book's view, which never saw the endings
  // (case card-contradicts-itself). A step with no record is Life's own made for him: his.
  const roles = rolesOf(
    steps,
    (ref) => rec.speakerOf.get(ref) ?? OWNER,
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
    lone: false,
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
 * The one matter book: `storedMatters` read through their records (`matterViewsOf`), then the open observations and
 * to-do items no matter holds as matters of one, his pins on top, once: his goal, his next step unless Life's is newer
 * (`directionsOf`), his important mark, icon and project. The newest step first. Pure.
 */
export function matterBookOf(
  storedMatters: readonly Matter[],
  rec: MatterRecords,
  today: string
): MatterView[] {
  const views = matterViewsOf(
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
  const resolvedById = new Map(
    views.filter((v) => !v.lone).map((v) => [v.id, v])
  );
  const speakers = {
    refOf: rec.refOf,
    speakerOf: new Map(rec.observations.map((o) => [o.id, o.speaker])),
  };
  const projected = storedMatters.map((m) =>
    projectMatter(m, resolvedById.get(m.id) ?? null, speakers, today)
  );
  const held = new Set(projected.flatMap((v) => v.steps.map((s) => s.ref)));
  const book = [
    ...projected,
    ...views.filter((v) => v.lone && !v.steps.some((s) => held.has(s.ref))),
  ];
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
