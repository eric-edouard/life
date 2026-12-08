import {
  type AssignmentRow,
  anchorsOf,
  assignmentOf,
  openAssignments,
  standingAgents,
} from "../../desk-store/desk-read";
import { pinnedAssignmentsOf } from "../../desk-store/move-read";
import { agentForMatterOf } from "../../memory/matters/matter-list";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/who";
import { dayNow } from "../../memory/zones";
import type { Desk } from "../store/desk-writes";

/** Whether a matter (`isOnMatter`) was moved by him from `agent` to another agent (decision 78): that agent's alone, whoever's project it is, its holder stopped too. */
function isMovedAwayOf(
  db: Desk["db"],
  agent: string,
  isOnMatter: (a: AssignmentRow) => boolean
) {
  return [...pinnedAssignmentsOf(db)].some((id) => {
    const a = assignmentOf(db, id);
    return a?.closed_at === null && a.agent_id !== agent && isOnMatter(a);
  });
}

/** Resolves an open assignment's matter from `byId` (direct `matter_id`) first, else legacy anchors. */
const assignmentMatterOf = (
  db: Desk["db"],
  a: AssignmentRow,
  byId: ReadonlyMap<string, MatterView>,
  find: (steps: readonly string[], prefer?: string) => MatterView | undefined
) =>
  (a.matter_id ? byId.get(a.matter_id) : undefined) ??
  find(anchorsOf(db, a.id), a.matter_id ?? undefined);

/** Resolves the assignment and matter when `given` is explicitly provided (`decisionHomeOf`). */
function resolveGivenHome(
  db: Desk["db"],
  s: AssignmentRow,
  given: string,
  openBook: readonly MatterView[],
  truth: Awaited<ReturnType<typeof readPeople>>["truth"]
) {
  const byId = new Map(openBook.map((w) => [w.id, w]));
  const find = matterFinderOf(openBook);
  const ofAssignment = (a: AssignmentRow) =>
    assignmentMatterOf(db, a, byId, find);
  const mine = [s, ...openAssignments(db).filter((a) => a.id !== s.id)]
    .filter((a) => a.agent_id === s.agent_id)
    .map((a) => ({ a, w: ofAssignment(a) }));
  const held = mine.find(
    ({ a, w }) =>
      a.matter_id === given ||
      w?.id === given ||
      w?.steps.some((x) => x.ref === given)
  );
  const v = held?.w ?? byId.get(given) ?? find([given]);
  const own = mine.find(
    (m) => !m.a.matter_id && anchorsOf(db, m.a.id).length === 0
  )?.a;
  const isTakenBy = (w: MatterView) =>
    !isMovedAwayOf(db, s.agent_id, (a) => ofAssignment(a)?.id === w.id) &&
    agentForMatterOf(standingAgents(db), truth)(w) === s.agent_id;
  const home =
    held?.a ??
    (v && s === own && isTakenBy(v) ? own : undefined) ??
    (!v && own === s ? s : undefined);
  if (!home) {
    throw new Error(
      `Not done: ${given} is not on a matter you hold: a card's subject is a matter of one of your assignments, or one your agent takes.`
    );
  }
  return { home, matter: v?.id, subject: given };
}

/**
 * Where agent `s.agent_id`'s card on `given` goes (his rule of 21 Nov 2026: on any matter it holds): its open assignment
 * on the subject's matter (direct `matter_id`, else legacy anchors), else, on one it takes (`agentForMatterOf`), its
 * own; none given, `s`, on its matter's id.
 */
export async function decisionHomeOf(
  db: Desk["db"],
  s: AssignmentRow,
  given?: string
) {
  const anchors = anchorsOf(db, s.id);
  if (given === undefined && !s.matter_id && anchors.length === 0) {
    return { home: s };
  }
  const people = await readPeople();
  const openBook = (await readMatterBook(people, dayNow())).filter(
    isAwaitingHisWord
  );
  if (given !== undefined) {
    return resolveGivenHome(db, s, given, openBook, people.truth);
  }
  const byId = new Map(openBook.map((w) => [w.id, w]));
  const m = assignmentMatterOf(db, s, byId, matterFinderOf(openBook));
  const id = m?.id ?? s.matter_id ?? undefined;
  return { home: s, matter: id, subject: id ?? anchors[0] };
}
