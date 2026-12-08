import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { DESK_AGENT } from "../../core/names";
import {
  agentChangeOf,
  agentOf,
  currentAssignmentOf,
  holderOf,
  isFull,
  readCursor,
  runtimeOf,
  standingAgents,
} from "../../desk-store/desk-read";
import type { MatterOfRefs } from "../../desk-store/move-read";
import { asksFor } from "../../host/asks";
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
import { continueOnMac } from "../continue-on-mac";
import { ownAssignmentOf, standingAgentOf } from "../role-agents";
import { startBlockOf } from "../runtime-fallback";
import {
  closeAssignmentRow,
  type Desk,
  parkAgentMatterWork,
  saveCursor,
  unparkAgentMatterWork,
} from "../store/desk-writes";
import {
  openAssignment,
  register,
  withdrawOpenDecisions,
  writeSubject,
} from "./agent-actions";
import { applyHandOver, type HandOverFacts } from "./agent-moves";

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

/** Why a change names conflicting subjects: at most one of a matter (`steps`), legacy `project`, or `role`. */
const subjectCountRefusal = (c: AgentChange) =>
  [c.steps, c.project, c.role].filter(Boolean).length <= 1
    ? null
    : "name at most one subject: a matter (`step`), or none for a runtime profile";

/** Why a subject is refused: conflicting subjects; fixed-role re-point; duplicate Personal role; matter held by another active agent. */
function subjectRefusal(desk: Desk, c: AgentChange, self?: string) {
  const role = self ? (agentOf(desk.db, self)?.role ?? null) : null;
  if (hasFixedSubject(role)) {
    return `the ${role} agent takes no other subject`;
  }
  const counted = subjectCountRefusal(c);
  if (counted) {
    return counted;
  }
  if (c.role === "personal") {
    const other = standingAgentOf(desk.db, "personal");
    return other && other.id !== self
      ? `the Personal agent is ${other.id} (${other.status})`
      : null;
  }
  const holder = holderOf(desk.db, c.steps ?? [], c.matter);
  return holder && holder !== self
    ? `that matter is already held by ${holder}`
    : null;
}

/**
 * Starts on his words (`brief`). On a matter: binds `matter_id` + `matter_work` on the capable registered agent
 * (`taker`, selected by step needs or his explicit pick); an agent already holding it answers. Otherwise: registers a
 * new runtime-profile registered agent (`project: null`), leaving existing stopped project agents stopped.
 */
export function start(
  desk: Desk,
  c: AgentChange,
  brief: string,
  { blocked, taker }: { blocked?: string; taker?: string } = {}
): { error: string } | { id: string } {
  const counted = subjectCountRefusal(c);
  if (counted) {
    return { error: counted };
  }
  if (c.matter || c.steps) {
    const holder = holderOf(desk.db, c.steps ?? [], c.matter);
    if (holder) {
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
      steps: c.matter ? undefined : c.steps,
    });
    replaceStoppedOnMatter(desk, c, taker);
    return { id: taker };
  }
  const refused = subjectRefusal(desk, c);
  const runtime = runtimeOf(c);
  const repeat = desk.db
    .query<{ id: string }, [string, string | null]>(
      "select id from agent where status = 'active' and brief = ?1 and (?2 is null or role = ?2) limit 1"
    )
    .get(brief, c.role ?? null)?.id;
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
  if (refused) {
    return { error: refused };
  }
  const id = register(desk, {
    brief,
    effort: c.effort,
    folder: c.folder,
    model: c.model,
    name: c.name,
    role: c.role,
    runtime,
  });
  return { id };
}

/**
 * Closes stopped assignments on the same matter (`matter_id`, or legacy `anchor` when `matter_id` is absent) when he
 * starts a matter on `id`. Never touches stopped project agents' own assignments.
 */
function replaceStoppedOnMatter(desk: Desk, c: AgentChange, id: string) {
  const refs = [...(c.matter ? [c.matter] : []), ...(c.steps ?? [])];
  if (refs.length === 0) {
    return;
  }
  for (const { id: old } of desk.db
    .query<{ id: string }, [string]>(
      `select distinct s.id from assignment s join agent a on a.id = s.agent_id
        left join anchor n on n.assignment_id = s.id
        where a.status = 'stopped' and s.closed_at is null
          and (s.matter_id in (select value from json_each(?1)) or n.step in (select value from json_each(?1)))`
    )
    .all(JSON.stringify(refs))) {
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

/**
 * His re-point of agent `id`: on a matter, the assignment it works on is anchored there; on a project or as the Personal
 * agent, the agent's own subject changes and its matters' assignments keep their anchors, and an agent that had none of
 * its own (a matter's agent until now) gets one, so it stands when the fold moves its matters away.
 */
function rePoint(desk: Desk, id: string, c: AgentChange) {
  const { db } = desk;
  if (c.matter || c.steps) {
    writeSubject(desk, id, currentAssignmentOf(db, id)?.id ?? "", c);
    return;
  }
  writeSubject(desk, id, "", c);
  if (!ownAssignmentOf(db, id)) {
    openAssignment(desk, id, { openedBy: "owner" });
  }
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
      return start(desk, c, brief, facts);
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
      refused = refusal(["active", "stopped"]) ?? subjectRefusal(desk, c, id);
      if (!refused) {
        rePoint(desk, id, c);
        if (agentOf(db, id)?.status === "active") {
          due("its subject changed");
        }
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
      needsCoding: Boolean(shown(v)?.repos.length),
      ownerPick,
    })?.id;
  };
}

/** The open matter some refs find (`prefer` taking a tie), the book read once. */
async function readMatterIdOf(): Promise<MatterOfRefs> {
  const find = matterFinderOf(
    (await readMatterBook(await readPeople(), dayNow())).filter(
      isAwaitingHisWord
    )
  );
  return (refs, prefer) => find(refs, prefer)?.id;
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
    const matterOf = steps ? await readMatterIdOf() : undefined;
    return {
      blocked: runtime ? await desk.runtimes[runtime]?.block() : undefined,
      matter: steps ? (matter ?? matterOf?.(steps)) : undefined,
      matterOf,
    };
  }
  if (c.data.matter || c.data.steps) {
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
    // One the connector took before the Personal agent was named by its role: never applied, his to ask again.
    const isOldForm =
      typeof ask.agentChange === "object" &&
      ask.agentChange !== null &&
      "personal" in ask.agentChange;
    return {
      error: isOldForm
        ? 'asked in an old form: ask again with role "personal"'
        : "only a change from `change_registered_agent` is applied",
    };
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
      const done = applyAsk(desk, ask, facts);
      const agent = "id" in done ? done.id : (done.agent ?? null);
      db.run(
        "insert into agent_change (ask, agent_id, error, applied_at) values (?, ?, ?, ?)",
        [ask.id, agent, "error" in done ? done.error : null, now()]
      );
      return { ...done, agent };
    })();
    if (!r) {
      continue;
    }
    // A refusal is logged by its class: its sentence can quote a runtime's output.
    // A refusal by its class (its sentence can quote a runtime's output); a change that threw is an error, by `errorOf`.
    const {
      error: refusal,
      failed,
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
