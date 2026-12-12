import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentInRole,
  isFull,
  newestWorkerOn,
  runtimeOf,
  standingAgents,
} from "../../agent-service-reads/agent-service-read";
import type { AgentRole } from "../../core/agent-role";
import { DEVELOPER_CONTACT } from "../../core/life-names";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import { briefText } from "../../models/prompt-parts";
import { startBlockOf } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import { readLifeWork } from "../t3/life-work";
import { insertAgent, openAssignment, register } from "./assignment-writes";

// The agent service's standing roles (the main session, the caretaker): the one place their agent is found, or registered by the
// agent service itself from its start (`standUp`, his word of 22 Nov 2026: "we should create a main agent, and then we should also
// create the caretaker"); one at most of each, never a second while one is active or stopped.

/** A worker's brief when the agent service registers one itself (`prompts/worker-brief.v1.md`): his words come in its events. */
export const readWorkerBrief = () => briefText("worker-brief.v1");

/**
 * The caretaker's brief: what it does with a complaint. His words are its plan: it asks none first (his yes of 20 Nov
 * 2026). His rulings of 22 Nov 2026: it is in the end user's hands, so it says nothing technical and fixes what it can
 * itself; what lies in Life's code it audits from Life's public source, anonymized, and offers to send as feedback, a
 * mail to `DEVELOPER_CONTACT` sent only on his Send. On the Life of the one who builds it, with his Life work threads set
 * (`work`, his word of 5 Dec 2026), that cause goes to them instead (`delegate_life_change_to_t3`). Read fresh for every session
 * (`rulesOf`), so the setting holds for a caretaker registered before it.
 */
export const caretakerBriefOf = (work = readLifeWork()) =>
  briefText("caretaker-brief.v2", [work ? "lifeWork" : "audit"], {
    developerContact: DEVELOPER_CONTACT,
  });

/** The agent of `role` that holds its work now: active or stopped; none once it ended. */
export function standingAgentOf(db: AgentService["db"], role: AgentRole) {
  const a = agentInRole(db, role);
  return a?.status === "active" || a?.status === "stopped" ? a : undefined;
}

/**
 * Registers `role`'s agent on `brief` when none stands, each tick (his word of 22 Nov 2026): with no assignment, so it runs
 * no turn until his words or a complaint come (`roleAssignmentOf` opens one then). None while its last agent's first turn
 * never began (what comes next for it tries again: `roleStartBlockOf`), or on a full agent service.
 */
export function standUp(
  agentService: AgentService,
  role: AgentRole,
  brief: string
) {
  const { db } = agentService;
  db.transaction(() => {
    if (
      !(
        standingAgentOf(db, role) ||
        agentInRole(db, role)?.why_not_started ||
        isFull(db)
      )
    ) {
      insertAgent(db, { brief, role, runtime: runtimeOf({ role }) });
    }
  })();
}

/**
 * Why no agent of `role` may be registered now, asked outside a transaction (it asks the runtime): the last one's first
 * turn never began (`why_not_started`) and nothing new came since it ended (`newestAt`, read only then: the newest of what
 * waits, or his newest word); or neither its runtime nor pi runs (`startBlockOf`). None when one stands (nothing to register).
 */
export async function roleStartBlockOf(
  agentService: AgentService,
  role: AgentRole,
  newestAt: () => string
) {
  if (standingAgentOf(agentService.db, role)) {
    return;
  }
  return (
    notStartedOf(
      agentInRole(agentService.db, role),
      newestAt,
      `the ${role} agent`
    ) ?? (await startBlockOf(agentService, { role }))
  );
}

/** Why `what` (`last`, the newest of its kind) is not registered again: its first turn never began and nothing new came since it ended (`newestAt`). */
function notStartedOf(
  last: (AgentRow & Pick<AssignmentRow, "why_not_started">) | null,
  newestAt: () => string,
  what: string
) {
  return last?.status === "ended" &&
    last.why_not_started &&
    newestAt() <= (last.ended_at ?? "")
    ? `${what} did not start (${last.why_not_started}); what comes next tries again`
    : undefined;
}

/** `roleStartBlockOf` for a worker the agent service registers itself (`workerAssignmentOf`): none while one is active. */
export async function workerStartBlockOf(
  agentService: AgentService,
  newestAt: () => string
) {
  if (defaultWorkerOf(agentService.db)) {
    return;
  }
  return (
    notStartedOf(
      newestWorkerOn(agentService.db, readWorkerBrief()),
      newestAt,
      "the worker"
    ) ?? (await startBlockOf(agentService, {}))
  );
}

/**
 * Where his words go when the agent they were told to ended (in the caller's transaction): the default worker's own
 * open assignment, or one opened for it, or a new worker registered on the worker brief (`blocked`, from
 * `workerStartBlockOf`, or a full agent service, stops that).
 */
export function workerAssignmentOf(
  agentService: AgentService,
  blocked: string | undefined
): { assignment: string } | { why: string } {
  const { db } = agentService;
  const a = defaultWorkerOf(db);
  if (!a && (blocked || isFull(db))) {
    return {
      why: blocked ?? "the agent service keeps 50 agents active at most",
    };
  }
  const id =
    a?.id ??
    register(agentService, {
      brief: readWorkerBrief(),
      runtime: runtimeOf({}),
    });
  return {
    assignment:
      ownAssignmentOf(db, id) ??
      openAssignment(agentService, id, { openedBy: "owner" }),
  };
}

/**
 * Where work for `role` goes now (in the caller's transaction): its agent's own open assignment (no anchors), one opened
 * for an active agent that holds none, or a new agent registered on `brief` (`blocked`, from `roleStartBlockOf`, or a
 * full agent service, stops that); a stopped agent holds it back until he resumes or replaces it.
 */
export function roleAssignmentOf(
  agentService: AgentService,
  role: AgentRole,
  brief: string,
  blocked: string | undefined
): { assignment: string } | { why: string } {
  const { db } = agentService;
  const a = standingAgentOf(db, role);
  if (a?.status === "stopped") {
    return { why: `the ${role} agent ${a.id} is stopped` };
  }
  if (!a && (blocked || isFull(db))) {
    return {
      why: blocked ?? "the agent service keeps 50 agents active at most",
    };
  }
  const id =
    a?.id ??
    register(agentService, { brief, role, runtime: runtimeOf({ role }) });
  return {
    assignment:
      ownAssignmentOf(db, id) ??
      openAssignment(agentService, id, { openedBy: "owner" }),
  };
}

/** Agent `agent`'s own open assignment (no matter_id and no anchors), the first opened: where its role's work goes. */
export const ownAssignmentOf = (db: AgentService["db"], agent: string) =>
  db
    .query<{ id: string }, [string]>(
      "select id from assignment where agent_id = ? and closed_at is null and matter_id is null and id not in (select assignment_id from anchor) order by opened_at limit 1"
    )
    .get(agent)?.id;

/** The default active worker registered agent (excludes `main` and `caretaker`). */
export const defaultWorkerOf = (db: AgentService["db"]) =>
  selectWorkerOf(standingAgents(db))();
