import { selectionOf } from "../../agent-service-reads/agent-selection-read";
import { openAssignmentsOf } from "../../agent-service-reads/agent-service-read";
import { unfinishedMoves } from "../../agent-service-reads/move-read";
import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { selectionKeyOf } from "../../core/model-selection";
import { settings } from "../../core/settings";
import {
  readScopeOfMatter,
  scopeRefusalOf,
} from "../../memory/matters/matter-scope";
import { tellMoveNotDone } from "../agent-turns/cannot-run-notices";
import { standingAgentOf } from "../assignments/role-agents";
import { blockOf } from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import type { RuntimeSeenKey } from "../store/agent-session-writes";
import {
  readActiveDefaultWorkersNotOnRuntime,
  readRoleRuntimeSeen,
  recordAgentChange,
  upsertRoleRuntimeSeen,
} from "../store/agent-session-writes";
import { recordReassignmentOrRuntimeSwitch } from "./agent-moves";

const now = () => clock().toISOString();

/** Switches one agent to the AI his setting names, in the caller's transaction: a refusal is told, as no answer waits for it. Nothing when its switch there is under way already. */
function switchBySetting(
  agentService: AgentService,
  key: string,
  to: { agentId: string; instanceId: string },
  blocked: string | undefined
): { agent: string; ask: string; refused: boolean } | null {
  const { db } = agentService;
  const move = {
    agent_id: to.agentId,
    assignment_id: null,
    to_agent: null,
    to_runtime: to.instanceId,
  };
  if (
    unfinishedMoves(db).some(
      (m) =>
        m.agent_id === move.agent_id &&
        m.assignment_id === null &&
        m.to_runtime === move.to_runtime
    )
  ) {
    return null;
  }
  const ask = `setting:${key}:${to.instanceId}:${now()}`;
  const r = recordReassignmentOrRuntimeSwitch(
    agentService,
    ask,
    { action: "hand_over", agent: to.agentId, runtime: to.instanceId },
    { blocked }
  );
  const error = "error" in r ? r.error : null;
  recordAgentChange(db, { agentId: to.agentId, appliedAt: now(), ask, error });
  if (error !== null) {
    tellMoveNotDone(db, move, error);
  }
  return { agent: to.agentId, ask, refused: error !== null };
}

const logSettingSwitch = (
  done: NonNullable<ReturnType<typeof switchBySetting>>
): void =>
  log("agent-service.change", {
    agent: done.agent,
    ask: done.ask,
    ...(done.refused ? { refused: "refused" } : {}),
  });

function commitRoleRuntimeSetting(
  agentService: AgentService,
  role: "main",
  wantKey: string,
  switchTo: { agentId: string; instanceId: string } | undefined,
  blocked: string | undefined
) {
  const { db } = agentService;
  const done = runAgentServiceTransaction(db, () => {
    upsertRoleRuntimeSeen(db, role, wantKey, now());
    return switchTo === undefined
      ? null
      : switchBySetting(agentService, role, switchTo, blocked);
  });
  if (done) {
    logSettingSwitch(done);
  }
}

const hasExplicitRoleSelection = (
  set: ReturnType<typeof settings>["agentService"],
  role: "main"
): boolean =>
  (set?.roleSelections?.[role] ??
    set?.defaultSelection ??
    set?.setupProvider) !== undefined;

const roleSwitchTargetOf = (
  db: AgentService["db"],
  role: "main",
  want: ReturnType<typeof selectionOf>,
  seen: string | undefined
): { agentId: string; instanceId: string } | undefined => {
  if (want === undefined) {
    return undefined;
  }
  const hasPriorSeen = seen !== undefined && seen !== "";
  const agent =
    want.setupProvider || hasPriorSeen ? standingAgentOf(db, role) : undefined;
  return agent !== undefined && agent.runtime !== want.instanceId
    ? { agentId: agent.id, instanceId: want.instanceId }
    : undefined;
};

async function followRoleRuntimeSetting(
  agentService: AgentService,
  role: "main",
  set: ReturnType<typeof settings>["agentService"]
) {
  const { db } = agentService;
  // Only what he set moves a standing agent: his built-in defaults pick where one starts, never move it after (a
  // signed-out instance blocks it visibly instead of handing it elsewhere).
  if (!hasExplicitRoleSelection(set, role)) {
    return;
  }
  const want = selectionOf({ role });
  const wantKey = want !== undefined ? selectionKeyOf(want) : "none";
  const seen = readRoleRuntimeSeen(db, role);
  if (seen === wantKey) {
    return;
  }
  const switchTo = roleSwitchTargetOf(db, role, want, seen);
  const blocked =
    switchTo !== undefined
      ? await blockOf(agentService, switchTo.instanceId)
      : undefined;
  // The first setup saves the choice before browser sign-in. Wait for readiness before recording a move.
  if (
    blocked !== undefined &&
    blocked !== "" &&
    want?.setupProvider !== undefined
  ) {
    return;
  }
  commitRoleRuntimeSetting(agentService, role, wantKey, switchTo, blocked);
}

const WORKERS_RUNTIME_KEY: RuntimeSeenKey = "workers";

async function followWorkerRuntimeSetting(
  agentService: AgentService,
  set: ReturnType<typeof settings>["agentService"]
) {
  const { db } = agentService;
  const want = set?.defaultSelection;
  if (want === undefined) {
    return;
  }
  const wantKey = selectionKeyOf(want);
  const seen = readRoleRuntimeSeen(db, WORKERS_RUNTIME_KEY);
  if (seen === wantKey) {
    return;
  }
  // Every active worker follows the Agents setting: one AI for all (the owner, 24 Dec 2026). One holding work its
  // area or project keeps from that AI stays where it is.
  const workers = readActiveDefaultWorkersNotOnRuntime(
    db,
    want.instanceId
  ).filter((w) =>
    openAssignmentsOf(db, w.id).every(
      (s) =>
        scopeRefusalOf(
          readScopeOfMatter(s.matter_id ?? undefined),
          want.instanceId
        ) === undefined
    )
  );
  const blocked =
    workers.length > 0
      ? await blockOf(agentService, want.instanceId)
      : undefined;
  if (blocked !== undefined && blocked !== "") {
    return;
  }
  const results = runAgentServiceTransaction(db, () => {
    upsertRoleRuntimeSeen(db, WORKERS_RUNTIME_KEY, wantKey, now());
    return workers.flatMap(
      (worker) =>
        switchBySetting(
          agentService,
          `worker:${worker.id}`,
          { agentId: worker.id, instanceId: want.instanceId },
          blocked
        ) ?? []
    );
  });
  for (const done of results) {
    logSettingSwitch(done);
  }
}

/**
 * His selection setting for a standing role (`roleSelections`, else `defaultSelection`: `selectionOf`) followed (his word
 * of 9 Dec 2026, #2668): once it changes from what the agent service last saw (`role_runtime_seen`, its `selectionKeyOf`),
 * its standing agent is switched to its instance as by his `hand_over` (one move, `setting:<role>:<instance>:<at>`, its
 * refusal kept), so a switch of his own away from the setting is never undone; on that instance already, its model and
 * options follow the setting at its next turn (`agentSelectionOf`). First seen, it is only recorded.
 * Every active roleless worker also follows `defaultSelection` under the `"workers"` key.
 */
export async function followRuntimeSettings(agentService: AgentService) {
  const set = settings().agentService;
  await followRoleRuntimeSetting(agentService, "main", set);
  await followWorkerRuntimeSetting(agentService, set);
}
