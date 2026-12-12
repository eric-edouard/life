import { lastActiveWorkerOnMatter } from "../../agent-service-reads/agent-reads";
import {
  heldByAgents,
  readCursor,
  readOpenAutomaticAssignmentsForActiveAgents,
  standingAgents,
} from "../../agent-service-reads/agent-service-read";
import { leasedAssignmentOf } from "../../agent-service-reads/matter-wake-reads";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { monthBudgetOf } from "../../host/outputs/spending";
import { loadTruth } from "../../memory/identity/read-truth";
import { intentionsNow } from "../../memory/ledger/instructions";
import { isHeldOf } from "../../memory/matters/held-matters";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import type {
  AutomaticAssignmentCandidate,
  AutomaticAssignmentFacts,
} from "../../memory/matters/matter-list";
import {
  agentForMatterOf,
  readMattersForAutomaticAssignment,
} from "../../memory/matters/matter-list";
import { closeAssignment } from "../agent-turns/recover-agent-turns";
import { openAssignment } from "../assignments/assignment-writes";
import { askedAssignmentsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor } from "../store/agent-service-writes";
import {
  isAutomaticAssignmentWorking,
  isFirstRequestOrWaitOverdue,
  MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS,
  NO_REQUEST_OR_WAIT_OUTCOME,
  nextMatterAssignmentsOf,
} from "./automatic-matter-assignment";

// The hand-out's step of the agent service's tick (`automatic-matter-assignment.ts` decides): a look at most every `LOOK_EVERY`, opening as many
// assignments as `MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS` leaves room for, each gate cheaper than the next, so a look with no room reads no
// matter book. It starts no agent: it gives each matter to the worker that takes it (`agentForMatterOf`).

const CURSOR = "hand_out";
const LOOK_EVERY = 10 * MIN;

/** What the pick reads: his ranking of running matters and the facts of the gates (`automaticAssignmentBlockOf`) but the hold and the agent that takes it, which are the agent service's. */
interface HandOutBook {
  facts: Omit<AutomaticAssignmentFacts, "agentFor" | "isHeld">;
  matters: readonly AutomaticAssignmentCandidate[];
}

/** Each assignment ever anchored on a standing intention (an instruction's id), and whether it is open. */
const intentionAssignmentsOf = (db: AgentService["db"]) =>
  db
    .query<{ closed_at: string | null; id: string; step: string }, []>(
      "select s.id, s.closed_at, n.step from anchor n join assignment s on s.id = n.assignment_id where n.step like 'ins\\_%' escape '\\'"
    )
    .all();

/**
 * His standing intentions (`intention` instructions in force): each opens one assignment, once, anchored on it, on the
 * worker `agentForMatterOf` names (a coding-capable one for a project's scope with a repo, else the default), his words its
 * own; one whose intention ended (replaced, past `until`) is closed. Not paced: they are his words, not Life's pick.
 * Never opened again once closed: an assignment is never retried.
 */
export async function openIntentions(agentService: AgentService) {
  const { db } = agentService;
  const live = intentionsNow();
  const held = intentionAssignmentsOf(db);
  const liveIds = new Set(live.map((i) => i.id));
  for (const s of held) {
    if (s.closed_at === null && !liveIds.has(s.step)) {
      // biome-ignore lint/performance/noAwaitInLoops: one close at a time
      await closeAssignment(agentService, s.id, "its intention ended");
    }
  }
  const asked = new Set(held.map((s) => s.step));
  const due = live.filter((i) => !asked.has(i.id));
  const standing = due.length > 0 ? standingAgents(db) : [];
  if (standing.length === 0) {
    return;
  }
  const agentFor = agentForMatterOf(standing, await loadTruth());
  for (const i of due) {
    const project = i.scope.startsWith("project:") ? i.scope.slice(8) : null;
    const agent = agentFor({ projects: project ? [project] : [] });
    if (agent) {
      const assignment = openAssignment(agentService, agent, {
        intention: i.id,
        openedBy: "owner",
        said: i.said,
      });
      log("desk.intention", { agent, assignment, intention: i.id });
    }
  }
}

/** Gives the top matters that qualify to the agents that take them, while fewer than `MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS` of its own are at work (`isAutomaticAssignmentWorking`) and the month's amount is not passed: assignments the agent service opened. Returns their ids. */
export async function assignNextMatters(
  agentService: AgentService,
  read: () => Promise<HandOutBook> = readMattersForAutomaticAssignment
) {
  const { db } = agentService;
  // Past the month's amount, Life starts no new work by itself (`monthBudgetOf`).
  if (monthBudgetOf()?.isPassed) {
    return [];
  }
  const last = readCursor(db, CURSOR);
  if (last && clock().getTime() - Date.parse(last) < LOOK_EVERY) {
    return [];
  }
  saveCursor(db, CURSOR, clock().toISOString());
  const handed = readOpenAutomaticAssignmentsForActiveAgents(db);
  const asked = askedAssignmentsOf(db, handed);
  const working = handed.filter((s) =>
    isAutomaticAssignmentWorking(s, asked.has(s.id))
  ).length;
  const standing =
    MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS > working ? standingAgents(db) : [];
  if (standing.length === 0) {
    return [];
  }
  const { facts, matters } = await read();
  const agentFor = agentForMatterOf(standing, await loadTruth(), (id) =>
    lastActiveWorkerOnMatter(db, id)
  );
  const isHeld = isHeldOf(heldByAgents(db));
  const matterNow = readMergedInto();
  return nextMatterAssignmentsOf({
    facts: { ...facts, agentFor, isHeld },
    matters,
    room: MAX_CONCURRENT_AUTOMATIC_ASSIGNMENTS - working,
  }).flatMap((matter) => {
    const agent = agentFor(matter);
    if (!agent || leasedAssignmentOf(db, matter.id, matterNow)) {
      return [];
    }
    const assignment = openAssignment(agentService, agent, {
      matter: matter.id,
      openedBy: "desk",
    });
    log("desk.hand_out", { agent, assignment, matter: matter.id });
    return [assignment];
  });
}

/**
 * Closes each assignment the agent service opened that neither asked a card nor waits `FIRST_REQUEST_OR_WAIT_DEADLINE_MS` after its first turn's
 * beginning (`isFirstRequestOrWaitOverdue`), by `closeAssignment`: its matter stays held until it has a newer step (`isHeldOf`), so no try of
 * its own is counted.
 */
export async function closeOverdueAutomaticAssignments(
  agentService: AgentService
) {
  const now = clock().getTime();
  const handed = readOpenAutomaticAssignmentsForActiveAgents(agentService.db);
  const asked = askedAssignmentsOf(agentService.db, handed);
  for (const s of handed) {
    if (isFirstRequestOrWaitOverdue(s, asked.has(s.id), now)) {
      // biome-ignore lint/performance/noAwaitInLoops: one card withdrawn at a time
      await closeAssignment(agentService, s.id, NO_REQUEST_OR_WAIT_OUTCOME);
    }
  }
}
