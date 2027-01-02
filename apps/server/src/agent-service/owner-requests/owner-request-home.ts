import { lastActiveWorkerOnMatter } from "../../agent-service-reads/agent-reads";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openAssignments,
} from "../../agent-service-reads/agent-service-read";
import {
  intentionOf,
  isOwnAssignmentOf,
} from "../../agent-service-reads/assignment-reads";
import { stoppedCarrierOf } from "../../agent-service-reads/matter-wake-reads";
import { pinnedAssignmentsOf } from "../../agent-service-reads/move-read";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import type { AgentService } from "../store/agent-service-writes";

/** Whether a matter (`isOnMatter`) was moved by him from `agent` to another agent (decision 78): that agent's alone, whoever's project it is, its holder stopped too. */
function isMovedAwayOf(
  db: AgentService["db"],
  agent: string,
  isOnMatter: (a: AssignmentRow) => boolean
) {
  return [...pinnedAssignmentsOf(db)].some((id) => {
    const a = assignmentOf(db, id);
    return a?.closed_at === null && a.agent_id !== agent && isOnMatter(a);
  });
}

/** An assignment's matter in the book: its `matter_id`, found by id or, a lone step's `obs_…`, by its step. */
const assignmentMatterOf = (
  a: AssignmentRow,
  find: (steps: readonly string[], prefer?: string) => MatterView | undefined
) =>
  a.matter_id !== null && a.matter_id !== ""
    ? find([a.matter_id], a.matter_id)
    : undefined;

/** Resolves the assignment and matter when `given` is explicitly provided (`readOwnerRequestHome`). */
function resolveGivenHome(
  db: AgentService["db"],
  s: AssignmentRow,
  given: string,
  openBook: readonly MatterView[]
) {
  const byId = new Map(openBook.map((w) => [w.id, w]));
  const find = matterFinderOf(openBook);
  const ofAssignment = (a: AssignmentRow) => assignmentMatterOf(a, find);
  const allOpen = [s, ...openAssignments(db).filter((a) => a.id !== s.id)];
  const mine = allOpen
    .filter((a) => a.agent_id === s.agent_id)
    .map((a) => ({ a, w: ofAssignment(a) }));
  const held = mine.find(
    ({ a, w }) =>
      a.matter_id === given ||
      w?.id === given ||
      w?.steps.some((x) => x.ref === given) === true
  );
  const v = held?.w ?? byId.get(given) ?? find([given]);
  const own = mine.find((m) => isOwnAssignmentOf(db, m.a))?.a;
  const isHeldByOther = (w: MatterView) => {
    const stopped = stoppedCarrierOf(db, w.id, (id) => id);
    return (
      (stopped !== undefined && stopped !== s.agent_id) ||
      isMovedAwayOf(
        db,
        s.agent_id,
        (a) => a.matter_id === w.id || ofAssignment(a)?.id === w.id
      ) ||
      allOpen.some(
        (a) =>
          a.agent_id !== s.agent_id &&
          (a.matter_id === w.id || ofAssignment(a)?.id === w.id)
      )
    );
  };
  const agentProject = agentOf(db, s.agent_id)?.project ?? null;
  const canTakeUnheld = (w: MatterView) =>
    !isHeldByOther(w) &&
    (s === own ||
      lastActiveWorkerOnMatter(db, w.id) === s.agent_id ||
      (agentProject !== null && w.projects.includes(agentProject)));
  const home =
    held?.a ??
    (v && canTakeUnheld(v) ? (own ?? s) : undefined) ??
    (!v && own === s ? s : undefined);
  if (!home) {
    throw new Error(
      `Not done: ${given} is not on a matter you hold: a card's subject is a matter you hold, last worked on, or own through your project (from your own assignment, also one nobody holds).`
    );
  }
  return { home, matter: v?.id, subject: given };
}

/**
 * Where agent `s.agent_id`'s card on `given` goes (his rule of 21 Nov 2026): its open assignment on the subject's
 * matter, else a matter it last worked on, or owns through its project (from its own assignment, also one nobody holds),
 * never one another agent holds; none given, `s`, on its matter's id.
 */
export async function readOwnerRequestHome(
  db: AgentService["db"],
  s: AssignmentRow,
  given?: string
) {
  const intention = intentionOf(db, s.id);
  if (
    given === undefined &&
    (s.matter_id ?? "") === "" &&
    intention === undefined
  ) {
    return { home: s };
  }
  const people = await readPeople();
  const openBook = (await readMatterBook(people, dayNow())).filter(
    isAwaitingHisWord
  );
  if (given !== undefined) {
    return resolveGivenHome(db, s, given, openBook);
  }
  // Its matter, or the matter holding its intention as a step.
  const ref = s.matter_id ?? intention;
  const found =
    typeof ref === "string" && ref !== ""
      ? matterFinderOf(openBook)([ref], s.matter_id ?? undefined)
      : undefined;
  const id = found?.id ?? s.matter_id ?? undefined;
  return { home: s, matter: id, subject: id ?? intention };
}
