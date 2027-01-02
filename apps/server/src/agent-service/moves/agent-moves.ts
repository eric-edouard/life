import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  currentAssignmentOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import {
  isFull,
  openAssignmentOfMatter,
} from "../../agent-service-reads/assignment-reads";
import type {
  MoveFailure,
  MoveRow,
  ParkedSession,
} from "../../agent-service-reads/move-read";
import {
  firstMoveTurnStartOf,
  isWaitingSwitch,
  MOVE_REASONS,
  moveLatestTurnOf,
  parkedSessionOf,
  runtimeBlocksOf,
  shortNameOf,
  startableSinceOf,
  unfinishedMoves,
} from "../../agent-service-reads/move-read";
import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { requestedWorkSince } from "../../core/settings";
import { isAwaitingHisWord } from "../../memory/matters/matter-steps";
import { readMatterBook } from "../../memory/matters/matters";
import { oneMatter } from "../../memory/needs-owner/matter-list";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import type { AgentChange } from "../../records/registered-agent";
import { hasFixedSubject } from "../../records/registered-agent";
import {
  forgetAiTrouble,
  refusedSinceOf,
  tellMoveFailed,
} from "../agent-turns/cannot-run-notices";
import { fenceOpenTurn } from "../agent-turns/recover-agent-turns";
import {
  blockOf,
  instanceIdsOf,
  isSessionDone,
  runtimeFor,
  switchAgentRuntime,
} from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { writing } from "../store/agent-service-writes";
import { insertAgent, upsertRuntimeBlock } from "../store/agent-session-writes";
import {
  endWhenIdle,
  markAssignmentDueNow,
  moveAssignment,
} from "../store/assignment-store-writes";
import {
  failResumedSession,
  markMoveCompleted,
  markMoveFailed,
  recordMove,
  recordMoveRuntimeOrigin,
  rollbackRuntimeMove,
} from "../store/move-writes";
import { movedBriefOf } from "./moved-lines";

// A move (decision 78, his `hand_over`): a matter's assignment to a new agent on another runtime or to the agent he
// names (a matter move), or a whole agent to another runtime (a runtime switch). Every transition is here: apply, the
// commit (once a turn running on what moves ends), the new holder's first turn told its move lines, done, the rollback. Its phase is read, never stored (`movePhaseOf`). The holder
// changes only in a transaction (`moveAssignment`), so nothing is ever half-moved.

/** How long a turn running on what moves may go on, from his ask: then it is fenced and the move commits. */
const RUNNING_WITHIN = 10 * MIN;
/** How long the new holder's first turn may take to begin, from the commit: then the move rolls back. */
const STARTING_WITHIN = 30 * MIN;

const now = () => clock().toISOString();

/** What a move reads before apply's transaction: why its target runtime can't run now (`Runtime.block`). */
export interface ReassignmentOrRuntimeSwitchFacts {
  blocked?: string;
  /** The matter its `steps` find (his `matter`, else the finder's), read before the transaction. */
  matter?: string;
}

/** Why his move is refused, from the agent service's facts (its sentence, `MOVE_REASONS`); null when it may go. */
function refusalOf(
  agentService: AgentService,
  m: Pick<MoveRow, "assignment_id" | "to_agent" | "to_runtime">,
  from: AgentRow,
  facts: ReassignmentOrRuntimeSwitchFacts
) {
  const { db } = agentService;
  const busy = unfinishedMoves(db).some(
    (x) =>
      !isWaitingSwitch(db, x, from.id) &&
      ((m.assignment_id !== null &&
        m.assignment_id !== "" &&
        x.assignment_id === m.assignment_id) ||
        [x.agent_id, x.to_agent].some(
          (id) =>
            id !== null && id !== "" && (id === from.id || id === m.to_agent)
        ))
  );
  if (busy) {
    return MOVE_REASONS.underWay;
  }
  return m.to_agent !== null && m.to_agent !== ""
    ? toAgentRefusalOf(agentOf(db, m.to_agent), from)
    : toRuntimeRefusalOf(agentService, m, from, facts);
}

/** Why a matter can't move to the agent he named (`to`): stopped, gone, one that takes no other subject (`hasFixedSubject`), or the one holding it. */
function toAgentRefusalOf(to: AgentRow | null, from: AgentRow) {
  if (to?.status === "stopped") {
    return MOVE_REASONS.stopped;
  }
  if (to?.status !== "active") {
    return MOVE_REASONS.agentEnded(to ? shortNameOf(to) : "other");
  }
  if (hasFixedSubject(to.role)) {
    return MOVE_REASONS.fixedSubject(shortNameOf(to));
  }
  return to.id === from.id ? MOVE_REASONS.withAgent(shortNameOf(to)) : null;
}

/** Why a matter or an agent can't move to runtime `m.to_runtime`: not the agent service's, already on it, blocked; a switch of an agent not active; a new agent past the agent service's cap. */
function toRuntimeRefusalOf(
  agentService: AgentService,
  m: Pick<MoveRow, "assignment_id" | "to_runtime">,
  from: AgentRow,
  facts: ReassignmentOrRuntimeSwitchFacts
) {
  const runtime = m.to_runtime ?? "";
  if (runtime === from.runtime) {
    return MOVE_REASONS.already(runtime);
  }
  if (typeof facts.blocked === "string" && facts.blocked !== "") {
    return MOVE_REASONS.blocked(runtime);
  }
  if ((m.assignment_id ?? "") === "" && from.status !== "active") {
    return from.status === "stopped"
      ? MOVE_REASONS.stopped
      : MOVE_REASONS.agentEnded(shortNameOf(from));
  }
  // A matter move to a runtime makes an agent; a switch takes no place.
  return (m.assignment_id ?? "") !== "" && isFull(agentService.db)
    ? MOVE_REASONS.full
    : null;
}

/** What his `hand_over` moves: a matter's assignment (`steps` with a `runtime` or an `agent`), none for a switch (`agent` with a `runtime`), or why not. */
function movedAssignmentOf(
  db: AgentService["db"],
  c: AgentChange,
  facts: ReassignmentOrRuntimeSwitchFacts
): { error: string } | { assignment: AssignmentRow | null } {
  const isMatter = Boolean(c.steps) && Boolean(c.runtime) !== Boolean(c.agent);
  const isSwitch =
    !c.steps && (c.agent ?? "") !== "" && (c.runtime ?? "") !== "";
  if (!(isMatter || isSwitch)) {
    return { error: MOVE_REASONS.shape };
  }
  if (!c.steps) {
    return { assignment: null };
  }
  const assignment =
    typeof facts.matter === "string" && facts.matter !== ""
      ? openAssignmentOfMatter(db, facts.matter)
      : null;
  return assignment ? { assignment } : { error: MOVE_REASONS.noHolder };
}

/**
 * Applies his `hand_over` (`ask`), in apply's transaction: a matter's `steps` to a `runtime` or to the `agent` he names,
 * or an `agent` to a `runtime`. The move's row is written whether or not it is refused (reads find it by its matter or
 * agent); a refusal is the ask's `agent_change` error, as every ask's. The agent it moves from, or why not.
 */
export function recordReassignmentOrRuntimeSwitch(
  agentService: AgentService,
  ask: string,
  c: AgentChange,
  facts: ReassignmentOrRuntimeSwitchFacts
): { error: string } | { id: string } {
  const { db } = agentService;
  const found = movedAssignmentOf(db, c, facts);
  if ("error" in found) {
    return found;
  }
  const s = found.assignment;
  const from = agentOf(db, s?.agent_id ?? c.agent ?? "");
  if (!from) {
    return { error: `no registered agent ${c.agent ?? "named"}` };
  }
  const m = {
    assignment_id: s?.id ?? null,
    to_agent:
      s !== null && typeof c.agent === "string" && c.agent !== ""
        ? c.agent
        : null,
    to_runtime: c.runtime ?? null,
  };
  recordMove(db, {
    agentId: from.id,
    ask,
    askedAt: now(),
    assignmentId: m.assignment_id,
    toAgent: m.to_agent,
    toRuntime: m.to_runtime,
  });
  const refused = refusalOf(agentService, m, from, facts);
  if (typeof refused === "string" && refused !== "") {
    return { error: refused };
  }
  for (const x of unfinishedMoves(db)) {
    if (x.ask !== ask && isWaitingSwitch(db, x, from.id)) {
      fail(db, x, "replaced");
    }
  }
  return { id: from.id };
}

/** Move `m` failed before its commit, or rolled back: why (`MoveFailure`), marked and told in one write. */
function fail(db: AgentService["db"], m: MoveRow, failure: MoveFailure) {
  writing(db, () => {
    markMoveFailed(db, m.ask, failure, now());
    tellMoveFailed(db, { ...m, failed: failure });
  });
  log("agent-service.move", { ask: m.ask, failure, ok: false });
}

/** A matter move's commit: the agent he named, or a new one on its runtime in the old agent's folder, named after the matter (`name`); the matter's assignment moved to it and due now. */
function commitMatterMove(
  agentService: AgentService,
  m: MoveRow,
  from: AgentRow,
  name: string
) {
  const { db } = agentService;
  if (
    m.to_agent !== null &&
    m.to_agent !== "" &&
    agentOf(db, m.to_agent)?.status !== "active"
  ) {
    return fail(db, m, "target_ended");
  }
  if ((m.to_agent ?? "") === "" && isFull(db)) {
    return fail(db, m, "agent_service_full");
  }
  if (
    (m.to_agent ?? "") === "" &&
    (runtimeBlocksOf(db)[m.to_runtime ?? ""] ?? "") !== ""
  ) {
    return fail(db, m, "target_blocked");
  }
  db.transaction(() => {
    const to =
      m.to_agent ??
      insertAgent(db, {
        brief: movedBriefOf(shortNameOf(from), name),
        folder: from.folder,
        name,
        runtime: m.to_runtime ?? "",
      }).id;
    moveAssignment(db, m.assignment_id ?? "", to);
    markAssignmentDueNow(db, m.assignment_id ?? "", "moved to you");
    markMoveCompleted(db, m.ask, to, now());
  })();
}

/** A runtime switch's commit (true once committed): what a rollback restores kept, its runtime set, its model and options cleared, its session reused from a verified idle prior session (`reusable`) or cleared for a fresh packet, its current assignment due now. */
function commitSwitch(
  agentService: AgentService,
  m: MoveRow,
  a: AgentRow,
  reusable: ParkedSession | null
) {
  const { db } = agentService;
  const toRuntime = m.to_runtime ?? a.runtime;
  if ((runtimeBlocksOf(db)[m.to_runtime ?? ""] ?? "") !== "") {
    fail(db, m, "target_blocked");
    return false;
  }
  db.transaction(() => {
    recordMoveRuntimeOrigin(db, m.ask, a, now());
    switchAgentRuntime(db, a.id, toRuntime, reusable);
    forgetAiTrouble(db, a.id);
    if (requestedWorkSince() === undefined) {
      markAssignmentDueNow(
        db,
        currentAssignmentOf(db, a.id)?.id ?? "",
        "its runtime changed"
      );
    }
  })();
  return true;
}

/** The matter's name, for its new agent: its `matter_id`'s, else that id. */
async function readMatterName(db: AgentService["db"], assignment: string) {
  const matterId = assignmentOf(db, assignment)?.matter_id ?? undefined;
  if (matterId === undefined || matterId === "") {
    return "moved matter";
  }
  const book = (await readMatterBook(await readPeople(), dayNow())).filter(
    isAwaitingHisWord
  );
  return (
    (await oneMatter([matterId], { book, prefer: matterId }))?.name ?? matterId
  );
}

/**
 * Move `m` before its commit: once no turn of the old agent runs on what moves, or it can't take one (not active), or
 * `RUNNING_WITHIN` passed, the turn still running on it is fenced, then the commit. A matter that closed meanwhile fails
 * the move; nothing moved.
 */
async function advanceCommit(agentService: AgentService, m: MoveRow) {
  const { db } = agentService;
  if (
    m.assignment_id !== null &&
    m.assignment_id !== "" &&
    (assignmentOf(db, m.assignment_id)?.closed_at ?? "") !== ""
  ) {
    return fail(db, m, "matter_closed");
  }
  const a = agentOf(db, m.agent_id);
  if (!a) {
    return;
  }
  const t = openTurn(db, a.id);
  const isRunning =
    t !== null &&
    ((m.assignment_id ?? "") === "" || t.assignment_id === m.assignment_id);
  const isLate = clock().getTime() - Date.parse(m.asked_at) > RUNNING_WITHIN;
  if (isRunning && a.status === "active" && !isLate) {
    return;
  }
  await fenceOpenTurn(
    agentService,
    a.id,
    (id) => (m.assignment_id ?? "") === "" || id === m.assignment_id,
    "the move went on without it"
  );
  if (m.assignment_id !== null && m.assignment_id !== "") {
    return commitMatterMove(
      agentService,
      m,
      a,
      await readMatterName(db, m.assignment_id)
    );
  }
  // A switch keeps its agent's id and agent tool server: its old session must be seen stopped first.
  if (await isSessionDone(agentService, a)) {
    const toRuntime = m.to_runtime ?? a.runtime;
    const prior =
      requestedWorkSince() !== undefined ||
      (runtimeBlocksOf(db)[toRuntime] ?? "") !== ""
        ? null
        : parkedSessionOf(db, a.id, toRuntime);
    const reusable =
      prior &&
      (await runtimeFor(agentService, toRuntime)
        ?.state(prior.ref)
        .catch(() => null)) === "idle"
        ? prior
        : null;
    if (
      commitSwitch(agentService, m, a, reusable) &&
      a.session !== null &&
      a.session !== ""
    ) {
      // Stop the old runtime's session at commit so nothing stays open on it.
      await runtimeFor(agentService, a.runtime)
        ?.stop(a.session)
        .catch((e: unknown) =>
          log("agent-service.move", {
            ask: m.ask,
            ...errorOf(e),
            ok: false,
            what: "close",
          })
        );
    }
  }
}

/** Moves `m` back, in one transaction: the matter to its old holder (an agent made for the move ended), or the agent's old runtime, model, options and session; due now for the old holder. */
function rollback(
  agentService: AgentService,
  m: MoveRow,
  failure: MoveFailure
) {
  const { db } = agentService;
  db.transaction(() => {
    if (m.assignment_id !== null && m.assignment_id !== "") {
      moveAssignment(db, m.assignment_id, m.agent_id);
      markAssignmentDueNow(db, m.assignment_id, "his move did not go");
      if (
        (m.to_runtime ?? "") !== "" &&
        m.to_agent !== null &&
        m.to_agent !== ""
      ) {
        endWhenIdle(db, m.to_agent, "ended", "its move did not start");
      }
    } else {
      rollbackRuntimeMove(db, m, now(), "his move did not go");
    }
    fail(db, m, failure);
    forgetAiTrouble(db, m.to_agent ?? m.agent_id, failure === "not_started");
  })();
}

/**
 * Switch `m`'s reopened parked session `a.session` whose turn ended unbegun (it died between the look and the launch, or
 * its runtime can't resume it): ended `resume failed` once seen stopped, the agent's next turn on the move starts a fresh
 * session on the runtime's default; only a fresh one failing rolls the switch back.
 */
async function startFresh(agentService: AgentService, m: MoveRow, a: AgentRow) {
  const { db } = agentService;
  if (!(await isSessionDone(agentService, a))) {
    return;
  }
  db.transaction(() => {
    failResumedSession(
      db,
      a.id,
      a.runtime,
      a.session,
      now(),
      "its runtime changed"
    );
  })();
  log("agent-service.move", { ask: m.ask, ok: false, what: "resume" });
}

/** Whether switch `m` reopened agent `a`'s parked session `ref` (it started before the commit; a fresh one after). */
const isReopenedBy = (
  db: AgentService["db"],
  m: MoveRow,
  a: AgentRow,
  ref: string | null
) =>
  ref !== null &&
  a.session === ref &&
  db
    .query<{ ok: number }, [string, string, string, string]>(
      "select 1 as ok from session where agent_id = ? and runtime = ? and ref = ? and started_at < ?"
    )
    .get(a.id, a.runtime, ref, m.moved_at ?? "") !== null;

/** Since when move `m` could have started: `startableSinceOf`, or sooner its first try, one refused before any turn (`refusedSinceOf`) or cut by a restart included. */
function triedSinceOf(db: AgentService["db"], holder: string, m: MoveRow) {
  const cut = firstMoveTurnStartOf(db, m);
  const refused = refusedSinceOf(db, holder);
  const tries = [
    startableSinceOf(db, holder, m),
    cut === null ? null : Date.parse(cut),
    refused === undefined
      ? null
      : Math.max(refused, Date.parse(m.moved_at ?? "")),
  ].filter((t) => t !== null);
  return tries.length > 0 ? Math.min(...tries) : null;
}

/**
 * The starting phase of committed move `m`: its first turn ended without beginning, its holder stopped, or none began
 * within `STARTING_WITHIN` of when the agent service could run it (`triedSinceOf`) rolls it back (the turn fenced first). One that began is done (`unfinishedMoves` leaves it).
 */
async function advanceStarting(agentService: AgentService, m: MoveRow) {
  const { db } = agentService;
  const holder = m.to_agent ?? m.agent_id;
  const latest = moveLatestTurnOf(db, m);
  const switched = (m.assignment_id ?? "") !== "" ? null : agentOf(db, holder);
  // A turn a restart cut says nothing of the move: its wake is owed again.
  const hasFailed = Boolean(latest?.ended_at) && latest?.outcome !== "cut";
  if (
    hasFailed &&
    switched?.status === "active" &&
    isReopenedBy(db, m, switched, latest?.session ?? null)
  ) {
    return await startFresh(agentService, m, switched);
  }
  const since = triedSinceOf(db, holder, m);
  const isLate = since !== null && clock().getTime() - since > STARTING_WITHIN;
  let failure: MoveFailure | null = null;
  if (hasFailed) {
    failure = "not_started";
  } else if (agentOf(db, holder)?.status !== "active") {
    failure = "stopped";
  } else if (isLate) {
    failure = "not_started";
  }
  if (!failure) {
    return;
  }
  await fenceOpenTurn(
    agentService,
    holder,
    (id) => (m.assignment_id ?? "") === "" || id === m.assignment_id,
    "its move rolled back"
  );
  // A switch's new session is stopped (again each tick) until seen stopped: only then does the old one take its agent tool server back.
  if (typeof switched?.session === "string" && switched.session !== "") {
    await runtimeFor(agentService, switched.runtime)
      ?.stop(switched.session)
      .catch((e: unknown) =>
        log("agent-service.move", {
          ask: m.ask,
          ...errorOf(e),
          ok: false,
          what: "stop",
        })
      );
    if (!(await isSessionDone(agentService, switched))) {
      return;
    }
  }
  rollback(agentService, m, failure);
}

/** Ends each old holder (active or stopped) a done matter move left holding nothing (his answer 3: the matter stays with its new agent), "moved to the <name> agent", once no move of its is under way. */
function endLeftHolders({ db }: AgentService) {
  const busy = new Set(
    unfinishedMoves(db).flatMap((m) => [m.agent_id, m.to_agent ?? ""])
  );
  const left = db
    .query<{ agent_id: string; to_agent: string }, []>(
      "select m.agent_id, m.to_agent from move m join agent a on a.id = m.agent_id where a.status in ('active', 'stopped') and m.assignment_id is not null and m.moved_at is not null and m.failed is null and not exists (select 1 from assignment s where s.agent_id = a.id and s.closed_at is null)"
    )
    .all();
  for (const { agent_id, to_agent } of left) {
    if (busy.has(agent_id)) {
      continue;
    }
    const to = agentOf(db, to_agent);
    endWhenIdle(
      db,
      agent_id,
      "ended",
      `moved to the ${to ? shortNameOf(to) : "new"} agent`
    );
  }
}

/** Each tick, after his asks and before the turns due: every unfinished move one step on, in the order he asked; then the old holders a done move left idle are ended. */
export async function advanceReassignmentsAndRuntimeSwitches(
  agentService: AgentService
) {
  for (const m of unfinishedMoves(agentService.db)) {
    await ((m.moved_at ?? "") !== ""
      ? advanceStarting(agentService, m)
      : advanceCommit(agentService, m));
  }
  endLeftHolders(agentService);
}

/** Writes why each runtime can't run now (`Runtime.block`, null: it can), once a poll: the host's reads offer a move only to one that runs. */
export async function writeRuntimeBlocks(agentService: AgentService) {
  // A catalog T3 can't give writes no choices: each instance's own block says why.
  await agentService.instances?.refreshChoices().catch((error: unknown) => {
    log("agent-service.runtime", {
      what: "choices_unread",
      ...errorOf(error),
    });
  });
  const blocks = await Promise.all(
    instanceIdsOf(agentService).map(
      async (runtime) =>
        [
          runtime,
          (await blockOf(agentService, runtime).catch((e: unknown) =>
            e instanceof Error ? e.message : String(e)
          )) ?? null,
        ] as const
    )
  );
  for (const [runtime, why] of blocks) {
    upsertRuntimeBlock(agentService.db, runtime, why, now());
  }
}
