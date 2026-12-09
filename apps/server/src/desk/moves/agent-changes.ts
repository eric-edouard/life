import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { type AgentRole, DESK_AGENT } from "../../core/names";
import { lastActiveWorkerOnMatter } from "../../desk-store/agent-reads";
import {
  agentChangeOf,
  agentOf,
  currentAssignmentOf,
  isFull,
  openAssignmentOfMatter,
  readCursor,
  runtimeOf,
  standingAgents,
} from "../../desk-store/desk-read";
import { holderOfMatter } from "../../desk-store/move-read";
import { asksFor, ask as recordAsk } from "../../host/asks";
import { selectWorkerOf } from "../../memory/matters/held-matters";
import {
  isAwaitingHisWord,
  matterFinderOf,
} from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { projectOf } from "../../memory/situation-parts";
import { readPeople } from "../../memory/who";
import { dayNow } from "../../memory/zones";
import { AgentChange, hasFixedSubject } from "../../records/registered-agent";
import { stopAndSettleOpenTurn } from "../agent-turns/recover-agent-turns";
import {
  openAssignment,
  register,
  writeMatterWatch,
  writeSubject,
} from "../assignments/assignment-writes";
import { standingAgentOf } from "../assignments/role-agents";
import { withdrawOpenDecisions } from "../decisions/decision-asks";
import { startBlockOf } from "../runtimes/runtime-fallback";
import {
  closeAssignmentRow,
  type Desk,
  parkAgentMatterWork,
  saveCursor,
  unparkAgentMatterWork,
} from "../store/desk-writes";
import { applyHandOver, type HandOverFacts } from "./agent-moves";
import { continueOnMac } from "./continue-on-mac";

// His word about his registered agents (`change_registered_agent`): each is an ask of the desk (`DESK_AGENT`) in the
// ledger, read here every tick from the desk's own cursor and applied once, in code. What was done, or why not, is the
// ask's `agent_change` row, which the connector waits for. Life-side facts (his subject's matter or project) were
// checked before the ask was written; the desk's own (which agent, its status, the runtime, the folder) are checked here.

const CURSOR = "asks";
/** An ask older than this when first read is refused, not applied late (the desk was off or stopped meanwhile); a stop applies at any age. */
const STALE_AFTER = 10 * MIN;

/** What a change reads before its transaction: a start's taker, a move's facts, and a continue on his Mac done (`continueOnMac`). */
type ChangeFacts = HandOverFacts & {
  continued?: { error: string } | { id: string };
  taker?: string;
};

const now = () => clock().toISOString();

/** Why a change to `id` is refused, from its status; null when it may go ahead. */
function statusRefusal(desk: Desk, id: string | undefined, allowed: string[]) {
  const a = id ? agentOf(desk.db, id) : null;
  if (!a) {
    return `no registered agent ${id ?? "named"}`;
  }
  return allowed.includes(a.status) ? null : `${a.id} is ${a.status}`;
}

/** Why a resume is refused: not stopped, or the desk at its cap (a resume then would hide another agent's work from the clock, `openAssignments`). */
const resumeRefusal = (desk: Desk, id: string | undefined) =>
  statusRefusal(desk, id, ["stopped"]) ??
  (isFull(desk.db) ? "the desk keeps 50 agents active at most" : null);

/** Why re-pointing agent `self` is refused: a fixed role, no matter named, or the matter held by another active agent. */
function rePointRefusal(desk: Desk, c: AgentChange, self: string) {
  const role = agentOf(desk.db, self)?.role ?? null;
  if (hasFixedSubject(role)) {
    return `the ${role} agent takes no other subject`;
  }
  if (!c.matter) {
    return "name a matter (`step`)";
  }
  const holder = holderOfMatter(desk.db, c.matter);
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
  desk: Desk,
  c: AgentChange,
  brief: string,
  {
    askId,
    blocked,
    taker,
  }: { askId?: string; blocked?: string; taker?: string } = {}
): { error: string } | { id: string } {
  if (c.matter) {
    const holder = holderOfMatter(desk.db, c.matter);
    if (holder) {
      const open = openAssignmentOfMatter(desk.db, c.matter);
      if (
        open &&
        open.agent_id === holder &&
        askId &&
        brief &&
        brief !== open.said
      ) {
        recordAsk(
          {
            at: clock().toISOString(),
            quote: brief,
            ref: `start-held:${askId}`,
          },
          { agent: DESK_AGENT, confidence: "high", to: open.id },
          "connector",
          "asked on a held matter"
        );
      }
      return { id: holder };
    }
    if (!taker) {
      return {
        error: "no agent takes this matter: start a registered agent first",
      };
    }
    openAssignment(desk, taker, {
      matter: c.matter,
      openedBy: "owner",
      said: brief,
    });
    replaceStoppedOnMatter(desk, c.matter, taker);
    return { id: taker };
  }
  const runtime = runtimeOf(c);
  const repeat = desk.db
    .query<{ id: string }, [string]>(
      "select id from agent where status = 'active' and brief = ? limit 1"
    )
    .get(brief)?.id;
  if (repeat) {
    return { id: repeat };
  }
  if (!desk.runtimes[runtime]) {
    return {
      error: `name a runtime: ${Object.keys(desk.runtimes).join(", ")}`,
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
  const id = register(desk, {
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
function replaceStoppedOnMatter(desk: Desk, matter: string, id: string) {
  for (const { id: old } of desk.db
    .query<{ id: string }, [string]>(
      "select s.id from assignment s join agent a on a.id = s.agent_id where a.status = 'stopped' and s.closed_at is null and s.matter_id = ?"
    )
    .all(matter)) {
    closeAssignmentRow(desk.db, old, {
      outcome: `replaced by ${id}`,
      replaced: true,
    });
  }
}

/** His rename or model change: the agent's columns it sets. */
const writeColumns = ({ db }: Desk, id: string, c: AgentChange) =>
  c.action === "rename"
    ? db.run("update agent set name = ? where id = ?", [c.name ?? null, id])
    : db.run("update agent set model = ?, effort = ? where id = ?", [
        c.model ?? null,
        c.effort ?? null,
        id,
      ]);

/** His re-point of agent `id` onto `matter`: the assignment it works on is bound there, its quiet line (the old subject's `doing`) cleared; whether the agent is active. */
function rePoint(desk: Desk, id: string, matter: string) {
  const assignment = currentAssignmentOf(desk.db, id)?.id ?? "";
  writeSubject(desk, id, assignment, matter);
  desk.db.run("delete from quiet_line where assignment_id = ?", [assignment]);
  return agentOf(desk.db, id)?.status === "active";
}

/** Applies one change (his ask `ask`) in the store; what it touched, or why not. */
function apply(
  desk: Desk,
  ask: string,
  c: AgentChange,
  brief: string,
  facts: ChangeFacts
): { error: string } | { id: string } {
  const { db } = desk;
  const id = c.agent ?? "";
  const refusal = (allowed: string[]) => statusRefusal(desk, c.agent, allowed);
  /** The agent active again, the assignment it works on due now. */
  const due = (reason: string) => {
    db.run(
      "update agent set status = 'active', stopped_at = null where id = ?",
      [id]
    );
    db.run(
      "update assignment set wait_until = ?, wait_reason = ?, wait_is_default = 0 where id = ?",
      [now(), reason, currentAssignmentOf(db, id)?.id ?? ""]
    );
  };
  let refused: string | null;
  switch (c.action) {
    case "start":
      return startOnHisWords(desk, c, brief, { ...facts, askId: ask });
    case "hand_over":
      return applyHandOver(desk, ask, c, facts);
    case "continue_on_mac":
      // Opened, or refused, before this transaction (`changeFactsOf`).
      return facts.continued ?? { error: "not opened" };
    case "stop":
      refused = refusal(["active"]);
      if (!refused) {
        db.run(
          "update agent set status = 'stopped', stopped_at = ? where id = ?",
          [now(), id]
        );
        parkAgentMatterWork(db, id);
      }
      break;
    case "resume":
      refused = resumeRefusal(desk, c.agent);
      if (!refused) {
        unparkAgentMatterWork(db, id);
        due("resumed");
      }
      break;
    case "re_point":
      refused = refusal(["active", "stopped"]) ?? rePointRefusal(desk, c, id);
      if (!refused && c.matter && rePoint(desk, id, c.matter)) {
        due("its subject changed");
      }
      break;
    default:
      // rename, change_model
      refused =
        refusal(["active", "stopped"]) ??
        (c.action === "rename" && !c.name ? "give its `name`" : null);
      if (!refused) {
        writeColumns(desk, id, c);
      }
      break;
  }
  return refused ? { error: refused } : { id };
}

/** Selects the active registered agent profile for a matter by step needs (owner's explicit pick wins). */
async function readTakerOf(db: Desk["db"]) {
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
async function changeFactsOf(
  desk: Desk,
  ask: ReturnType<typeof asksFor>["asks"][number]
): Promise<ChangeFacts> {
  const c = AgentChange.safeParse(ask.agentChange);
  if (
    c.success &&
    c.data.action === "continue_on_mac" &&
    !agentChangeOf(desk.db, ask.id) &&
    clock().getTime() - Date.parse(ask.at) <= STALE_AFTER
  ) {
    return { continued: await continueOnMac(desk, c.data.agent) };
  }
  if (!(c.success && ["start", "hand_over"].includes(c.data.action))) {
    return {};
  }
  if (c.data.action === "hand_over") {
    const { matter, runtime, steps } = c.data;
    const matterOf = steps && !matter ? await readMatterIdOf() : undefined;
    return {
      blocked: runtime ? await desk.runtimes[runtime]?.block() : undefined,
      matter: steps ? (matter ?? matterOf?.(steps)) : undefined,
    };
  }
  if (c.data.matter) {
    return {
      taker: (await readTakerOf(desk.db))(
        c.data.steps ?? [],
        c.data.matter,
        c.data.agent
      ),
    };
  }
  return { blocked: await startBlockOf(desk, runtimeOf(c.data)) };
}

/** The matter a re-point would move its agent's assignment off, read before it applies; else undefined. */
function leftMatterOf(desk: Desk, change: unknown) {
  const c = AgentChange.safeParse(change);
  if (!(c.success && c.data.action === "re_point" && c.data.agent)) {
    return;
  }
  const prev = currentAssignmentOf(desk.db, c.data.agent)?.matter_id;
  return prev && prev !== c.data.matter ? prev : undefined;
}

/** What the desk does with one ask: why it is refused (spoken, stale, or the change refused), else the change applied. */
function applyAsk(
  desk: Desk,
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
      error: "asked over 10 minutes before the desk read it",
    };
  }
  // Its own savepoint: a change that throws leaves nothing half written, only its error row.
  try {
    return {
      agent: parsed.data.agent,
      ...desk.db.transaction(() =>
        apply(desk, ask.id, parsed.data, ask.quote, facts)
      )(),
    };
  } catch (e) {
    return { agent: parsed.data.agent, error: (e as Error).message, failed: e };
  }
}

/**
 * Applies his new asks of the desk, each once: a change and its row (`agent_change`) are written in one transaction,
 * so a restart neither applies one twice nor skips one. A stopped agent's open decision is withdrawn after.
 */
export async function applyAgentChanges(desk: Desk) {
  const { db } = desk;
  const page = asksFor(DESK_AGENT, readCursor(db, CURSOR) ?? undefined);
  for (const ask of page.asks) {
    // biome-ignore lint/performance/noAwaitInLoops: his asks apply in the order he gave them
    const facts = await changeFactsOf(desk, ask);
    const r = db.transaction(() => {
      if (agentChangeOf(db, ask.id)) {
        return null;
      }
      const left = leftMatterOf(desk, ask.agentChange);
      const done = applyAsk(desk, ask, facts);
      const agent = "id" in done ? done.id : (done.agent ?? null);
      db.run(
        "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
        [ask.id, agent, "error" in done ? done.error : null, now()]
      );
      return { ...done, agent, left: "id" in done ? left : undefined };
    })();
    if (!r) {
      continue;
    }
    // A re-point's previous matter keeps no watch once committed: its worker set it, and works it no more.
    if (r.left) {
      writeMatterWatch({ matter_id: r.left }, null, clock());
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
      await stopAndSettleOpenTurn(desk, r.id, {
        ok: false,
        why: "he stopped its agent",
      });
      await withdrawOpenDecisions(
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
 * 2026, #2668): once it changes from what the desk last saw (`role_runtime_seen`), its standing agent is switched to it
 * as by his `hand_over` (one move, `setting:<role>:<runtime>:<at>`, its refusal kept), so a switch of his own away from
 * the setting is never undone. First seen, it is only recorded; on the runtime already, a fallback to it is kept.
 */
export async function followRuntimeSettings(desk: Desk) {
  const { db } = desk;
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
    // biome-ignore lint/performance/noAwaitInLoops: two roles, a runtime's block asked only on a change
    const blocked = isSwitch ? await desk.runtimes[want]?.block() : undefined;
    const done = db.transaction(() => {
      db.run(
        "insert or replace into role_runtime_seen (role, runtime, seen_at) values (?, ?, ?)",
        [role, want, now()]
      );
      if (!(a && isSwitch)) {
        // The setting now names the runtime it fell back to: it stays there.
        if (a) {
          db.run("delete from runtime_fallback where agent_id = ?", [a.id]);
        }
        return null;
      }
      const ask = `setting:${role}:${want}:${now()}`;
      const r = applyHandOver(
        desk,
        ask,
        { action: "hand_over", agent: a.id, runtime: want },
        { blocked }
      );
      db.run(
        "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
        [ask, a.id, "error" in r ? r.error : null, now()]
      );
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
