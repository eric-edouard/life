import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import { shortMatterTitleOf } from "../../agent-service-reads/agent-label";
import {
  activeAgentIdForBrief,
  lastActiveWorkerOnMatter,
  openAssignmentsOfStoppedAgents,
} from "../../agent-service-reads/agent-reads";
import {
  activeProjectOwnerOf,
  agentChangeOf,
  agentOf,
  currentAssignmentOf,
  isFull,
  MAX_ACTIVE,
  openAssignmentsOf,
  openAssignmentOfMatter,
  ownAssignmentOf,
  readCursor,
  runtimeOf,
  selectionOf,
  standingAgents,
} from "../../agent-service-reads/agent-service-read";
import {
  holderOfMatter,
  unfinishedMoves,
} from "../../agent-service-reads/move-read";
import { ASSIGNMENT_RESUMED } from "../../agent-service-reads/wake-policy";
import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { selectionKeyOf } from "../../core/model-selection";
import { requestedWorkSince, settings } from "../../core/settings";
import { asksFor } from "../../host/acts/asks";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import {
  readScopeOfMatter,
  scopeOf,
  scopeRecipientsOf,
  scopeRefusalOf,
  scopeSelectionOf,
} from "../../memory/matters/matter-scope";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { START_HELD_REF_PREFIX } from "../../records/ledger-entry";
import { AgentChange, hasFixedSubject } from "../../records/registered-agent";
import { presentPrePromptRefusal } from "../../wire/main-session-wire";
import {
  refusedSinceOf,
  tellMoveNotDone,
} from "../agent-turns/cannot-run-notices";
import { stopAndSettleOpenTurn } from "../agent-turns/recover-agent-turns";
import {
  clearWatchOf,
  focusMatter,
  openAssignment,
  register,
  tellAssignment,
  writeSubject,
} from "../assignments/assignment-writes";
import { readWorkerBrief, standingAgentOf } from "../assignments/role-agents";
import { withdrawOpenRequests } from "../owner-requests/owner-request-asks";
import {
  blockOf,
  NO_AGENT_CHOICE,
  runtimeFor,
  runtimeRefusalOf,
  startBlockOf,
} from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  queue,
  runAgentServiceTransaction,
  saveCursor,
} from "../store/agent-service-writes";
import type { RuntimeSeenKey } from "../store/agent-session-writes";
import {
  clearQuietLine,
  insertAgent,
  readActiveDefaultWorkersNotOnRuntime,
  readRoleRuntimeSeen,
  recordAgentChange,
  resumeAgent,
  stopAgent,
  updateAgentProfile,
  upsertRoleRuntimeSeen,
} from "../store/agent-session-writes";
import type { ReassignmentOrRuntimeSwitchFacts } from "./agent-moves";
import { recordReassignmentOrRuntimeSwitch } from "./agent-moves";

// His word about his registered agents (`change_registered_agent`): each is an ask of the agent service (`AGENT_SERVICE_ID`) in the
// ledger, read here every tick from the agent service's own cursor and applied once, in code. What was done, or why not, is the
// ask's `agent_change` row, which the connector waits for. Life-side facts (his subject's matter or project) were
// checked before the ask was written; the agent service's own (which agent, its status, the runtime, the folder) are checked here.

const CURSOR = "asks";
/** An ask older than this when first read is refused, not applied late (the agent service was off or stopped meanwhile); a stop applies at any age. */
const STALE_AFTER = 10 * MIN;

/** Matter metadata read before a start transaction so worker selection runs synchronously inside the transaction. */
interface MatterStaffing {
  name?: string;
  projects: readonly string[];
  scope: readonly string[];
}

/** What a change reads before its transaction: a start's matter metadata and a move's facts. */
type ChangeFacts = ReassignmentOrRuntimeSwitchFacts & {
  cannotRun?: CannotRun;
  matterStaffing?: MatterStaffing;
  taker?: string;
};

/** Why a start of his from Ask Life would not run now: read live, for the agent it would go to (none: one to register). */
interface CannotRun {
  agent: string | undefined;
  why: string;
}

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

function matterChoiceOf(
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
  const runtime = runtimeOf(c);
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
  // Reserved internal agents (`reminders`, `peers`, `host_update`) are never steered by `change_registered_agent`.
  const role = agentOf(db, id)?.role;
  if (
    role === "reminders" ||
    role === "peers" ||
    role === "plugin_chat" ||
    role === "host_update"
  ) {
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
    default:
      // rename, change_model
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
    blocked: await startBlockOf(agentService, c.data),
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
    return;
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
    return { agent: parsed.data.agent, error: (e as Error).message, failed: e };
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
      (ask.agentChange as AgentChange).action === "stop"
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
      return;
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
  const done = db.transaction(() => {
    upsertRoleRuntimeSeen(db, role, wantKey, now());
    return switchTo === undefined
      ? null
      : switchBySetting(agentService, role, switchTo, blocked);
  })();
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
