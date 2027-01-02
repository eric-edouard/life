import { z } from "zod";

import { clock } from "../../core/clock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { goalsOf } from "../../records/owner-text";
import type { Project } from "../../records/project";
import { isUnderway } from "../../records/project";
import type { LifeIconKey } from "../../wire/life-icons";
import { communicationStylesOf } from "../communication-styles/communication-style-read";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import type { Party } from "../identity/party";
import { OWNER } from "../identity/read-truth";
import { nameKey } from "../identity/unit-names";
import { iconNow, readIconPicks } from "../ledger/icon-picks";
import { readDraftShown } from "../lookups/draft-shown";
import { rankContextOf, rankedMattersOf } from "../lookups/read-open-items";
import type { AgentHold } from "../matters/held-matters";
import { matterOverridesNow } from "../matters/instructions";
import { isAsleepUntil } from "../matters/matter-asleep";
import { nextLookOfMatter, workLevelOf } from "../matters/matter-attention";
import { matterRefFilterOf } from "../matters/matter-briefing-input";
import type { GateMatter } from "../matters/matter-delivery";
import { askLookOf, readGateMatters } from "../matters/matter-delivery";
import { isOpenMatter } from "../matters/matter-events";
import { readOpenMatterHolders } from "../matters/matter-folds";
import { visibleMatterBookOf } from "../matters/matter-hidden-sources";
import {
  readAutomaticAssignmentCandidates,
  readMatterById,
  resolveMatterPeople,
} from "../matters/matter-index-reads";
import type { MatterStepNow } from "../matters/matter-steps";
import {
  isOpenAndNotDormant,
  isOpenStep,
  matterEndOf,
  matterFinderOf,
  matterOfSteps,
  matterPeopleOf,
} from "../matters/matter-steps";
import type { MatterView } from "../matters/matters";
import {
  matterBookOf,
  nextStepNow,
  readMatterBook,
  readMatterRecords,
} from "../matters/matters";
import { isMoveEndBack, moveEndToUndoOf } from "../matters/move-ended";
import { readOpenSubmittedRequests } from "../owner-requests/submitted-requests";
import {
  projectOf,
  projectStepRefsOf,
  readProjectSituationNow,
  readProjectSituationsNow,
} from "../pages/situation-parts";
import type { People } from "../people/read-people";
import { meant, readPeople } from "../people/read-people";
import { MATTER_LOG } from "../store/memory-paths";
import { dayNow, localDate } from "../time/zone-store";
import { isMoveHiddenOf, moveGateNow } from "./your-move";

// Shared matter reads for the app and connector.

/** The id of the project or area `query` is, by id (any case) or name; undefined when it is neither. */
export const namedIdOf = (
  list: { id: string; name: string }[],
  query: string
) => {
  const lowered = query.trim().toLowerCase();
  return (
    list.find((x) => x.id === query) ??
    list.find((x) => x.id.toLowerCase() === lowered) ??
    list.find((x) => nameKey(x.name) === nameKey(query))
  )?.id;
};

type Role = "owedTo" | "waitingOn" | "with";
const ROLES: readonly Role[] = ["owedTo", "waitingOn", "with"];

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
  /** The last thing that happened: its newest step that may be shown (`matterRefFilterOf`: never one cut, deleted or hidden) and is not open, whose words say what is still to come true. */
  lastStep?: { day: string; text: string };
  lastStepAt?: string;
  /** The newest words its latest reading rests on, as they were said or written and by whom (left out when not known), when they may be shown: what last happened on it, where an open step only says what is still to come. Never an observation's, which a correction may have replaced. */
  lastWords?: { by?: string; day: string; text: string };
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

/** What the main session is told of a running matter: fields of the gateway's row, so one renamed there fails the compile. */
export const RunningMatter = z.object({
  agent: z.string().optional(),
  goal: z.object({ text: z.string() }).optional(),
  id: z.string(),
  lastStep: z.object({ day: z.string(), text: z.string() }).optional(),
  lastStepAt: z.string().optional(),
  lastWords: z
    .object({
      by: z.string().optional(),
      day: z.string(),
      text: z.string(),
    })
    .optional(),
  name: z.string(),
  needsYou: z.boolean(),
  nextStep: z.object({ text: z.string().optional() }).optional(),
  status: z.string(),
} satisfies Partial<Record<keyof MatterRow | "needsYou" | "agent", z.ZodType>>);
export type RunningMatter = z.infer<typeof RunningMatter>;

/** A matter's project as the readers give it: its id, name and status as stored in his directory. */
type MatterProject = Pick<Project, "id" | "name" | "status">;

/** The requests he has not answered yet that its page shows (`DRAFT_READERS.matterRow`), for `nextStepNow`: a row never waits on his answer to a card he deleted or one withheld as unsafe. */
export const openAgentQuestions = (now = clock()) => {
  const isShown = readDraftShown("matterRow", now);
  return readOpenSubmittedRequests(now).filter(isShown);
};

/** `list`, or nothing when it is empty. */
const some = <T>(list: T[]) => (list.length > 0 ? list : undefined);

/** An area's or a project's name by its id, from his directory (the id when it names none). */
const nameIn = (list: { id: string; name: string }[], id: string) =>
  list.find((x) => x.id === id)?.name ?? id;

/** Whether a step tells something that happened: not one still open, dropped, or replaced by newer words (an old plan, wherever the newer one stands). */
const hasHappened = (s: MatterStepNow) =>
  !isOpenStep(s) &&
  !(s.ending && "dropped" in s.ending && s.ending.dropped) &&
  !(s.ending && "replacedBy" in s.ending && s.ending.replacedBy !== undefined);

function rowOf(
  v: MatterView,
  { nameOf, partyOf, truth }: Pick<People, "nameOf" | "partyOf" | "truth">,
  requestsForOwner: ReturnType<typeof openAgentQuestions>,
  picks: ReturnType<typeof readIconPicks>,
  isVisible: ReturnType<typeof matterRefFilterOf>
): MatterRow {
  const project = projectOf(truth)(v);
  const next = nextStepNow(v, requestsForOwner);
  const people = Object.fromEntries(
    ROLES.flatMap((role) =>
      v[role].length > 0 ? [[role, v[role].map(partyOf)]] : []
    )
  );
  const end = matterEndOf(v);
  const last = v.steps.findLast((s) => hasHappened(s) && isVisible(s));
  const said = (v.sources ?? [])
    .filter(
      (s) => (s.quote ?? "") !== "" && !s.ref.startsWith("obs_") && isVisible(s)
    )
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .at(-1);
  // His ask of Life (`entry_…`) stores no sender: its words are his.
  const speaker =
    said?.by ?? (said?.ref.startsWith("entry_") === true ? OWNER : undefined);
  return {
    areas: some(v.areas.map((id) => nameIn(truth.areas, id))),
    dueOn: v.openSteps
      .flatMap((s) =>
        typeof s.when === "string" && s.when !== "" ? [s.when] : []
      )
      .toSorted()
      .at(0),
    endedAt: end?.at,
    goal: v.goal && { by: v.goal.by, text: v.goal.text },
    icon: iconNow(v, picks),
    id: v.id,
    important: v.important || undefined,
    lastStep: last && { day: last.day, text: last.text },
    lastStepAt: v.steps.at(-1)?.at,
    lastWords:
      said?.quote !== undefined
        ? {
            by: speaker === undefined ? undefined : nameOf(speaker),
            day: localDate(said.at),
            text: said.quote,
          }
        : undefined,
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

/** A current request or an open your-move card needs him. A step waiting for him counts only when the matter is not stuck. */
export const needsYouOf = (
  m: { nextStep?: { kind: string }; status: string },
  pendingOwnerRequestCount: number,
  isYourMove = false
) =>
  (m.status !== "stuck" &&
    (m.nextStep?.kind === "wait_owner_request" ||
      m.nextStep?.kind === "wait_owner")) ||
  pendingOwnerRequestCount > 0 ||
  isYourMove;

/** A matter's steps' ids: what an agent working on it is anchored on. */
/** The list scope: area, project, or no displayed project (`projectOf`). */
export const isInScope = (
  truth: Pick<People["truth"], "projects">,
  s: { area?: string; noProject?: boolean; project?: string }
) => {
  const of = projectOf(truth);
  return (v: Pick<MatterView, "areas" | "projects">) =>
    (typeof s.area !== "string" || s.area === "" || v.areas.includes(s.area)) &&
    (typeof s.project !== "string" ||
      s.project === "" ||
      v.projects.includes(s.project)) &&
    (s.noProject !== true || of(v) === undefined);
};

/** Running: open, neither dormant (`isOpenAndNotDormant`) nor asleep (`isAsleepUntil`). */
const isRunning = (v: MatterView) =>
  isOpenAndNotDormant(v) && !isAsleepUntil(v.asleepUntil, clock());

/** Which matters a read lists: running (`isRunning`), open (the quiet and asleep ones too), or closed. */
export const MATTER_STATES = ["running", "open", "closed"] as const;
type MatterState = (typeof MATTER_STATES)[number];
const IS_IN_STATE: Record<MatterState, (v: MatterView) => boolean> = {
  closed: (v) => !isOpenMatter(v),
  open: (v) => isOpenMatter(v),
  running: isRunning,
};
export const CLOSED_PAGE = 50;

/** A closed matter's place in the pages: its end's instant, then its id (ties keep their order across a page's edge). */
const closedKeyOf = (at: string | number, id = "") =>
  `${new Date(at).toISOString()}|${id}`;

/** A matter of a parked or done project, or a quiet or asleep one, ranks after every other: a stable partition, quiet before parked. */
const sunkOf = (isParked: (v: MatterView) => boolean) => (v: MatterView) =>
  (isParked(v) ? 2 : 0) + (isRunning(v) ? 0 : 1);

/** Filter the supplied book by state and scope, then rank open matters or page closed matters newest first. Unknown names throw; `nextBefore` continues a closed page. */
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
  const known =
    typeof q.person === "string" && q.person !== ""
      ? meant(q.person, people).known
      : undefined;
  const area =
    typeof q.area === "string" && q.area !== ""
      ? namedIdOf(truth.areas, q.area)
      : undefined;
  const project =
    typeof q.project === "string" && q.project !== ""
      ? namedIdOf(truth.projects, q.project)
      : undefined;
  const missing = [
    typeof q.person === "string" &&
    q.person !== "" &&
    (typeof known !== "string" || known === "")
      ? "person"
      : "",
    typeof q.area === "string" &&
    q.area !== "" &&
    (typeof area !== "string" || area === "")
      ? "area"
      : "",
    typeof q.project === "string" &&
    q.project !== "" &&
    (typeof project !== "string" || project === "")
      ? "project"
      : "",
  ].find(Boolean);
  if (typeof missing === "string" && missing !== "") {
    throw new Error(`No ${missing} goes by that name.`);
  }
  const ref =
    typeof known === "string" && known !== "" ? `person:${known}` : undefined;
  const today = dayNow();
  const read0 = await read(people, today);
  const r = { ...read0, book: visibleMatterBookOf(read0.book) };
  const isIn = isInScope(truth, { area, noProject: q.noProject, project });
  const isInState = IS_IN_STATE[q.state ?? "running"];
  const picked = r.book.filter(
    (v) =>
      isInState(v) &&
      (typeof ref !== "string" ||
        ref === "" ||
        ROLES.some((role) => v[role].includes(ref))) &&
      isIn(v)
  );
  const requestsForOwner = openAgentQuestions();
  const base = { ...r, requestsForOwner, people, project };
  if (q.state === "closed") {
    const [at, id] = (q.before ?? "").split("|");
    const before =
      typeof at === "string" && at !== "" ? closedKeyOf(at, id) : undefined;
    const ended = picked
      .map((v) => ({ key: closedKeyOf(matterEndOf(v)?.at ?? 0, v.id), v }))
      .filter(
        (e) => typeof before !== "string" || before === "" || e.key < before
      )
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
      requestsForOwner,
    }).toSorted((a, b) => sunk(a) - sunk(b)),
  };
}

/** Matter rows with their holding agents and optional project header. Project parking follows `projectOf`; unknown scope names throw. */
export async function openMatters(
  q: Parameters<typeof rankedMatters>[0],
  agentOf: (matter: string) => string | undefined = () => undefined
) {
  const { book, requestsForOwner, nextBefore, people, project, ranked } =
    await rankedMatters(q, async (p, t) => ({
      book: await readMatterBook(p, t),
    }));
  const { truth } = people;
  const head = truth.projects.find((x) => x.id === project);
  const picks = readIconPicks();
  const holders = readOpenMatterHolders();
  const isVisible = matterRefFilterOf();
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
        ...rowOf(v, people, requestsForOwner, picks, isVisible),
        agent: agentOf(v.id),
        // Same form as `read_matter`: `control` ("life" | "owner") + `heldSince` when he holds it.
        control:
          typeof heldSince === "string" && heldSince !== ""
            ? ("owner" as const)
            : ("life" as const),
        ...(typeof heldSince === "string" && heldSince !== ""
          ? { heldSince }
          : {}),
      };
    }),
    ...(typeof nextBefore === "string" && nextBefore !== "" && { nextBefore }),
  };
}

/** By his word of 20 Nov 2026, his matter involves someone `isKnownToHim` knows or an open step he said himself. Unknown senders and inferred-only matters need his Start. */
export const isOneOfHis = (
  v: Pick<MatterView, "hasOwnOpenStep" | "owedTo" | "waitingOn" | "with">,
  people: Pick<People, "isKnownToHim">
) => v.hasOwnOpenStep || knownPeopleOf(v, people).length > 0;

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

export type AutomaticAssignmentBlock =
  | "not_do"
  | "project_parked"
  | "move_hidden"
  | "dismissed"
  | "held"
  | "owner_holds"
  | "waiting"
  | "not_his"
  | "no_agent";

export type AutomaticAssignmentCandidate = Pick<
  MatterView,
  "id" | "nextStep" | "projects"
> & {
  steps: readonly { at: string; ref: string }[];
};

/** What `automaticAssignmentBlockOf` reads besides the matter, all as data (by the matter's id, or `isHeld`: the hold that holds it, `isHeldOf`; `agentFor`: the agent that takes it). */
export interface AutomaticAssignmentFacts {
  agentFor?: (v: AutomaticAssignmentCandidate) => string | undefined;
  dismissed: ReadonlySet<string>;
  isHeld: (v: AutomaticAssignmentCandidate) => AgentHold | undefined;
  isHis: (id: string) => boolean;
  /** Whether the matter's your move card is hidden, every step he owes on it on its page only (`isMoveHiddenOf`; absent or no reading: no). */
  isMoveHidden?: (id: string) => boolean;
  /** Whether he holds the matter (`control: "owner"` / `heldSince`): Life starts nothing on it until his hand-back (absent: no). */
  isOwnerHolding?: (id: string) => boolean;
  isParked: (id: string) => boolean;
  /** Whether the matter waits on its expected fact (`Matter.wait`) until its next look, not yet due (`dueAtOf`): a match or the check makes it due (absent: no). */
  isWaiting?: (id: string) => boolean;
  requestsForOwner: Parameters<typeof nextStepNow>[1];
}

/** The first failing automatic assignment gate, shared with Start and coverage. The ordered checks below are authoritative; null means every gate passed. */
export function automaticAssignmentBlockOf(
  v: AutomaticAssignmentCandidate,
  f: AutomaticAssignmentFacts
): AutomaticAssignmentBlock | null {
  if (nextStepNow(v, f.requestsForOwner)?.kind !== "do") {
    return "not_do";
  }
  if (f.isParked(v.id)) {
    return "project_parked";
  }
  if (f.isMoveHidden?.(v.id) === true) {
    return "move_hidden";
  }
  if (f.dismissed.has(v.id)) {
    return "dismissed";
  }
  if (f.isHeld(v)) {
    return "held";
  }
  if (f.isOwnerHolding?.(v.id) === true) {
    return "owner_holds";
  }
  if (f.isWaiting?.(v.id) === true) {
    return "waiting";
  }
  if (!f.isHis(v.id)) {
    return "not_his";
  }
  return !f.agentFor || (f.agentFor(v) ?? "") !== "" ? null : "no_agent";
}

/** Rank indexed automatic assignment candidates and compute the shared gates; assignment holds remain the agent service's. A caller may supply an already-read book. */
export async function readMattersForAutomaticAssignment(
  read: (
    people: People,
    today: string
  ) => Promise<{ book: MatterView[] }> = async (people, today) => ({
    book: matterBookOf(
      readAutomaticAssignmentCandidates().map((m) =>
        resolveMatterPeople(m, people.refOf)
      ),
      await readMatterRecords(people),
      today,
      matterOverridesNow(clock())
    ),
  }),
  /** The people, when the caller read them already. */
  given?: People
) {
  const result = await rankedMatters({}, read, given);
  const { people, ranked } = result;
  const his = ids(ranked.filter((v) => isOneOfHis(v, people)));
  const parked = ids(ranked.filter(isParkedMatterOf(people.truth)));
  const stored = readGateMatters(deletionsNow(), people.refOf, MATTER_LOG, {
    storedMatters: readAutomaticAssignmentCandidates(),
  });
  const waiting = waitingIdsOf(stored, clock());
  const owned = ownerHeldIdsOf(stored);
  const hidden = ids(
    ranked.filter(
      isMoveHiddenOf(
        moveGateNow(stored, workLevelOf(readPreferences().minInterruptImpact))
      )
    )
  );
  return {
    facts: {
      requestsForOwner: result.requestsForOwner,
      dismissed: new Set(
        stored
          .filter(
            (m) => typeof m.dismissedAt === "string" && m.dismissedAt !== ""
          )
          .map((m) => m.id)
      ),
      isHis: (id: string) => his.has(id),
      isMoveHidden: (id: string) => hidden.has(id),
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

/** The packet's matched matter, project IDs and situations from one book; `prefer` resolves a tie. */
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

/** Find a matter by ID or held step refs, preferring the most matches then `prefer`. Return its row, chronological steps, agents and known people's styles; undefined if absent. */
export async function oneMatter<A, S = undefined>(
  refs: readonly string[],
  {
    agentsOf = () => [],
    book,
    people: given,
    prefer,
    spendingOf,
  }: {
    agentsOf?: (matter: string, people: People) => A[];
    /** The book when the caller read it already. */
    book?: readonly MatterView[];
    /** The people when the caller read them already. */
    people?: People;
    prefer?: string;
    // What the matter spent (host's agent service reads; memory reads no agent service).
    spendingOf?: (id: string) => S;
  } = {}
) {
  const people = given ?? (await readPeople());
  const find = matterFinderOf(
    visibleMatterBookOf(book ?? (await readMatterBook(people, dayNow())))
  );
  const v = find(refs, prefer);
  if (!v) {
    return undefined;
  }
  const row = rowOf(
    v,
    people,
    openAgentQuestions(),
    readIconPicks(),
    matterRefFilterOf()
  );
  const isWaiting = row.nextStep?.kind === "wait_owner_request";
  const context = isWaiting ? undefined : v.nextStep?.context;
  const stored = readMatterById(v.id);
  return {
    ...row,
    ...(typeof context === "string" && context !== "" && row.nextStep
      ? { nextStep: { ...row.nextStep, context } }
      : {}),
    agents: agentsOf(v.id, people),
    communicationStyles: communicationStylesOf(
      knownPeopleOf(v, people),
      people.nameOf
    ),
    situation:
      stored !== null &&
      stored !== undefined &&
      stored.body !== "" &&
      !stored.bodySuppressed
        ? [
            {
              cites: sourcesOfMatter(stored).map((s) => s.ref),
              markdown: stored.body,
            },
          ]
        : [],
    spending: spendingOf?.(v.id),
    steps: stepsWithUndoOf(v, people),
  };
}

/** A matter's steps as one matter's read gives them: who each is with as a party, and `undo` on one his Undo may still reopen (his Mark step done or Drop on its your move card, `moveEndToUndoOf`). */
function stepsWithUndoOf(v: MatterView, people: People) {
  const corrections = readCorrections();
  const d = deletionsNow();
  const hasEnds = corrections.some(
    (c) => c.kind === "move-ended" && c.matter === v.id
  );
  return v.steps.filter(matterRefFilterOf(d)).map((s) => ({
    ...s,
    ...(typeof s.with === "string" && s.with !== ""
      ? { with: people.partyOf(s.with) }
      : {}),
    ...(hasEnds &&
    moveEndToUndoOf(corrections, `move:${v.id}/${s.ref}`, isMoveEndBack, d.refs)
      ? { undo: { line: null } }
      : {}),
  }));
}

/** Watches not yet due (excluding actionable `nextStep.kind === "do"` matters), including the look before his next owed step asks. */
export const waitingIdsOf = (stored: readonly GateMatter[], now: Date) =>
  new Set(
    stored.flatMap((m) => {
      const watch = m.nextStep?.kind !== "do" ? m.watch : undefined;
      const look = nextLookOfMatter(m);
      const due = Math.min(
        typeof look === "string" && look !== ""
          ? Date.parse(look)
          : Number.POSITIVE_INFINITY,
        askLookOf(m, PREFERENCE_DEFAULTS) ?? Number.POSITIVE_INFINITY
      );
      return watch !== undefined && due > now.getTime() ? [m.id] : [];
    })
  );

/** The ids of the matters he holds (`control === "owner"`): his "I'm handling it" or his own send, until his hand-back. */
const ownerHeldIdsOf = (stored: readonly Pick<MatterNow, "id" | "control">[]) =>
  new Set(stored.flatMap((m) => (m.control === "owner" ? [m.id] : [])));

export { withPayeeAccountsOf } from "./your-move";

export { shownClipsForQueueOf, shownClipsOf } from "./voice-owner-requests";
