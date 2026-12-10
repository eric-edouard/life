import { clock } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import type { MatterNow } from "../../records/matter-event";
import { goalsOf } from "../../records/owner-text";
import type { Project } from "../../records/project";
import { isUnderway } from "../../records/project";
import type { LifeIconKey } from "../../wire/life-icons";
import { communicationStylesOf } from "../communication-styles/communication-style-read";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { agentQuestionsNow } from "../decisions/agent-questions";
import type { Party } from "../identity/party";
import { nameKey } from "../identity/unit-names";
import { iconNow, readIconPicks } from "../ledger/icon-picks";
import {
  instructionsNow,
  instructionsOn,
  isLiveOf,
  modeOf,
  readInstructions,
} from "../ledger/instructions";
import {
  projectOf,
  projectStepRefsOf,
  readMatterSituationNow,
  readProjectSituationNow,
  readProjectSituationsNow,
} from "../pages/situation-parts";
import type { People } from "../people/read-people";
import { meant, readPeople } from "../people/read-people";
import { rankContextOf, rankedMattersOf } from "../reads/read-open-items";
import type { MoveGate } from "../reads/your-move";
import { isMoveHiddenOf, moveGateNow } from "../reads/your-move";
import { MATTER_LOG } from "../store/memory-paths";
import { dayNow } from "../time/zone-store";
import type { AgentHold, StandingAgent } from "./held-matters";
import { isHeldOf, selectWorkerOf } from "./held-matters";
import { askLookAtOf, nextLookOfMatter } from "./matter-attention";
import { isMoveEndBack } from "./matter-controls";
import type { GateMatter } from "./matter-delivery";
import { matterGateOf, readGateMatters } from "./matter-delivery";
import { isOpenMatter } from "./matter-events";
import { matterSubjectOf, readChatsOfMatters } from "./matter-filter";
import { isOwnerHoldingOf, readOpenMatterHolders } from "./matter-folds";
import {
  readDismissedMatterIds,
  readMergedInto,
  readOpenMattersIndexed,
} from "./matter-index-reads";
import {
  isOwedByHim,
  isRunning,
  matterEndOf,
  matterFinderOf,
  matterOfSteps,
  matterPeopleOf,
} from "./matter-steps";
import type { MatterView } from "./matters";
import {
  nextStepNow,
  offerEndOf,
  readMatterBook,
  readMatterBookAndRecords,
} from "./matters";
import { moveEndToUndoOf } from "./move-ended";

// The connector's reads of matters (`read_matters`, `read_matter`): the matters as `matterOf` reads them now, as data
// (his phone app and the models read the same). Reads only.

/** The id of the project or area `query` is, by id or name; undefined when it is neither. */
export const namedIdOf = (
  list: { id: string; name: string }[],
  query: string
) =>
  (
    list.find((x) => x.id === query) ??
    list.find((x) => nameKey(x.name) === nameKey(query))
  )?.id;

type Role = "owedTo" | "waitingOn" | "with";
const ROLES: readonly Role[] = ["owedTo", "waitingOn", "with"];

/**
 * A matter as the readers give it (`read_matters`, `read_matter`; data, the same for his app and the models): where it
 * stands, its goal (`by`: Life's draft or his word) and next step as they read now, its people by role, areas and
 * projects (by name: the filters `read_matters` takes), and the instant of its last step. A field with nothing in it is left out: a list of matters stays small for a model.
 */
export interface MatterRow {
  areas?: string[];
  /** The earliest date among its open steps (a day); left out when none has one. */
  dueOn?: string;
  /** When it ended, closed only (`matterEndOf`). */
  endedAt?: string;
  goal?: { by: "life" | "owner"; text: string };
  /** Its icon (`iconNow`): his pick, else Life's; left out with neither. */
  icon?: { by: "life" | "owner"; key: LifeIconKey };
  id: string;
  /** Marked important by his word (`MatterView.important`); left out when not. */
  important?: true;
  lastStepAt?: string;
  name: string;
  newestOpenStep?: { day: string; text: string };
  nextStep?: Pick<
    NonNullable<ReturnType<typeof nextStepNow>>,
    "by" | "kind" | "text" | "waitsOn"
  >;
  /** The instant of its first step. */
  openedAt?: string;
  /** How it ended, closed only (`matterEndOf`). */
  outcome?: NonNullable<ReturnType<typeof matterEndOf>>["outcome"];
  /** The people by role, as parties (`partyOf`). */
  people?: Partial<Record<Role, Party[]>>;
  /** The project it shows under (`projectOf`), its status as stored (the app shows active and waiting as underway). */
  project?: MatterProject;
  projects?: string[];
  status: MatterView["status"];
}

/** A matter's project as the readers give it: its id, name and status as stored in his directory. */
type MatterProject = Pick<Project, "id" | "name" | "status">;

/** The decisions he has not answered yet, for `nextStepNow`. */
export const openAgentQuestions = () =>
  agentQuestionsNow().filter((d) => d.state === "open");

/** `list`, or nothing when it is empty. */
const some = <T>(list: T[]) => (list.length > 0 ? list : undefined);

/** An area's or a project's name by its id, from his directory (the id when it names none). */
const nameIn = (list: { id: string; name: string }[], id: string) =>
  list.find((x) => x.id === id)?.name ?? id;

function rowOf(
  v: MatterView,
  { partyOf, truth }: Pick<People, "partyOf" | "truth">,
  decisions: ReturnType<typeof openAgentQuestions>,
  picks: ReturnType<typeof readIconPicks>
): MatterRow {
  const project = projectOf(truth)(v);
  const next = nextStepNow(v, decisions);
  const people = Object.fromEntries(
    ROLES.flatMap((role) =>
      v[role].length > 0 ? [[role, v[role].map(partyOf)]] : []
    )
  );
  const end = matterEndOf(v);
  return {
    areas: some(v.areas.map((id) => nameIn(truth.areas, id))),
    dueOn: v.openSteps
      .flatMap((s) => (s.when ? [s.when] : []))
      .toSorted()
      .at(0),
    endedAt: end?.at,
    goal: v.goal && { by: v.goal.by, text: v.goal.text },
    icon: iconNow(v, picks),
    id: v.id,
    important: v.important || undefined,
    lastStepAt: v.steps.at(-1)?.at,
    name: v.name,
    newestOpenStep: v.newestOpenStep && {
      day: v.newestOpenStep.day,
      text: v.newestOpenStep.text,
    },
    nextStep: next && {
      by: next.by,
      kind: next.kind,
      text: next.text,
      waitsOn: next.waitsOn,
    },
    openedAt: v.steps.at(0)?.at,
    outcome: end?.outcome,
    people: Object.keys(people).length > 0 ? people : undefined,
    project: project && {
      id: project.id,
      name: project.name,
      status: project.status,
    },
    projects: some(v.projects.map((id) => nameIn(truth.projects, id))),
    status: v.status,
  };
}

/**
 * Whether a matter needs him: its next step is his decision or something only he does (`wait_decision`, `wait_owner`; a
 * stuck matter is stuck whatever its next step says), a check about it is in his `now` part (`nowDecisions`), or it holds his
 * step (`isYourMove`: its your move card is open). The one rule,
 * for the row's flag dot and the Needs you filter on his phone, and for the night's count. Pure.
 */
export const needsYouOf = (
  m: { nextStep?: { kind: string }; status: string },
  nowDecisions: number,
  isYourMove = false
) =>
  (m.status !== "stuck" &&
    (m.nextStep?.kind === "wait_decision" ||
      m.nextStep?.kind === "wait_owner")) ||
  nowDecisions > 0 ||
  isYourMove;

/** A matter's steps' ids: what an agent working on it is anchored on. */
/**
 * Whether a matter is in a scope: of an area and of a project when given, or in no project (`noProject`: the project it
 * shows under, `projectOf`, is none). The one rule of the matters list.
 */
export const isInScope = (
  truth: Pick<People["truth"], "projects">,
  s: { area?: string; noProject?: boolean; project?: string }
) => {
  const of = projectOf(truth);
  return (v: Pick<MatterView, "areas" | "projects">) =>
    (!s.area || v.areas.includes(s.area)) &&
    (!s.project || v.projects.includes(s.project)) &&
    (!s.noProject || of(v) === undefined);
};

/** Which matters a read lists: running (open and not dormant, or important: `isRunning`), open (the quiet ones too), or closed. */
export const MATTER_STATES = ["running", "open", "closed"] as const;
type MatterState = (typeof MATTER_STATES)[number];
const IS_IN_STATE: Record<MatterState, (v: MatterView) => boolean> = {
  closed: (v) => !isOpenMatter(v),
  open: (v) => isOpenMatter(v),
  running: isRunning,
};
/** A page of closed matters: this many, newest ended first. */
export const CLOSED_PAGE = 50;

/** A closed matter's place in the pages: its end's instant, then its id (ties keep their order across a page's edge). */
const closedKeyOf = (at: string | number, id = "") =>
  `${new Date(at).toISOString()}|${id}`;

/** A matter of a parked or done project, or a quiet one, ranks after every other: a stable partition, quiet before parked. */
const sunkOf = (isParked: (v: MatterView) => boolean) => (v: MatterView) =>
  (isParked(v) ? 2 : 0) + (isRunning(v) ? 0 : 1);

/**
 * The matters of the book `read` gives in a `state` (running when not given; `MATTER_STATES`), of one `person`, `project`
 * or `area` when given, or of an area in no project. Open ones ranked as `read_day`'s Due (`rankedMattersOf`), quiet and
 * parked ones last; closed ones newest ended first (`matterEndOf`), a page of `CLOSED_PAGE` before `before` (the last
 * page's `nextBefore`, or an instant), with `nextBefore` when more are left. With what rows are read from and what `read` gave. Throws when a name goes by no one known.
 */
export async function rankedMatters<R extends { book: MatterView[] }>(
  q: {
    area?: string;
    before?: string;
    noProject?: boolean;
    person?: string;
    project?: string;
    state?: MatterState;
  },
  read: (people: People, today: string) => Promise<R>,
  given?: People
) {
  const people = given ?? (await readPeople());
  const { truth } = people;
  const known = q.person ? meant(q.person, people).known : undefined;
  const area = q.area ? namedIdOf(truth.areas, q.area) : undefined;
  const project = q.project ? namedIdOf(truth.projects, q.project) : undefined;
  const missing = [
    q.person && !known ? "person" : "",
    q.area && !area ? "area" : "",
    q.project && !project ? "project" : "",
  ].find(Boolean);
  if (missing) {
    throw new Error(`No ${missing} goes by that name.`);
  }
  const ref = known && `person:${known}`;
  const today = dayNow();
  const r = await read(people, today);
  const isIn = isInScope(truth, { area, noProject: q.noProject, project });
  const isInState = IS_IN_STATE[q.state ?? "running"];
  const picked = r.book.filter(
    (v) =>
      isInState(v) &&
      (!ref || ROLES.some((role) => v[role].includes(ref))) &&
      isIn(v)
  );
  const decisions = openAgentQuestions();
  const base = { ...r, decisions, people, project };
  if (q.state === "closed") {
    const [at, id] = (q.before ?? "").split("|");
    const before = at ? closedKeyOf(at, id) : undefined;
    const ended = picked
      .map((v) => ({ key: closedKeyOf(matterEndOf(v)?.at ?? 0, v.id), v }))
      .filter((e) => !before || e.key < before)
      .toSorted((a, b) => b.key.localeCompare(a.key));
    const page = ended.slice(0, CLOSED_PAGE);
    return {
      ...base,
      nextBefore: ended.length > page.length ? page.at(-1)?.key : undefined,
      ranked: page.map((e) => e.v),
    };
  }
  const sunk = sunkOf(isParkedMatterOf(truth));
  return {
    ...base,
    nextBefore: undefined,
    ranked: rankedMattersOf(picked, people.nameOf, today, {
      ...rankContextOf(people),
      decisions,
    }).toSorted((a, b) => sunk(a) - sunk(b)),
  };
}

/**
 * The matters in a state (`rankedMatters`: running when not given), of one `person`, `project` or `area` when given: each
 * as `MatterRow`, with `agentOf`'s registered agent on it (from host: the one holding the matter). Throws when a person, project or area named goes by no name known.
 * Of one project, its page's head too (`project`): its name, status as stored and the first of his goals naming it; a
 * matter is parked by the project its row shows under (`projectOf`), not by this one.
 */
export async function openMatters(
  q: Parameters<typeof rankedMatters>[0],
  agentOf: (matter: string) => string | undefined = () => undefined
) {
  const { book, decisions, nextBefore, people, project, ranked } =
    await rankedMatters(q, async (p, t) => ({
      book: await readMatterBook(p, t),
    }));
  const { truth } = people;
  const head = truth.projects.find((x) => x.id === project);
  const picks = readIconPicks();
  const holders = readOpenMatterHolders();
  return {
    ...(head && {
      project: {
        goal: goalsOf(truth.me.goals).find((g) => g.projects.includes(head.id))
          ?.text,
        id: head.id,
        name: head.name,
        situation: readProjectSituationNow(
          head.id,
          projectStepRefsOf(truth, book, head.id)
        ),
        status: head.status,
      },
    }),
    matters: ranked.map((v) => {
      const heldSince = holders.get(v.id) ?? undefined;
      return {
        ...rowOf(v, people, decisions, picks),
        agent: agentOf(v.id),
        // Same form as `read_matter`: `control` ("life" | "owner") + `heldSince` when he holds it.
        control: heldSince ? ("owner" as const) : ("life" as const),
        ...(heldSince ? { heldSince } : {}),
      };
    }),
    ...(nextBefore && { nextBefore }),
  };
}

/**
 * Whether a matter is one of his (his word of 20 Nov 2026): it involves someone he knows (`isKnownToHim`: his directory,
 * a person or an organization, his Contacts, or one Life inferred that his word named; never an `unknown:` ref) or holds an open step he said himself. One
 * made only of an unknown sender's words, or of Life's guesses alone, waits for his own Start.
 */
export const isOneOfHis = (
  v: Pick<MatterView, "hasOwnOpenStep" | "owedTo" | "waitingOn" | "with">,
  people: Pick<People, "isKnownToHim">
) => v.hasOwnOpenStep || knownPeopleOf(v, people).length > 0;

/** A matter's people he knows (`isKnownToHim`). */
const knownPeopleOf = (
  v: Pick<MatterView, "owedTo" | "waitingOn" | "with">,
  { isKnownToHim }: Pick<People, "isKnownToHim">
) =>
  matterPeopleOf(v).filter((r) => r.startsWith("person:") && isKnownToHim(r));

/** Whether a matter is of a parked or done project: the project it shows under (`projectOf`) is not underway; one with no project in his directory, or one project underway, is not. */
export const isParkedMatterOf = (truth: Pick<People["truth"], "projects">) => {
  const of = projectOf(truth);
  return (v: Pick<MatterView, "projects">) => {
    const p = of(v);
    return p !== undefined && !isUnderway(p);
  };
};

const ids = (list: readonly { id: string }[]) => new Set(list.map((v) => v.id));

/** Why a running matter is not handed out, the first gate it fails, in this order (`handOutGateOf`). */
export type HandOutGate =
  | "not_do"
  | "project_parked"
  | "out"
  | "move_hidden"
  | "dismissed"
  | "held"
  | "owner_holds"
  | "waiting"
  | "not_his"
  | "no_agent";

/** A matter as the hand-out reads it: what the gates read, its projects and its steps (id and instant). */
export type HandOutMatter = Pick<MatterView, "id" | "nextStep" | "projects"> & {
  steps: readonly { at: string; ref: string }[];
};

/** What `handOutGateOf` reads besides the matter, all as data (by the matter's id, or `isHeld`: the hold that holds it, `isHeldOf`; `agentFor`: the agent that takes it, `agentForMatterOf`, absent for the new matter check, which waits on none). */
export interface HandOutFacts {
  agentFor?: (v: HandOutMatter) => string | undefined;
  decisions: Parameters<typeof nextStepNow>[1];
  dismissed: ReadonlySet<string>;
  isHeld: (v: HandOutMatter) => AgentHold | undefined;
  isHis: (id: string) => boolean;
  /** Whether the matter's your move card is hidden, every step he owes on it on its page only (`isMoveHiddenOf`; absent or no reading: no). */
  isMoveHidden?: (id: string) => boolean;
  /** Whether his mode on the matter is `out` (`modeOf`): Life does nothing there unasked (absent: no). */
  isOut?: (id: string) => boolean;
  /** Whether he holds the matter (`control: "owner"` / `heldSince`): Life starts nothing on it until his hand-back (absent: no). */
  isOwnerHolding?: (id: string) => boolean;
  isParked: (id: string) => boolean;
  /** Whether the matter waits on its expected fact (`Matter.wait`) until its next look, not yet due (`dueAtOf`): a match or the check makes it due (absent: no). */
  isWaiting?: (id: string) => boolean;
}

/**
 * The first gate a running matter fails for the hand-out, or null when it passes every one: its next step is not `do`
 * as it reads now (`nextStepNow`), its project is parked, his mode on it is `out` (`modeOf`), its your move card is
 * hidden (`isMoveHiddenOf`), its direction is due (news may have overtaken it), he
 * dismissed it, an agent holds it, he holds it, it waits on its expected fact until its next look, it is not one of his (`isOneOfHis`, so a stranger's matter reads "not his"), no
 * agent takes it (`agentFor`: no worker stands). The one rule of the hand-out, the new
 * matter check and the report's agent coverage. Pure.
 */
export function handOutGateOf(
  v: HandOutMatter,
  f: HandOutFacts
): HandOutGate | null {
  if (nextStepNow(v, f.decisions)?.kind !== "do") {
    return "not_do";
  }
  if (f.isParked(v.id)) {
    return "project_parked";
  }
  if (f.isOut?.(v.id)) {
    return "out";
  }
  if (f.isMoveHidden?.(v.id)) {
    return "move_hidden";
  }
  if (f.dismissed.has(v.id)) {
    return "dismissed";
  }
  if (f.isHeld(v)) {
    return "held";
  }
  if (f.isOwnerHolding?.(v.id)) {
    return "owner_holds";
  }
  if (f.isWaiting?.(v.id)) {
    return "waiting";
  }
  if (!f.isHis(v.id)) {
    return "not_his";
  }
  return !f.agentFor || f.agentFor(v) ? null : "no_agent";
}

const hasChannelOut = (live: ReturnType<typeof instructionsNow>) =>
  live.some((i) => i.effect === "out" && i.scope.startsWith("channel:"));

/**
 * Whether his mode on matter `v` is `out` among `live` (`modeOf`): Life does nothing there unasked. Its subject is its
 * matter's (in `stored`, by id) with its projects as the book reads them and the
 * book's people added, else the book's own; `chats`, the chat keys at hand (an arrival's: `matter-catch.ts` scopes a
 * chat so), added to its channels. The one reader of `out` for the hand-out and the desk's wakes. Pure.
 */
export const isOutOf =
  (
    live: ReturnType<typeof instructionsNow>,
    stored: ReadonlyMap<string, MatterNow>
  ) =>
  (
    v: Pick<MatterView, "id" | "owedTo" | "projects" | "waitingOn" | "with"> & {
      chats?: readonly string[];
    }
  ) => {
    const m = stored.get(v.id);
    // Everyone on it (`matterPeopleOf`), never `with` alone: a lone promise's person is in `owedTo`.
    const people = [...(m?.people ?? []), ...matterPeopleOf(v)];
    const own = m ? matterSubjectOf(m) : { channels: [], matter: v.id };
    const channels = [...(own.channels ?? []), ...(v.chats ?? [])];
    const subject = { ...own, channels, people, projects: v.projects };
    return modeOf(instructionsOn(live, subject)) === "out";
  };

/**
 * Whether he holds a matter now (`isOwnerHoldingOf`) and whether his `out` mode holds on an open one (`isOutOf`), from
 * one read of the matter index and of `readMergedInto` (a merged id answers for the matter it went into), never
 * the whole log twice. A closed or unknown matter is neither; with no `out` line in force, `isOut` is false at the
 * cost of reading the instruction file (as `readIsDirect`).
 */
export function readMatterHolds(file = MATTER_LOG, indexFile?: string) {
  const d = deletionsNow();
  const indexed = readOpenMattersIndexed(d, file, indexFile);
  const matterNow = readMergedInto(d, file, indexFile);
  return {
    isOut: isOutMatterOf(indexed, matterNow),
    isOwnerHolding: isOwnerHoldingOf(indexed, matterNow),
  };
}

/** Whether his `out` mode holds on an open matter of `indexed` now (`isOutOf`). */
function isOutMatterOf(
  indexed: readonly MatterNow[],
  matterNow: (id: string) => string
) {
  const all = readInstructions();
  const replaced = new Set(all.flatMap((i) => i.replaces ?? []));
  const now = clock();
  if (!all.some((i) => i.effect === "out" && isLiveOf(i, replaced, now))) {
    return () => false;
  }
  const open = new Map(indexed.filter(isOpenMatter).map((m) => [m.id, m]));
  const live = instructionsNow();
  const isOut = isOutOf(live, open);
  const chats = hasChannelOut(live)
    ? readChatsOfMatters([...open.values()])
    : new Map<string, readonly string[]>();
  return (id: string | null | undefined) => {
    const m = id ? open.get(matterNow(id)) : undefined;
    return Boolean(
      m &&
        isOut({
          chats: chats.get(m.id),
          id: m.id,
          owedTo: [],
          projects: m.projects,
          waitingOn: [],
          with: m.people,
        })
    );
  };
}

/**
 * Which worker takes matter `v`, by id, among `standing` (`selectWorkerOf`): a coding-capable one when the project it
 * shows under (`projectOf`) has a repo, since code work needs that folder and its rules; preferring `lastWorker` (when
 * given) within that pool so a matter stays with the worker that already worked on it. Pure.
 */
export const agentForMatterOf = (
  standing: readonly StandingAgent[],
  truth: Pick<People["truth"], "projects">,
  lastWorker?: (matterId: string) => string | undefined
) => {
  const select = selectWorkerOf(standing);
  const shown = projectOf(truth);
  return (v: Pick<MatterView, "projects"> & { id?: string }) =>
    select({
      lastWorker: v.id ? lastWorker?.(v.id) : undefined,
      needsCoding: Boolean(shown(v)?.repos.length),
    })?.id;
};

/**
 * The running matters in his ranking (parked ones last), with the facts `handOutGateOf` needs but the hold (the desk's):
 * what the desk may hand to an agent is the first with no gate. `read` gives the book and records, so a report that
 * read them already passes them.
 */
export async function readHandOutMatters(
  read: (
    people: People,
    today: string
  ) => Promise<{ book: MatterView[] }> = readMatterBookAndRecords,
  /** The people, when the caller read them already. */
  given?: People
) {
  const { decisions, people, ranked } = await rankedMatters({}, read, given);
  const isParked = isParkedMatterOf(people.truth);
  const his = ids(ranked.filter((v) => isOneOfHis(v, people)));
  const parked = ids(ranked.filter(isParked));
  const stored = readGateMatters(deletionsNow(), people.refOf);
  const byId = new Map(stored.map((m) => [m.id, m]));
  const live = instructionsNow();
  const isOut = isOutOf(live, byId);
  const chats = hasChannelOut(live)
    ? readChatsOfMatters(stored, people.refOf)
    : new Map<string, readonly string[]>();
  const outIds = ids(
    ranked.filter((v) => isOut({ ...v, chats: chats.get(v.id) }))
  );
  const waiting = waitingIdsOf(stored, clock());
  const owned = ownerHeldIdsOf(stored);
  const hidden = ids(
    ranked.filter(isMoveHiddenOf(moveGateNow(stored, dayNow())))
  );
  return {
    facts: {
      decisions,
      dismissed: readDismissedMatterIds(),
      isHis: (id: string) => his.has(id),
      isMoveHidden: (id: string) => hidden.has(id),
      isOut: (id: string) => outIds.has(id),
      isOwnerHolding: (id: string) => owned.has(id),
      isParked: (id: string) => parked.has(id),
      isWaiting: (id: string) => waiting.has(id),
    },
    matters: ranked,
  };
}

/** The ids of the projects of the matter `refs` find (`matterOfSteps`, `prefer` its tie-breaker; from `book` when the caller read it); none when no matter holds them. The row names them, so a reader that needs the ids (the packet) asks here. */
export const readMatterProjectIds = async (
  refs: readonly string[],
  prefer?: string,
  book?: readonly MatterView[]
) =>
  matterOfSteps(
    book ?? (await readMatterBook(await readPeople(), dayNow())),
    refs,
    prefer
  )?.projects ?? [];

/**
 * What a packet reads of the matters, from one book: the matter `refs` find (`oneMatter`, `prefer` the matter it was
 * given), the ids of its projects, and each one's situation text (`readProjectSituationsNow`), in order; and the book.
 */
export async function readPacketMatter(
  refs: readonly string[],
  truth: Pick<People["truth"], "projects">,
  prefer?: string
) {
  const book = await readMatterBook(await readPeople(), dayNow());
  const projectIds = await readMatterProjectIds(refs, prefer, book);
  return {
    book,
    ids: projectIds,
    matter: await oneMatter(refs, { book, prefer }),
    situations: readProjectSituationsNow(truth, projectIds, book),
  };
}

/**
 * One matter, found by `refs` (its id, or its steps' ids: the matter holding the most of them, `matterOfSteps`, so an
 * agent anchored on records finds its matter again after a re-group; `prefer`, the matter it was given, settles a tie): its `MatterRow`, its steps in time order (each
 * with its day, words, quote, who it was with as a party and `ending`: none while open), then `agentsOf`'s agents on it now and before (from host), then the communication styles of its people he knows (`communicationStylesOf`: a draft to them follows his).
 * Undefined when no matter holds them.
 */
export async function oneMatter<A, S = undefined>(
  refs: readonly string[],
  {
    agentsOf = () => [],
    book,
    prefer,
    spendingOf,
  }: {
    agentsOf?: (matter: string, people: People) => A[];
    /** The book when the caller read it already. */
    book?: readonly MatterView[];
    prefer?: string;
    // What the matter spent (host's desk reads; memory reads no desk).
    spendingOf?: (id: string) => S;
  } = {}
) {
  const people = await readPeople();
  const find = matterFinderOf(book ?? (await readMatterBook(people, dayNow())));
  const v = find(refs, prefer);
  if (!v) {
    return;
  }
  const row = rowOf(v, people, openAgentQuestions(), readIconPicks());
  // The next step's context (his or Life's), on one matter's read only (never in the list); none on a wait for his decision.
  const context =
    row.nextStep?.kind === "wait_decision" ? undefined : v.nextStep?.context;
  return {
    ...row,
    ...(context && row.nextStep
      ? { nextStep: { ...row.nextStep, context } }
      : {}),
    agents: agentsOf(v.id, people),
    communicationStyles: communicationStylesOf(
      knownPeopleOf(v, people),
      people.nameOf
    ),
    situation: readMatterSituationNow(v.id),
    spending: spendingOf?.(v.id),
    steps: stepsWithUndoOf(v, people),
  };
}

/** A matter's steps as one matter's read gives them: who each is with as a party, and `undo` on one his Undo may still reopen (his Mark as done or Drop on its your move card, `moveEndToUndoOf`). */
function stepsWithUndoOf(v: MatterView, people: People) {
  const corrections = readCorrections();
  const hasEnds = corrections.some(
    (c) => c.kind === "move-ended" && c.matter === v.id
  );
  return v.steps.map((s) => ({
    ...s,
    ...(s.with ? { with: people.partyOf(s.with) } : {}),
    ...(hasEnds &&
    moveEndToUndoOf(
      corrections,
      `move:${v.id}/${s.ref}`,
      isMoveEndBack,
      deletionsNow().refs
    )
      ? { undo: { line: null } }
      : {}),
  }));
}

/**
 * Each running matter he has not answered "Start an agent on this?" for, by id, with its next step and the offer's last
 * day: one that began in the last `NEW_MATTER_DAYS` (its first step's day), with an open step, not stuck, a goal and a
 * next step to hand over (the hand-out's gates, `handOutGateOf`), its your move card not hidden (`isMoveHiddenOf`), held
 * by no agent (`isHeldOf`), not dismissed, and, while the hand-out is on, not one of his own (`isOneOfHis`); none while
 * the desk is off or unreadable. Pure.
 */
/** Watches not yet due, including the existing look before his next owed step asks. */
export const waitingIdsOf = (stored: readonly GateMatter[], now: Date) =>
  new Set(
    stored.flatMap((m) => {
      const ask = askLookAtOf(
        m.steps.flatMap((s) =>
          s.due && isOwedByHim(s.kind ?? "to_do") && !s.ending ? [s.due] : []
        ),
        m.lastEventAt,
        PREFERENCE_DEFAULTS.askWithinDays,
        (when) =>
          matterGateOf(m, when, PREFERENCE_DEFAULTS.minInterruptImpact) !==
          undefined
      );
      const due = Math.min(
        Date.parse(nextLookOfMatter(m)),
        ask ?? Number.POSITIVE_INFINITY
      );
      return m.watch && due > now.getTime() ? [m.id] : [];
    })
  );

/** The ids of the matters he holds (`control === "owner"`): his "I'm handling it" or his own send, until his hand-back. */
export const ownerHeldIdsOf = (
  stored: readonly Pick<MatterNow, "id" | "control">[]
) => new Set(stored.flatMap((m) => (m.control === "owner" ? [m.id] : [])));

export function newMatterOffersOf(
  c: MoveGate & {
    decisions: HandOutFacts["decisions"];
    dismissed: ReadonlySet<string>;
    heldByAgents: readonly AgentHold[] | null;
    isForHandOut: (matter: string) => boolean;
    isOwnerHolding?: (matter: string) => boolean;
    isParked: (matter: string) => boolean;
    isWaiting?: (matter: string) => boolean;
    matters: readonly (HandOutMatter &
      Pick<MatterView, "goal" | "lifecycle" | "newestOpenStep" | "status"> & {
        important?: boolean;
        openSteps?: Parameters<
          ReturnType<typeof isMoveHiddenOf>
        >[0]["openSteps"];
        steps: readonly { at: string; day: string; ref: string }[];
      })[];
  }
) {
  const hidden = ids(c.matters.filter(isMoveHiddenOf(c)));
  const facts = {
    decisions: c.decisions,
    dismissed: c.dismissed,
    isHeld: isHeldOf(c.heldByAgents ?? []),
    isHis: () => true,
    isMoveHidden: (id: string) => hidden.has(id),
    isOwnerHolding: c.isOwnerHolding,
    isParked: c.isParked,
    isWaiting: c.isWaiting,
  };
  return new Map(
    c.matters.flatMap((v) => {
      const next = nextStepNow(v, c.decisions);
      const lastDay = offerEndOf(v);
      return c.heldByAgents &&
        lastDay &&
        c.today <= lastDay &&
        v.newestOpenStep &&
        v.status !== "stuck" &&
        v.goal &&
        next &&
        isRunning(v) &&
        handOutGateOf(v, facts) === null &&
        !c.isForHandOut(v.id)
        ? [[v.id, { lastDay, next }] as const]
        : [];
    })
  );
}
