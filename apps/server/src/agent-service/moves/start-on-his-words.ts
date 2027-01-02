import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import {
  activeAgentIdForBrief,
  openAssignmentsOfStoppedAgents,
} from "../../agent-service-reads/agent-reads";
import {
  isFull,
  openAssignmentOfMatter,
  ownAssignmentOf,
  runtimeOf,
} from "../../agent-service-reads/agent-service-read";
import { holderOfMatter } from "../../agent-service-reads/move-read";
import { requestedWorkSince } from "../../core/settings";
import {
  readScopeOfMatter,
  scopeRecipientsOf,
  scopeRefusalOf,
  scopeSelectionOf,
} from "../../memory/matters/matter-scope";
import { START_HELD_REF_PREFIX } from "../../records/ledger-entry";
import type { AgentChange } from "../../records/registered-agent";
import {
  openAssignment,
  register,
  tellAssignment,
} from "../assignments/assignment-writes";
import { readWorkerBrief } from "../assignments/role-agents";
import { NO_AGENT_CHOICE } from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { closeOpenAssignment } from "../store/agent-service-writes";
import { insertAgent } from "../store/agent-session-writes";
import type { ReassignmentOrRuntimeSwitchFacts } from "./agent-moves";

/** Why a start of his from Ask Life would not run now: read live, for the agent it would go to (none: one to register). */
export interface CannotRun {
  agent: string | undefined;
  why: string;
}

/** What a change reads before its transaction: a start's taker and a move's facts. */
export type ChangeFacts = ReassignmentOrRuntimeSwitchFacts & {
  cannotRun?: CannotRun;
  taker?: string;
};

/** His Start's ask: its id and, when he asked it through Ask Life, the thread entry his words are in. */
interface StartAsk {
  /** What Life adds beside his words (`AgentChange.context`). */
  context?: string;
  entry?: number;
  id: string;
  /** The agent that asked for this start: it never lands on it. */
  startedBy?: string;
}

/** Hands the words of his Start `ask` to `assignment` as a told ask: with its thread entry, one whose result he is owed. */
const tellStart = (
  agentService: AgentService,
  assignment: string,
  words: string,
  { context, entry, id }: StartAsk
) =>
  tellAssignment(agentService, assignment, words, {
    context,
    ...(entry !== undefined && { entry, kind: "other" as const }),
    ref: `${START_HELD_REF_PREFIX}${id}`,
  });

/** Closes stopped agents' open assignments on `matter` when he starts it on `id`. Never touches their own assignments. */
function replaceStoppedOnMatter(
  agentService: AgentService,
  matter: string,
  id: string
) {
  for (const { id: old } of openAssignmentsOfStoppedAgents(
    agentService.db,
    matter
  )) {
    closeOpenAssignment(agentService.db, old, {
      outcome: `replaced by ${id}`,
      replaced: true,
    });
  }
}

function resolveMatterAgentId(
  agentService: AgentService,
  matter: string,
  taker: string | undefined
): { error: string } | { id: string } {
  // No worker its scope takes: one registered on the instance of his choice for that scope, when he made one (its model
  // and options are the scope's at each turn, `agentSelectionOf`).
  const scope =
    taker !== undefined && taker !== "" ? [] : readScopeOfMatter(matter);
  // A choice its own scope's limits leave out registers nothing: its turns would only be refused.
  const choice = scopeSelectionOf(scope);
  const scoped =
    choice !== undefined &&
    scopeRefusalOf(scope, choice.instanceId) === undefined
      ? choice
      : undefined;
  if (scoped !== undefined && isFull(agentService.db)) {
    return { error: "the agent service keeps 50 agents active at most" };
  }
  const id =
    taker ??
    (scoped !== undefined
      ? insertAgent(agentService.db, {
          brief: readWorkerBrief(),
          runtime: scoped.instanceId,
        }).id
      : undefined);
  if (id !== undefined && id !== "") {
    return { id };
  }
  const allowed = scopeRecipientsOf(scope);
  const scopeHint =
    allowed === undefined
      ? ""
      : allowed.length > 0
        ? ` on one of ${allowed.join(", ")}, which its scope allows`
        : ", though its scope allows no agent program";
  return {
    error: `no agent takes this matter: start a registered agent first${scopeHint}`,
  };
}

function startOnMatter(
  agentService: AgentService,
  matter: string,
  brief: string,
  told: StartAsk | undefined,
  taker: string | undefined,
  cannotRun: CannotRun | undefined
): { error: string } | { id: string } {
  const holder = holderOfMatter(agentService.db, matter);
  if (holder !== null && holder === told?.startedBy) {
    return { error: "you already work on this matter" };
  }
  if (cannotRun !== undefined && cannotRun.agent === (holder ?? taker)) {
    return { error: cannotRun.why };
  }
  if (holder !== null) {
    const open = openAssignmentOfMatter(agentService.db, matter);
    if (
      open !== null &&
      open.agent_id === holder &&
      told !== undefined &&
      brief !== "" &&
      (told.entry !== undefined ||
        told.context !== undefined ||
        requestedWorkSince() !== undefined ||
        brief !== open.said)
    ) {
      tellStart(agentService, open.id, brief, told);
    }
    return { id: holder };
  }
  const resolved = resolveMatterAgentId(agentService, matter, taker);
  if ("error" in resolved) {
    return resolved;
  }
  if (told?.startedBy !== undefined && resolved.id === told.startedBy) {
    return { error: "an agent never starts itself on a matter" };
  }
  const opened = openAssignment(agentService, resolved.id, {
    matter,
    openedBy: "owner",
    said: brief || undefined,
  });
  if (told?.entry !== undefined || told?.context !== undefined) {
    tellStart(agentService, opened, brief, told);
  }
  replaceStoppedOnMatter(agentService, matter, resolved.id);
  return resolved;
}

function startNewWorker(
  agentService: AgentService,
  c: AgentChange,
  brief: string,
  told: StartAsk | undefined,
  blocked: string | undefined,
  cannotRun: CannotRun | undefined
): { error: string } | { id: string } {
  const runtime = runtimeOf(c);
  const started = (id: string) => {
    const own = ownAssignmentOf(agentService.db, id);
    if (
      (told?.entry !== undefined || told?.context !== undefined) &&
      own !== undefined
    ) {
      tellStart(agentService, own, brief, told);
    }
    return { id };
  };
  const repeat = activeAgentIdForBrief(agentService.db, brief, told?.startedBy);
  if (repeat !== undefined && repeat !== "") {
    if (cannotRun?.agent === repeat) {
      return { error: cannotRun.why };
    }
    return started(repeat);
  }
  if (runtime === undefined || runtime === "") {
    return { error: NO_AGENT_CHOICE };
  }
  if (
    c.folder !== undefined &&
    c.folder !== "" &&
    !(isAbsolute(c.folder) && existsSync(c.folder))
  ) {
    return {
      error: "the folder its sessions start in must be absolute and exist",
    };
  }
  if (blocked !== undefined && blocked !== "") {
    return { error: `${runtime} does not answer: ${blocked}` };
  }
  const id = register(agentService, {
    brief,
    folder: c.folder,
    model: c.model,
    name: c.name,
    options: c.options,
    runtime,
  });
  return started(id);
}

/**
 * Starts on his words (`brief`). On a matter: binds `matter_id` + `matter_work` on the capable registered agent
 * (`taker`, selected by step needs, its scope or his explicit pick; with none its scope takes, a worker registered on
 * his choice for that scope, `scopeSelectionOf`); an agent already holding it answers. Otherwise: registers a
 * new worker, leaving existing stopped agents stopped. Asked through Ask Life (`entry`, his thread
 * entry), the words are handed over as a told ask too, so its result reaches him like any work he hands on.
 */
export function startOnHisWords(
  agentService: AgentService,
  c: AgentChange,
  brief: string,
  {
    askId,
    blocked,
    cannotRun,
    entry,
    startedBy,
    taker,
  }: ChangeFacts & {
    askId?: string;
    entry?: number;
    startedBy?: string;
  } = {}
): { error: string } | { id: string } {
  const told =
    askId === undefined || askId === ""
      ? undefined
      : { context: c.context, entry, id: askId, startedBy };
  if (c.matter !== undefined && c.matter !== "") {
    return startOnMatter(agentService, c.matter, brief, told, taker, cannotRun);
  }
  return startNewWorker(agentService, c, brief, told, blocked, cannotRun);
}
