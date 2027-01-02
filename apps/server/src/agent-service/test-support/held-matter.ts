import "../../test-data/only-in-tests";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import {
  latestMoveOf,
  movedInOf,
  movePhaseOf,
} from "../../agent-service-reads/move-read";
import { clock, DAY } from "../../core/clock";
import type { AgentChange } from "../../records/registered-agent";
import {
  register,
  setAssignmentWakeConditions,
} from "../assignments/assignment-writes";
import { recordReassignmentOrRuntimeSwitch } from "../moves/agent-moves";
import type { AgentService } from "../store/agent-service-writes";
import { wakeDue } from "../wakes/wake-due";
import { fakeRuntime } from "./fake-runtime";
import { ANA, ahead, on, seeding, setup } from "./test-agent-service";

export const STEP = "obs_00000000a078";
export const MATTER = { id: "matter_00000000a078", steps: [STEP] };

/** A made-up agent service with a second runtime (`other`), and an agent holding the matter, waiting after its first turn. */
export async function holding() {
  const t = setup();
  t.agentService.embedder = null;
  const other = fakeRuntime();
  t.agentService.runtimes.other = other.runtime;
  const old = register(t.agentService, {
    brief: "Test brief: the boiler",
    folder: t.dir,
    matter: MATTER.id,
    runtime: "fake",
  });
  await wakeDue(t.agentService);
  await setAssignmentWakeConditions(t.agentService, on(t.agentService, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, assignment: on(t.agentService, old).id, old, other };
}

/** His `hand_over` as the agent service applies it (`applyAgentChanges`): the change and its `agent_change` row, in one transaction. */
export function move(
  agentService: AgentService,
  c: Omit<AgentChange, "action">,
  ask = "entry_test_move",
  blocked?: string,
  matter: string | undefined = MATTER.id
) {
  return agentService.db.transaction(() => {
    const r = recordReassignmentOrRuntimeSwitch(
      agentService,
      ask,
      { action: "hand_over", ...c },
      { blocked, matter }
    );
    seeding(agentService.db).run(
      "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
      [
        ask,
        "id" in r ? r.id : null,
        "error" in r ? r.error : null,
        clock().toISOString(),
      ]
    );
    return r;
  })();
}

/** Who holds the matter now (with who he moved it from) and where its newest move stands, from the agent service's rows. */
export function phaseOf(agentService: AgentService) {
  const s = openAssignmentOfMatter(agentService.db, MATTER.id);
  const holder = s !== null ? agentOf(agentService.db, s.agent_id) : null;
  const m =
    s !== null ? latestMoveOf(agentService.db, { assignment: s.id }) : null;
  return {
    holder:
      s !== null && holder !== null
        ? {
            id: holder.id,
            movedFrom: movedInOf(agentService.db, s)?.from,
            runtime: holder.runtime,
          }
        : null,
    move: m !== null ? movePhaseOf(agentService.db, m) : undefined,
  };
}
