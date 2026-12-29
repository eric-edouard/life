import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";

import {
  activeAgentIdForBrief,
  lastActiveWorkerOnMatter,
  openAssignmentsOfStoppedAgents,
} from "../../agent-service-reads/agent-reads";
import {
  agentChangeOf,
  agentOf,
  currentAssignmentOf,
  isFull,
  openAssignmentsOf,
  openAssignmentOfMatter,
  openTurn,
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
import {
  readScopeOfMatter,
  scopeRecipientsOf,
  scopeRefusalOf,
  scopeSelectionOf,
} from "../../memory/matters/matter-scope";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { agentForMatterOf } from "../../memory/needs-owner/matter-list";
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
import { isHoldingHisWords } from "../contracts/wake-rule";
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

/** What a change reads before its transaction: a start's taker and a move's facts. */
type ChangeFacts = ReassignmentOrRuntimeSwitchFacts & {
  cannotRun?: CannotRun;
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

/** Why a resume is refused: not stopped, or the agent service at its cap (a resume then would hide another agent's work from the clock, `openAssignments`). */
const resumeRefusal = (agentService: AgentService, id: string | undefined) =>
  statusRefusal(agentService, id, ["stopped"]) ??
  (isFull(agentService.db)
    ? "the agent service keeps 50 agents active at most"
    : null);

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

/** Whether `agent` has work before anything handed to it now: a turn running, or words of his it has not taken. */
const isBusy = (db: AgentService["db"], agent: string): boolean =>
  openTurn(db, agent) !== null ||
  openAssignmentsOf(db, agent).some((s) => isHoldingHisWords(db, s));

/**
 * Selects the active registered agent profile for a matter he starts, by step needs (his explicit pick wins). An order, never an
 * exclusion: one not refused lately, then a free one, then the oldest, so a matter some worker may take always finds one.
 * The matter's last worker keeps it, busy or not, unless it alone was refused lately.
 */
async function readTaker(db: AgentService["db"], excludeAgent?: string) {
  const people = await readPeople();
  const book = await readMatterBook(people, dayNow());
  const byId = new Map(book.map((v) => [v.id, v]));
  const find = matterFinderOf(book);
  const ranked = standingAgents(db)
    .filter((a) => excludeAgent === undefined || a.id !== excludeAgent)
    .map((a) => ({
      a,
      rank:
        (refusedSinceOf(db, a.id) === undefined ? 0 : 2) +
        (isBusy(db, a.id) ? 1 : 0),
    }))
    .toSorted((x, y) => x.rank - y.rank);
  const isPassedOver = (id: string | undefined) =>
    (ranked[0]?.rank ?? 0) < 2 &&
    (ranked.find(({ a }) => a.id === id)?.rank ?? 0) >= 2;
  const agentFor = agentForMatterOf(
    ranked.map(({ a }) => a),
    people.truth,
    (id) => {
      const last = lastActiveWorkerOnMatter(db, id);
      return last === excludeAgent || isPassedOver(last) ? undefined : last;
    }
  );
  return (refs: readonly string[], prefer?: string, ownerPick?: string) => {
    const v =
      (prefer !== undefined && prefer !== "" ? byId.get(prefer) : undefined) ??
      find(refs, prefer);
    return v !== undefined ? agentFor(v, ownerPick) : undefined;
  };
}

/** Why agent `id` can't run now (its AI, its folder), else undefined; with none, the AI of the worker to register on `matter`. */
async function cannotRunOf(
  agentService: AgentService,
  id: string | undefined,
  matter?: string
): Promise<CannotRun | undefined> {
  const a = id === undefined ? null : agentOf(agentService.db, id);
  const runtime =
    a?.runtime ??
    (matter === undefined
      ? undefined
      : scopeSelectionOf(readScopeOfMatter(matter))?.instanceId);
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
 * What a change does before its transaction (a process, a book): a start on a matter, the agent that takes it
 * (`readTaker`); else whether the runtime it names answers.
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
    const taker = (await readTaker(agentService.db, startedBy))(
      c.data.steps ?? [],
      matter,
      c.data.agent
    );
    return {
      cannotRun: isHandedOn
        ? await cannotRunOf(
            agentService,
            holderOfMatter(agentService.db, matter) ?? taker,
            matter
          )
        : undefined,
      taker,
    };
  }
  const repeat = isHandedOn
    ? activeAgentIdForBrief(agentService.db, ask.quote, startedBy)
    : undefined;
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
