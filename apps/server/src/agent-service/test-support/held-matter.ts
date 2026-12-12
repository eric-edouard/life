import "../../test-data/only-in-tests";
import {
  agentOf,
  openAssignmentOfMatter,
} from "../../agent-service-reads/agent-service-read";
import {
  latestMoveOf,
  movedInOf,
  movePhaseOf,
} from "../../agent-service-reads/move-read";
import { clock, DAY } from "../../core/clock";
import type { AgentChange } from "../../records/registered-agent";
import { register, setWait } from "../assignments/assignment-writes";
import { recordReassignmentOrRuntimeSwitch } from "../moves/agent-moves";
import type { AgentService } from "../store/agent-service-writes";
import { wakeDue } from "../wakes/wake-due";
import { fakeRuntime } from "./fake-runtime";
import { ANA, ahead, on, seeding, setup } from "./test-desk";
export const STEP = "obs_00000000a078";
export const MATTER = { id: "matter_00000000a078", steps: [STEP] };

/** A made-up desk with a second runtime (`other`), and an agent holding the matter, waiting after its first turn. */
export async function holding() {
  const t = setup();
  t.desk.embedder = null;
  const other = fakeRuntime();
  t.desk.runtimes.other = other.runtime;
  const old = register(t.desk, {
    brief: "Test brief: the boiler",
    folder: t.dir,
    matter: MATTER.id,
    runtime: "fake",
  });
  await wakeDue(t.desk);
  await setWait(t.desk, on(t.desk, old), {
    events: [ANA],
    reason: "Ana's reply",
    until: ahead(DAY),
  });
  await t.end(old);
  return { ...t, assignment: on(t.desk, old).id, old, other };
}

/** His `hand_over` as the desk applies it (`applyAgentChanges`): the change and its `agent_change` row, in one transaction. */
export function move(
  desk: AgentService,
  c: Omit<AgentChange, "action">,
  ask = "entry_test_move",
  blocked?: string,
  matter: string | undefined = MATTER.id
) {
  return desk.db.transaction(() => {
    const r = recordReassignmentOrRuntimeSwitch(
      desk,
      ask,
      { action: "hand_over", ...c },
      { blocked, matter }
    );
    seeding(desk.db).run(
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

/** Who holds the matter now (with who he moved it from) and where its newest move stands, from the desk's rows. */
export function phaseOf(desk: AgentService) {
  const s = openAssignmentOfMatter(desk.db, MATTER.id);
  const holder = s && agentOf(desk.db, s.agent_id);
  const m = s && latestMoveOf(desk.db, { assignment: s.id });
  return {
    holder: holder && {
      id: holder.id,
      movedFrom: s && movedInOf(desk.db, s)?.from,
      runtime: holder.runtime,
    },
    move: m ? movePhaseOf(desk.db, m) : undefined,
  };
}
