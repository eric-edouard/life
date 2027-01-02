import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import { shortMatterTitleOf } from "../../agent-service-reads/agent-label";
import {
  activeAgentIdForBrief,
  lastActiveWorkerOnMatter,
  openAssignmentsOfStoppedAgents,
} from "../../agent-service-reads/agent-reads";
import { runtimeOf } from "../../agent-service-reads/agent-selection-read";
import {
  activeProjectOwnerOf,
  agentOf,
  MAX_ACTIVE,
} from "../../agent-service-reads/agent-service-read";
import {
  isFull,
  openAssignmentOfMatter,
  ownAssignmentOf,
  standingAgents,
} from "../../agent-service-reads/assignment-reads";
import { holderOfMatter } from "../../agent-service-reads/move-read";
import { requestedWorkSince } from "../../core/settings";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import {
  readScopeOfMatter,
  readScopeOfProject,
  scopeRecipientsOf,
  scopeRefusalOf,
  scopeSelectionOf,
} from "../../memory/matters/matter-scope";
import { START_HELD_REF_PREFIX } from "../../records/ledger-entry";
import type { AgentChange } from "../../records/registered-agent";
import { refusedSinceOf } from "../agent-turns/cannot-run-notices";
import {
  openAssignment,
  register,
  tellAssignment,
} from "../assignments/assignment-writes";
import { readWorkerBrief } from "../assignments/role-agents";
import { NO_AGENT_CHOICE } from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { insertAgent } from "../store/agent-session-writes";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import type { ReassignmentOrRuntimeSwitchFacts } from "./agent-moves";

/** Why a start of his from Ask Life would not run now: read live, for the agent it would go to (none: one to register). */
export interface CannotRun {
  agent: string | undefined;
  why: string;
}

/** Matter metadata read before a start transaction so worker selection runs synchronously inside the transaction. */
export interface MatterStaffing {
  name?: string;
  projects: readonly string[];
  scope: readonly string[];
}

/** What a change reads before its transaction: a start's matter metadata and a move's facts. */
export type ChangeFacts = ReassignmentOrRuntimeSwitchFacts & {
  cannotRun?: CannotRun;
  matterStaffing?: MatterStaffing;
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

/** The worker a matter goes to by the one rule (`selectWorkerOf`), from the store now; its last worker only while its starts are not refused. */
export function matterChoiceOf(
  db: AgentService["db"],
  matter: string,
  opts: {
    excludeAgent?: string;
    ownerPick?: string;
    projects?: readonly string[];
    scope: readonly string[];
  }
) {
  const standing =
    opts.excludeAgent === undefined
      ? standingAgents(db)
      : standingAgents(db).filter((a) => a.id !== opts.excludeAgent);
  const rawLast = lastActiveWorkerOnMatter(db, matter);
  const last =
    rawLast !== undefined &&
    rawLast !== opts.excludeAgent &&
    refusedSinceOf(db, rawLast) === undefined
      ? rawLast
      : undefined;
  return selectWorkerOf(standing)({
    allowed: scopeRecipientsOf(opts.scope),
    atCap: isFull(db),
    defaultRuntime: runtimeOf({}),
    lastWorker: last,
    ownerPick: opts.ownerPick,
    projects: opts.projects,
    runsOn: scopeSelectionOf(opts.scope)?.instanceId,
  });
}

function resolveMatterAgentId(
  agentService: AgentService,
  matter: string,
  opts: {
    matterStaffing?: MatterStaffing;
    ownerPick?: string;
    startedBy?: string;
    taker?: string;
  }
): { error: string } | { id: string } {
  if (opts.taker !== undefined && opts.taker !== "") {
    return { id: opts.taker };
  }
  const stored =
    opts.matterStaffing === undefined ? readMatterById(matter) : undefined;
  const scope = opts.matterStaffing?.scope ?? readScopeOfMatter(matter);
  const projects = opts.matterStaffing?.projects ?? stored?.projects ?? [];
  const name =
    opts.matterStaffing?.name ??
    (shortMatterTitleOf(stored?.title) || undefined);
  const choice = matterChoiceOf(agentService.db, matter, {
    excludeAgent: opts.startedBy,
    ownerPick: opts.ownerPick,
    projects,
    scope,
  });
  if (choice.kind === "existing") {
    return { id: choice.agent.id };
  }
  if (choice.kind === "new") {
    return {
      id: insertAgent(agentService.db, {
        brief: readWorkerBrief(),
        name,
        runtime: choice.runtime,
      }).id,
    };
  }
  if (choice.reason === "cap_reached") {
    return {
      error: `the agent service keeps ${MAX_ACTIVE} agents active at most`,
    };
  }
  if (choice.reason === "no_runtime") {
    return { error: NO_AGENT_CHOICE };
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
  c: AgentChange,
  matter: string,
  brief: string,
  told: StartAsk | undefined,
  opts: {
    cannotRun?: CannotRun;
    matterStaffing?: MatterStaffing;
    taker?: string;
  }
): { error: string } | { id: string } {
  const holder = holderOfMatter(agentService.db, matter);
  if (holder !== null && holder === told?.startedBy) {
    return { error: "you already work on this matter" };
  }
  if (holder !== null) {
    if (opts.cannotRun !== undefined && opts.cannotRun.agent === holder) {
      return { error: opts.cannotRun.why };
    }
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
  if (opts.cannotRun !== undefined && opts.cannotRun.agent === opts.taker) {
    return { error: opts.cannotRun.why };
  }
  const resolved = resolveMatterAgentId(agentService, matter, {
    matterStaffing: opts.matterStaffing,
    ownerPick: c.agent,
    startedBy: told?.startedBy,
    taker: opts.taker,
  });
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
  const scope = c.project === undefined ? [] : readScopeOfProject(c.project);
  const runtime = runtimeOf({ ...c, scope });
  const started = (id: string, isNewWords = false) => {
    if (
      told !== undefined &&
      (told.entry !== undefined || told.context !== undefined || isNewWords)
    ) {
      // A project's owner outlives its own first assignment: his words then open another.
      const own =
        ownAssignmentOf(agentService.db, id) ??
        openAssignment(agentService, id, { openedBy: "owner" });
      tellStart(agentService, own, brief, told);
    }
    return { id };
  };
  if (c.project !== undefined) {
    const existingOwner = activeProjectOwnerOf(agentService.db, c.project);
    if (existingOwner !== undefined) {
      if (existingOwner === told?.startedBy) {
        return { error: "you already own this project" };
      }
      if (cannotRun?.agent === existingOwner) {
        return { error: cannotRun.why };
      }
      return started(
        existingOwner,
        agentOf(agentService.db, existingOwner)?.brief !== brief
      );
    }
  }
  // One sentence of his may start owners for several projects: the same words are a repeat only without a project.
  const repeat =
    c.project === undefined
      ? activeAgentIdForBrief(agentService.db, brief, told?.startedBy)
      : undefined;
  if (repeat !== undefined && repeat !== "") {
    if (cannotRun?.agent === repeat) {
      return { error: cannotRun.why };
    }
    return started(repeat);
  }
  if (runtime === undefined || runtime === "") {
    return { error: NO_AGENT_CHOICE };
  }
  const outOfScope = scopeRefusalOf(scope, runtime);
  if (outOfScope !== undefined) {
    return { error: outOfScope };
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
    project: c.project,
    runtime,
  });
  return started(id);
}

/**
 * Starts on his words (`brief`). On a matter: uses `selectWorkerOf` (his pick, active last worker, single project
 * owner, or a new worker named after the matter on its scope's/default runtime); an agent already holding it answers.
 * With `project`: starts a lasting project owner (or returns the active owner if one already exists). Otherwise:
 * registers a new worker, leaving existing stopped agents stopped. Asked through Ask Life (`entry`, his thread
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
    matterStaffing,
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
    return startOnMatter(agentService, c, c.matter, brief, told, {
      cannotRun,
      matterStaffing,
      taker,
    });
  }
  return startNewWorker(agentService, c, brief, told, blocked, cannotRun);
}
