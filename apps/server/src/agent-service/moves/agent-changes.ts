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
  openAssignmentOfMatter,
  readCursor,
  runtimeOf,
  standingAgents,
} from "../../agent-service-reads/agent-service-read";
import { holderOfMatter } from "../../agent-service-reads/move-read";
import type { AgentRole } from "../../core/agent-role";
import { clock, MIN } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { asksFor } from "../../host/owner-requests/asks";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { projectOf } from "../../memory/pages/situation-parts";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import { AgentChange, hasFixedSubject } from "../../records/registered-agent";
import { stopAndSettleOpenTurn } from "../agent-turns/recover-agent-turns";
import {
  clearWatchOf,
  openAssignment,
  register,
  tellAssignment,
  writeSubject,
} from "../assignments/assignment-writes";
import { standingAgentOf } from "../assignments/role-agents";
import { withdrawOpenRequests } from "../owner-requests/owner-request-asks";
import { runtimeFor, startBlockOf } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  runAgentServiceTransaction,
  saveCursor,
} from "../store/agent-service-writes";
import {
  clearQuietLine,
  clearRuntimeFallback,
  recordAgentChange,
  resumeAgent,
  stopAgent,
  updateAgentProfile,
  upsertRoleRuntimeSeen,
} from "../store/agent-session-writes";
import type { ReassignmentOrRuntimeSwitchFacts } from "./agent-moves";
import { recordReassignmentOrRuntimeSwitch } from "./agent-moves";
import { continueOnMac } from "./continue-on-mac";

// His word about his registered agents (`change_registered_agent`): each is an ask of the agent service (`AGENT_SERVICE_ID`) in the
// ledger, read here every tick from the agent service's own cursor and applied once, in code. What was done, or why not, is the
// ask's `agent_change` row, which the connector waits for. Life-side facts (his subject's matter or project) were
// checked before the ask was written; the agent service's own (which agent, its status, the runtime, the folder) are checked here.

const CURSOR = "asks";
/** An ask older than this when first read is refused, not applied late (the agent service was off or stopped meanwhile); a stop applies at any age. */
const STALE_AFTER = 10 * MIN;

/** What a change reads before its transaction: a start's taker, a move's facts, and a continue on his Mac done (`continueOnMac`). */
type ChangeFacts = ReassignmentOrRuntimeSwitchFacts & {
  continued?: { error: string } | { id: string };
  taker?: string;
};

const now = () => clock().toISOString();

/** Why a change to `id` is refused, from its status; null when it may go ahead. */
function statusRefusal(
  agentService: AgentService,
  id: string | undefined,
  allowed: string[]
) {
  const a = id ? agentOf(agentService.db, id) : null;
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
  if (!c.matter) {
    return "name a matter (`step`)";
  }
  const holder = holderOfMatter(agentService.db, c.matter);
  return holder && holder !== self
    ? `that matter is already held by ${holder}`
    : null;
}

/**
 * Starts on his words (`brief`). On a matter: binds `matter_id` + `matter_work` on the capable registered agent
 * (`taker`, selected by step needs or his explicit pick); an agent already holding it answers. Otherwise: registers a
 * new worker, leaving existing stopped agents stopped.
 */
export function startOnHisWords(
  agentService: AgentService,
  c: AgentChange,
  brief: string,
  {
    askId,
    blocked,
    taker,
  }: { askId?: string; blocked?: string; taker?: string } = {}
): { error: string } | { id: string } {
  if (c.matter) {
    const holder = holderOfMatter(agentService.db, c.matter);
    if (holder) {
      const open = openAssignmentOfMatter(agentService.db, c.matter);
      if (
        open &&
        open.agent_id === holder &&
        askId &&
        brief &&
        brief !== open.said
      ) {
        tellAssignment(agentService, open.id, brief, {
          ref: `start-held:${askId}`,
        });
      }
      return { id: holder };
    }
    if (!taker) {
      return {
        error: "no agent takes this matter: start a registered agent first",
      };
    }
    openAssignment(agentService, taker, {
      matter: c.matter,
      openedBy: "owner",
      said: brief,
    });
    replaceStoppedOnMatter(agentService, c.matter, taker);
    return { id: taker };
  }
  const runtime = runtimeOf(c);
  const repeat = activeAgentIdForBrief(agentService.db, brief);
  if (repeat !== undefined && repeat !== "") {
    return { id: repeat };
  }
  if (!runtimeFor(agentService, runtime)) {
    return {
      error: `name a runtime: ${Object.keys(agentService.runtimes).join(", ")}`,
    };
  }
  if (c.folder && !(isAbsolute(c.folder) && existsSync(c.folder))) {
    return {
      error: "the folder its sessions start in must be absolute and exist",
    };
  }
  if (blocked) {
    return { error: `${runtime} does not answer: ${blocked}` };
  }
  const id = register(agentService, {
    brief,
    effort: c.effort,
    folder: c.folder,
    model: c.model,
    name: c.name,
    runtime,
  });
  return { id };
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
        effort: c.effort ?? null,
        model: c.model ?? null,
      });

/** His re-point of agent `id` onto `matter`: the assignment it works on is bound there, its quiet line (the old subject's `doing`) cleared; whether the agent is active. */
function rePoint(agentService: AgentService, id: string, matter: string) {
  const assignment = currentAssignmentOf(agentService.db, id)?.id ?? "";
  writeSubject(agentService, id, assignment, matter);
  clearQuietLine(agentService.db, assignment);
  return agentOf(agentService.db, id)?.status === "active";
}

/** Applies one change (his ask `ask`) in the store; what it touched, or why not. */
function apply(
  agentService: AgentService,
  ask: string,
  c: AgentChange,
  brief: string,
  facts: ChangeFacts
): { error: string } | { id: string } {
  const { db } = agentService;
  const id = c.agent ?? "";
  const refusal = (allowed: string[]) =>
    statusRefusal(agentService, c.agent, allowed);
  /** The agent active again, the assignment it works on due now. */
  const due = (reason: string, unpark = false) =>
    resumeAgent(db, id, reason, unpark);
  let refused: string | null;
  switch (c.action) {
    case "start":
      return startOnHisWords(agentService, c, brief, { ...facts, askId: ask });
    case "hand_over":
      return recordReassignmentOrRuntimeSwitch(agentService, ask, c, facts);
    case "continue_on_mac":
      // Opened, or refused, before this transaction (`prepareAgentChange`).
      return facts.continued ?? { error: "not opened" };
    case "stop":
      refused = refusal(["active"]);
      if (!refused) {
        stopAgent(db, id, now());
      }
      break;
    case "resume":
      refused = resumeRefusal(agentService, c.agent);
      if (!refused) {
        due("resumed", true);
      }
      break;
    case "re_point":
      refused =
        refusal(["active", "stopped"]) ?? rePointRefusal(agentService, c, id);
      if (!refused && c.matter && rePoint(agentService, id, c.matter)) {
        due("its subject changed");
      }
      break;
    default:
      // rename, change_model
      refused =
        refusal(["active", "stopped"]) ??
        (c.action === "rename" && !c.name ? "give its `name`" : null);
      if (!refused) {
        writeColumns(agentService, id, c);
      }
      break;
  }
  return refused ? { error: refused } : { id };
}

/** Selects the active registered agent profile for a matter by step needs (owner's explicit pick wins). */
async function readTakerOf(db: AgentService["db"]) {
  const people = await readPeople();
  const book = await readMatterBook(people, dayNow());
  const byId = new Map(book.map((v) => [v.id, v]));
  const find = matterFinderOf(book);
  const shown = projectOf(people.truth);
  const select = selectWorkerOf(standingAgents(db));
  return (refs: readonly string[], prefer?: string, ownerPick?: string) => {
    const v = (prefer ? byId.get(prefer) : undefined) ?? find(refs, prefer);
    if (!v) {
      return;
    }
    return select({
      lastWorker: lastActiveWorkerOnMatter(db, v.id),
      needsCoding: Boolean(shown(v)?.repos.length),
      ownerPick,
    })?.id;
  };
}

/** The open matter some refs find, the book read once. */
async function readMatterIdOf() {
  const find = matterFinderOf(
    (await readMatterBook(await readPeople(), dayNow())).filter(
      isAwaitingHisWord
    )
  );
  return (refs: readonly string[]) => find(refs)?.id;
}

/**
 * What a change does before its transaction (a process, a book): a start on a matter, the agent that takes it
 * (`readTakerOf`); else whether the runtime it names answers; a continue on his Mac, opened there (once: never for an
 * ask already applied or stale).
 */
async function prepareAgentChange(
  agentService: AgentService,
  ask: ReturnType<typeof asksFor>["asks"][number]
): Promise<ChangeFacts> {
  const c = AgentChange.safeParse(ask.agentChange);
  if (
    c.success &&
    c.data.action === "continue_on_mac" &&
    !agentChangeOf(agentService.db, ask.id) &&
    clock().getTime() - Date.parse(ask.at) <= STALE_AFTER
  ) {
    return { continued: await continueOnMac(agentService, c.data.agent) };
  }
  if (!(c.success && ["start", "hand_over"].includes(c.data.action))) {
    return {};
  }
  if (c.data.action === "hand_over") {
    const { matter, runtime, steps } = c.data;
    const matterOf = steps && !matter ? await readMatterIdOf() : undefined;
    return {
      blocked: runtime
        ? await runtimeFor(agentService, runtime)?.block()
        : undefined,
      matter: steps ? (matter ?? matterOf?.(steps)) : undefined,
    };
  }
  if (c.data.matter) {
    return {
      taker: (await readTakerOf(agentService.db))(
        c.data.steps ?? [],
        c.data.matter,
        c.data.agent
      ),
    };
  }
  return { blocked: await startBlockOf(agentService, c.data) };
}

/** The matter a re-point would move its agent's assignment off, read before it applies; else undefined. */
function leftMatterOf(agentService: AgentService, change: unknown) {
  const c = AgentChange.safeParse(change);
  if (!(c.success && c.data.action === "re_point" && c.data.agent)) {
    return;
  }
  const prev = currentAssignmentOf(agentService.db, c.data.agent)?.matter_id;
  return prev && prev !== c.data.matter ? prev : undefined;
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
    clock().getTime() - Date.parse(ask.at) > STALE_AFTER
  ) {
    return {
      agent: parsed.data.agent,
      error: "asked over 10 minutes before the agent service read it",
    };
  }
  // Its own savepoint: a change that throws leaves nothing half written, only its error row.
  try {
    return {
      agent: parsed.data.agent,
      ...runAgentServiceTransaction(agentService.db, () =>
        apply(agentService, ask.id, parsed.data, ask.quote, facts)
      ),
    };
  } catch (e) {
    return { agent: parsed.data.agent, error: (e as Error).message, failed: e };
  }
}

/**
 * Applies his new asks of the agent service, each once: a change and its row (`agent_change`) are written in one transaction,
 * so a restart neither applies one twice nor skips one. A stopped agent's open decision is withdrawn after.
 */
export async function applyAgentChanges(agentService: AgentService) {
  const { db } = agentService;
  const page = asksFor(AGENT_SERVICE_ID, readCursor(db, CURSOR) ?? undefined);
  for (const ask of page.asks) {
    // biome-ignore lint/performance/noAwaitInLoops: his asks apply in the order he gave them
    const facts = await prepareAgentChange(agentService, ask);
    const r = db.transaction(() => {
      if (agentChangeOf(db, ask.id)) {
        return null;
      }
      const left = leftMatterOf(agentService, ask.agentChange);
      const done = applyAsk(agentService, ask, facts);
      const agent = "id" in done ? done.id : (done.agent ?? null);
      recordAgentChange(db, {
        agentId: agent,
        appliedAt: now(),
        ask: ask.id,
        error: "error" in done ? done.error : null,
      });
      return { ...done, agent, left: "id" in done ? left : undefined };
    })();
    if (!r) {
      continue;
    }
    // A re-point's previous matter keeps no watch once committed: its worker set it, and works it no more.
    if (r.left) {
      clearWatchOf(r.left);
    }
    // A refusal is logged by its class: its sentence can quote a runtime's output.
    // A refusal by its class (its sentence can quote a runtime's output); a change that threw is an error, by `errorOf`.
    const {
      error: refusal,
      failed,
      left: _left,
      ...done
    } = r as typeof r & {
      error?: string;
      failed?: unknown;
    };
    const why = refusal ? { refused: "refused" } : {};
    log("desk.change", {
      ask: ask.id,
      ...done,
      ...(failed ? errorOf(failed) : why),
    });
    if ("id" in r && (ask.agentChange as AgentChange).action === "stop") {
      // His stop ends the turn under way too (his yes of 20 Nov 2026): its run is stopped, the turn closes `failed`.
      await stopAndSettleOpenTurn(agentService, r.id, {
        ok: false,
        why: "he stopped its agent",
      });
      await withdrawOpenRequests(
        db,
        { agent_id: r.id },
        "he stopped its agent"
      ).catch((e: Error) =>
        log("desk.change", {
          ask: ask.id,
          ...errorOf(e),
          what: "withdraw",
        })
      );
    }
  }
  saveCursor(db, CURSOR, page.cursor);
}

/**
 * His runtime setting for a standing role (`roleRuntimes`, else `defaultRuntime`: `runtimeOf`) followed (his word of 9 Dec
 * 2026, #2668): once it changes from what the agent service last saw (`role_runtime_seen`), its standing agent is switched to it
 * as by his `hand_over` (one move, `setting:<role>:<runtime>:<at>`, its refusal kept), so a switch of his own away from
 * the setting is never undone. First seen, it is only recorded; on the runtime already, a fallback to it is kept.
 */
export async function followRuntimeSettings(agentService: AgentService) {
  const { db } = agentService;
  for (const role of ["main", "caretaker"] as AgentRole[]) {
    const want = runtimeOf({ role });
    const seen = db
      .query<{ runtime: string }, [string]>(
        "select runtime from role_runtime_seen where role = ?"
      )
      .get(role)?.runtime;
    if (seen === want) {
      continue;
    }
    const a = seen ? standingAgentOf(db, role) : undefined;
    const isSwitch = a && a.runtime !== want;
    const blocked = isSwitch
      ? // biome-ignore lint/performance/noAwaitInLoops: two roles, a runtime's block asked only on a change
        await runtimeFor(agentService, want)?.block()
      : undefined;
    const done = db.transaction(() => {
      upsertRoleRuntimeSeen(db, role, want, now());
      if (!(a && isSwitch)) {
        // The setting now names the runtime it fell back to: it stays there.
        if (a) {
          clearRuntimeFallback(db, a.id);
        }
        return null;
      }
      const ask = `setting:${role}:${want}:${now()}`;
      const r = recordReassignmentOrRuntimeSwitch(
        agentService,
        ask,
        { action: "hand_over", agent: a.id, runtime: want },
        { blocked }
      );
      recordAgentChange(db, {
        agentId: a.id,
        appliedAt: now(),
        ask,
        error: "error" in r ? r.error : null,
      });
      return { ask, refused: "error" in r };
    })();
    if (done) {
      log("desk.change", {
        agent: a?.id,
        ask: done.ask,
        ...(done.refused ? { refused: "refused" } : {}),
      });
    }
  }
}
