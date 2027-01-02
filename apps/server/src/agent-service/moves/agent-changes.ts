import { existsSync } from "node:fs";

import { shortMatterTitleOf } from "../../agent-service-reads/agent-label";
import { activeAgentIdForBrief } from "../../agent-service-reads/agent-reads";
import { rolePolicyOf } from "../../agent-service-reads/agent-role-policy";
import {
  activeProjectOwnerOf,
  agentChangeOf,
  agentOf,
  currentAssignmentOf,
  MAX_ACTIVE,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { isFull } from "../../agent-service-reads/assignment-reads";
import { holderOfMatter } from "../../agent-service-reads/move-read";
import { ASSIGNMENT_RESUMED } from "../../agent-service-reads/wake-policy";
import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { requestedWorkSince } from "../../core/settings";
import { asksFor } from "../../host/acts/asks";
import {
  readScopeOfMatter,
  readScopeOfProject,
  scopeOf,
} from "../../memory/matters/matter-scope";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { AgentChange, hasFixedSubject } from "../../records/registered-agent";
import { presentPrePromptRefusal } from "../../wire/main-session-wire";
import { stopAndSettleOpenTurn } from "../agent-turns/recover-agent-turns";
import {
  clearWatchOf,
  focusMatter,
  writeSubject,
} from "../assignments/assignment-writes";
import { withdrawOpenRequests } from "../owner-requests/owner-request-asks";
import {
  runtimeFor,
  runtimeRefusalOf,
  startBlockOf,
} from "../runtimes/runtime-for";
import { queue } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import {
  runAgentServiceTransaction,
  saveCursor,
} from "../store/agent-service-writes";
import {
  clearQuietLine,
  recordAgentChange,
  resumeAgent,
  stopAgent,
  updateAgentProfile,
} from "../store/agent-session-writes";
import { recordReassignmentOrRuntimeSwitch } from "./agent-moves";
import type {
  CannotRun,
  ChangeFacts,
  MatterStaffing,
} from "./start-on-his-words";
import { matterChoiceOf, startOnHisWords } from "./start-on-his-words";

export { followRuntimeSettings } from "./follow-runtime-settings";
export { startOnHisWords } from "./start-on-his-words";

// His word about his registered agents (`change_registered_agent`): each is an ask of the agent service (`AGENT_SERVICE_ID`) in the
// ledger, read here every tick from the agent service's own cursor and applied once, in code. What was done, or why not, is the
// ask's `agent_change` row, which the connector waits for. Life-side facts (his subject's matter or project) were
// checked before the ask was written; the agent service's own (which agent, its status, the runtime, the folder) are checked here.

const CURSOR = "asks";
/** An ask older than this when first read is refused, not applied late (the agent service was off or stopped meanwhile); a stop applies at any age. */
const STALE_AFTER = 10 * MIN;

const now = () => clock().toISOString();

/** Why a change to `id` is refused, from its status; null when it may go ahead. */
function statusRefusal(
  agentService: AgentService,
  id: string | undefined,
  allowed: string[]
) {
  const a = id !== undefined && id !== "" ? agentOf(agentService.db, id) : null;
  if (!a) {
    return `no registered agent ${id ?? "named"}`;
  }
  return allowed.includes(a.status) ? null : `${a.id} is ${a.status}`;
}

/** Why a resume is refused: not stopped, its project already has an active owner, or the agent service at its cap. */
const resumeRefusal = (agentService: AgentService, id: string | undefined) => {
  const status = statusRefusal(agentService, id, ["stopped"]);
  if (status !== null) {
    return status;
  }
  const a = id !== undefined && id !== "" ? agentOf(agentService.db, id) : null;
  const owner =
    a?.project !== null && a?.project !== undefined
      ? activeProjectOwnerOf(agentService.db, a.project)
      : undefined;
  if (owner !== undefined) {
    return `project ${a?.project} already has an active owner (${owner})`;
  }
  return isFull(agentService.db)
    ? `the agent service keeps ${MAX_ACTIVE} agents active at most`
    : null;
};

/** Why re-pointing agent `self` is refused: a fixed role, no matter named, or the matter held by another active agent. */
function rePointRefusal(
  agentService: AgentService,
  c: AgentChange,
  self: string
) {
  const role = agentOf(agentService.db, self)?.role ?? null;
  if (hasFixedSubject(role)) {
    return `the ${role} agent takes no other subject`;
  }
  if (c.matter === undefined || c.matter === "") {
    return "name a matter (`step`)";
  }
  const holder = holderOfMatter(agentService.db, c.matter);
  return holder !== null && holder !== self
    ? `that matter is already held by ${holder}`
    : null;
}

/** His rename or model change: the agent's columns it sets. */
const writeColumns = ({ db }: AgentService, id: string, c: AgentChange) =>
  c.action === "rename"
    ? updateAgentProfile(db, id, { name: c.name ?? null })
    : updateAgentProfile(db, id, {
        model: c.model ?? null,
        options: c.options ? JSON.stringify(c.options) : null,
      });

/** His re-point of agent `id` onto `matter`: the assignment it works on is bound there, its quiet line (the old subject's `doing`) cleared; whether the agent is active. */
function rePoint(agentService: AgentService, id: string, matter: string) {
  const assignment = currentAssignmentOf(agentService.db, id, true)?.id ?? "";
  if (requestedWorkSince() === undefined) {
    writeSubject(agentService, id, assignment, matter);
  } else {
    focusMatter(agentService, id, matter);
  }
  clearQuietLine(agentService.db, assignment);
  return agentOf(agentService.db, id)?.status === "active";
}

/** Applies one change (his ask `ask`) in the store; what it touched, or why not. */
function apply(
  agentService: AgentService,
  ask: ReturnType<typeof asksFor>["asks"][number],
  c: AgentChange,
  facts: ChangeFacts
): { error: string } | { id: string } {
  const { db } = agentService;
  const id = c.agent ?? "";
  // Reserved internal roles are never steered by `change_registered_agent`.
  const role = agentOf(db, id)?.role;
  if (rolePolicyOf(role)?.isSteerable === false) {
    return { error: `no registered agent ${id}` };
  }
  const refusal = (allowed: string[]) =>
    statusRefusal(agentService, c.agent, allowed);
  /** The agent active again, the assignment it works on due now. */
  const due = (reason: string): void => {
    const s = resumeAgent(db, id, reason);
    if (s && requestedWorkSince() !== undefined) {
      queue(db, ASSIGNMENT_RESUMED, [
        {
          assignment: s.id,
          eventId: ask.id,
          payload: { action: c.action, at: ask.spoke, subject: s.matter_id },
        },
      ]);
    }
  };
  let refused: string | null;
  switch (c.action) {
    case "start":
      return startOnHisWords(agentService, c, ask.quote, {
        ...facts,
        askId: ask.id,
        ...(typeof ask.entry === "number" && { entry: ask.entry }),
        ...(typeof ask.startedBy === "string" && { startedBy: ask.startedBy }),
      });
    case "hand_over":
      return recordReassignmentOrRuntimeSwitch(agentService, ask.id, c, facts);
    case "stop":
      refused = refusal(["active"]);
      if (refused === null) {
        stopAgent(db, id, now());
      }
      break;
    case "resume":
      refused = resumeRefusal(agentService, c.agent);
      if (refused === null) {
        due("resumed");
      }
      break;
    case "re_point":
      refused =
        refusal(["active", "stopped"]) ?? rePointRefusal(agentService, c, id);
      if (
        refused === null &&
        c.matter !== undefined &&
        c.matter !== "" &&
        rePoint(agentService, id, c.matter)
      ) {
        due("its subject changed");
      }
      break;
    case "change_model":
    case "rename":
      refused =
        refusal(["active", "stopped"]) ??
        (c.action === "rename" && (c.name === undefined || c.name === "")
          ? "give its `name`"
          : null);
      if (refused === null) {
        writeColumns(agentService, id, c);
      }
      break;
  }
  return refused !== null ? { error: refused } : { id };
}

/** Reads the matter's title, projects and scope before a start transaction. */
async function readMatterStaffing(
  refs: readonly string[],
  prefer: string
): Promise<MatterStaffing> {
  const people = await readPeople();
  const book = await readMatterBook(people, dayNow());
  const byId = new Map(book.map((v) => [v.id, v]));
  const find = matterFinderOf(book);
  const v = byId.get(prefer) ?? find(refs, prefer);
  if (v === undefined) {
    return { projects: [], scope: readScopeOfMatter(prefer) };
  }
  const areaOf = (p: string) =>
    people.truth.projects.find((q) => q.id === p)?.area;
  return {
    name: shortMatterTitleOf(v.goal?.text) || undefined,
    projects: v.projects,
    scope: scopeOf(v, areaOf),
  };
}

/** Why agent `id` (or a new worker on `newRuntime`) can't run now (its AI, its folder), else undefined. */
async function cannotRunOf(
  agentService: AgentService,
  id: string | undefined,
  newRuntime?: string
): Promise<CannotRun | undefined> {
  const a = id === undefined ? null : agentOf(agentService.db, id);
  const runtime = a?.runtime ?? newRuntime;
  const blocked =
    runtime === undefined
      ? undefined
      : await runtimeRefusalOf(agentService, runtime);
  if (blocked !== undefined) {
    return { agent: id, why: presentPrePromptRefusal(blocked.refusal).text };
  }
  return a && !existsSync(a.folder)
    ? { agent: id, why: `the folder ${a.id} works in is gone` }
    : undefined;
}

/** The open matter some refs find, the book read once. */
async function readMatterId() {
  const find = matterFinderOf(
    (await readMatterBook(await readPeople(), dayNow())).filter(
      isAwaitingHisWord
    )
  );
  return (refs: readonly string[]) => find(refs)?.id;
}

const isBeforeRestart = (at: string): boolean => {
  const since = requestedWorkSince();
  return since !== undefined && Date.parse(at) < Date.parse(since);
};

/**
 * What a change does before its transaction (a process, a book): a start on a matter reads its metadata and checks
 * whether the chosen worker or runtime can run; else whether the runtime it names answers.
 */
async function prepareAgentChange(
  agentService: AgentService,
  ask: ReturnType<typeof asksFor>["asks"][number]
): Promise<ChangeFacts> {
  if (isBeforeRestart(ask.spoke)) {
    return {};
  }
  const c = AgentChange.safeParse(ask.agentChange);
  if (!(c.success && ["start", "hand_over"].includes(c.data.action))) {
    return {};
  }
  if (c.data.action === "hand_over") {
    const { matter, runtime, steps } = c.data;
    const matterOf =
      steps !== undefined &&
      steps.length > 0 &&
      (matter === undefined || matter === "")
        ? await readMatterId()
        : undefined;
    return {
      blocked:
        runtime !== undefined && runtime !== ""
          ? await runtimeFor(agentService, runtime)?.block()
          : undefined,
      matter:
        steps !== undefined && steps.length > 0
          ? (matter ?? matterOf?.(steps))
          : undefined,
    };
  }
  // Only a start of Ask Life answers before its worker's first turn, so only there is what can't run refused up front.
  const isHandedOn = typeof ask.entry === "number";
  const startedBy =
    typeof ask.startedBy === "string" ? ask.startedBy : undefined;
  const { matter } = c.data;
  if (matter !== undefined && matter !== "") {
    const matterStaffing = await readMatterStaffing(c.data.steps ?? [], matter);
    const holder = holderOfMatter(agentService.db, matter);
    const choice =
      holder !== null
        ? undefined
        : matterChoiceOf(agentService.db, matter, {
            excludeAgent: startedBy,
            ownerPick: c.data.agent,
            projects: matterStaffing.projects,
            scope: matterStaffing.scope,
          });
    const targetAgent =
      holder ?? (choice?.kind === "existing" ? choice.agent.id : undefined);
    const newRuntime = choice?.kind === "new" ? choice.runtime : undefined;
    return {
      cannotRun: isHandedOn
        ? await cannotRunOf(agentService, targetAgent, newRuntime)
        : undefined,
      matterStaffing,
      taker: choice?.kind === "existing" ? choice.agent.id : undefined,
    };
  }
  let repeat: string | undefined;
  if (isHandedOn) {
    repeat =
      c.data.project === undefined
        ? activeAgentIdForBrief(agentService.db, ask.quote, startedBy)
        : activeProjectOwnerOf(agentService.db, c.data.project);
  }
  return {
    blocked: await startBlockOf(agentService, {
      ...c.data,
      scope:
        c.data.project === undefined ? [] : readScopeOfProject(c.data.project),
    }),
    cannotRun:
      repeat === undefined
        ? undefined
        : await cannotRunOf(agentService, repeat),
  };
}

/** The matter a re-point would move its agent's assignment off, read before it applies; else undefined. */
function leftMatterOf(agentService: AgentService, change: unknown) {
  const c = AgentChange.safeParse(change);
  if (
    !(
      c.success &&
      c.data.action === "re_point" &&
      c.data.agent !== undefined &&
      c.data.agent !== ""
    )
  ) {
    return undefined;
  }
  const prev = currentAssignmentOf(
    agentService.db,
    c.data.agent,
    true
  )?.matter_id;
  return prev !== null && prev !== c.data.matter ? prev : undefined;
}

/** What the agent service does with one ask: why it is refused (spoken, stale, or the change refused), else the change applied. */
function applyAsk(
  agentService: AgentService,
  ask: ReturnType<typeof asksFor>["asks"][number],
  facts: ChangeFacts
):
  | { agent?: string; error: string; failed?: unknown }
  | { agent?: string; id: string } {
  const parsed = AgentChange.safeParse(ask.agentChange);
  if (!parsed.success) {
    return { error: "only a change from `change_registered_agent` is applied" };
  }
  if (
    parsed.data.action !== "stop" &&
    (isBeforeRestart(ask.spoke) ||
      clock().getTime() - Date.parse(ask.at) > STALE_AFTER)
  ) {
    return {
      agent: parsed.data.agent,
      error: isBeforeRestart(ask.spoke)
        ? "asked before requests-only mode started"
        : "asked over 10 minutes before the agent service read it",
    };
  }
  // Its own savepoint: a change that throws leaves nothing half written, only its error row.
  try {
    return {
      agent: parsed.data.agent,
      ...runAgentServiceTransaction(agentService.db, () =>
        apply(agentService, ask, parsed.data, facts)
      ),
    };
  } catch (e) {
    return {
      agent: parsed.data.agent,
      error: e instanceof Error ? e.message : String(e),
      failed: e,
    };
  }
}

const finishAppliedAsk = async (
  agentService: AgentService,
  ask: ReturnType<typeof asksFor>["asks"][number],
  r: Record<string, unknown> & {
    error?: string;
    failed?: unknown;
    id?: string;
    left?: string;
  }
): Promise<void> => {
  if (r.left !== undefined && r.left !== "") {
    clearWatchOf(r.left);
  }
  const { error: refusal, failed, left: _left, ...done } = r;
  const why =
    refusal !== undefined && refusal !== "" ? { refused: "refused" } : {};
  log("agent-service.change", {
    ask: ask.id,
    ...done,
    ...(failed !== undefined && failed !== null ? errorOf(failed) : why),
  });
  if (
    !(
      typeof r.id === "string" &&
      typeof ask.agentChange === "object" &&
      ask.agentChange !== null &&
      "action" in ask.agentChange &&
      ask.agentChange.action === "stop"
    )
  ) {
    return;
  }
  await stopAndSettleOpenTurn(agentService, r.id, {
    ok: false,
    why: "he stopped its agent",
  });
  await withdrawOpenRequests(
    agentService.db,
    { agent_id: r.id },
    "he stopped its agent"
  ).catch((e: unknown) =>
    log("agent-service.change", {
      ask: ask.id,
      ...errorOf(e),
      what: "withdraw",
    })
  );
};

const applyOneAgentAsk = async (
  agentService: AgentService,
  ask: ReturnType<typeof asksFor>["asks"][number]
): Promise<void> => {
  const { db } = agentService;
  const facts = await prepareAgentChange(agentService, ask);
  const r = db.transaction(() => {
    if (agentChangeOf(db, ask.id)) {
      return undefined;
    }
    const left = leftMatterOf(agentService, ask.agentChange);
    const done = applyAsk(agentService, ask, facts);
    const agent = "id" in done ? done.id : (done.agent ?? null);
    recordAgentChange(db, {
      agentId: agent,
      appliedAt: now(),
      ask: ask.id,
      error: "error" in done ? done.error : undefined,
    });
    return { ...done, agent, left: "id" in done ? left : undefined };
  })();
  if (r) {
    await finishAppliedAsk(agentService, ask, r);
  }
};

/**
 * Applies his new asks of the agent service, each once: a change and its row (`agent_change`) are written in one transaction,
 * so a restart neither applies one twice nor skips one. A stopped agent's open request is withdrawn after.
 */
export async function applyAgentChanges(agentService: AgentService) {
  const { db } = agentService;
  const page = asksFor(AGENT_SERVICE_ID, readCursor(db, CURSOR) ?? undefined);
  for (const ask of page.asks) {
    await applyOneAgentAsk(agentService, ask);
  }
  saveCursor(db, CURSOR, page.cursor);
}
