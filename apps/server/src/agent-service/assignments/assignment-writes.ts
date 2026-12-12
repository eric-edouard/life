import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentHomeOf,
  agentOf,
  assignmentOf,
  filtersOf,
  isFull,
  openTurn,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import type { HandedKind } from "../../agent-service-reads/agent-service-turn-reads";
import { canonicalAssignmentOf } from "../../agent-service-reads/matter-wake-reads";
import type { AgentRole } from "../../core/agent-role";
import { clock } from "../../core/clock";
import { commitPaths } from "../../core/git";
import { newId } from "../../core/hash";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pathInside } from "../../core/path-inside";
import { AGENT_SERVICE_AGENT_FOLDERS } from "../../core/paths";
import { settings } from "../../core/settings";
import { EVENT_CHANNELS } from "../../events/event-channels";
import { unknownInFilterOf } from "../../events/event-match";
import { waitChannelsOf } from "../../events/events";
import { filterRefusalOf } from "../../events/wait-filters";
import { ask as recordAsk } from "../../host/owner-requests/asks";
import { deletionsNow } from "../../memory/corrections/corrections";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { readPeople } from "../../memory/people/read-people";
import type { MatterWatch } from "../../records/matter-event";
import { matterWatchOf } from "../../records/matter-event";
import type { OpenedBy } from "../../records/registered-agent";
import { MatterId } from "../../wire/matter-id";
import { withdrawOpenRequests } from "../owner-requests/owner-request-asks";
import { runtimeFor } from "../runtimes/runtime-fallback";
import type { AgentService } from "../store/agent-service-writes";
import {
  closeOpenAssignment,
  forgetShownSteps,
  markTurnHeard,
  recordToldWork,
  releaseMatterWork,
  runAgentServiceTransaction,
  upsertMatterWork,
  writeWait,
} from "../store/agent-service-writes";
import {
  addAgent,
  addAssignment,
  repointAssignmentToMatter,
} from "../store/agent-session-writes";
import { waitOf, withStandingOf } from "../wakes/wake-rule";

// An assignment's lifecycle, written by the agent service and by an agent's registered agent tools (`agent-tool-mcp.ts`, which checks it is
// active): how an agent is registered, an assignment opened, re-pointed, waited, noted and closed. Each writes its row
// at once; an agent service turn running notes that it was heard from (`heard_at`) and how it will end.

/** The wait a new assignment opens with (`openAssignment`): due at once, never its agent's own. */
export const FIRST_TURN_WAIT = "first turn";

/** Where a new assignment's notes file goes: in his agents repo (`desk.agentsRepo`), else under the agent service's folders. */
const notesPathOf = (id: string) =>
  resolveNotesPath(`assignments/${id}/NOTES.md`);

/**
 * Writes assignment `assignment`'s subject, replacing the old one (his re-point): binds `matter` in
 * `assignment.matter_id` and `matter_work`. Nothing of the old subject counts as shown on the new (`forgetShownSteps`).
 */
export function writeSubject(
  { db }: AgentService,
  agent: string,
  assignment: string,
  matter: string
) {
  const prev = assignmentOf(db, assignment);
  if (prev?.matter_id && prev.matter_id !== matter) {
    releaseMatterWork(db, prev.matter_id, agent);
  }
  repointAssignmentToMatter(db, assignment, matter);
  forgetShownSteps(db, assignment);
  const a = agentOf(db, agent);
  upsertMatterWork(db, {
    agentId: agent,
    lease: a?.status === "stopped" ? "parked" : "idle",
    matterId: matter,
    session: a?.session ?? null,
  });
}

/** Opens an assignment for agent `agent` on `matter` (creating its `matter_work` lease), or on a standing `intention` (its `ins_…` id, anchored), else its own. Its id. */
export function openAssignment(
  { db }: AgentService,
  agent: string,
  a: { intention?: string; matter?: string; openedBy: OpenedBy; said?: string }
) {
  const id = newId("asg");
  const now = clock().toISOString();
  const { matter = null, openedBy, said = null } = a;
  db.transaction(() => {
    addAssignment(db, {
      agentId: agent,
      id,
      intention: a.intention,
      matter,
      notesPath: notesPathOf(id),
      openedAt: now,
      openedBy,
      said,
      waitReason: FIRST_TURN_WAIT,
    });
    if (matter) {
      const row = agentOf(db, agent);
      upsertMatterWork(db, {
        agentId: agent,
        lease: row?.status === "stopped" ? "parked" : "idle",
        matterId: matter,
        session: row?.session ?? null,
      });
    }
  })();
  return id;
}

/** Writes a new active registered agent runtime profile. Its id and folder. */
export function insertAgent(
  db: AgentService["db"],
  a: {
    brief: string;
    effort?: string;
    folder?: string;
    model?: string;
    name?: string;
    role?: AgentRole;
    runtime: string;
  }
) {
  const id = newId("agt");
  const folder = a.folder ?? join(AGENT_SERVICE_AGENT_FOLDERS, id);
  addAgent(db, {
    brief: a.brief,
    createdAt: clock().toISOString(),
    effort: a.effort ?? null,
    folder,
    id,
    model: a.model ?? null,
    name: a.name ?? null,
    role: a.role ?? null,
    runtime: a.runtime,
  });
  mkdirSync(folder, { recursive: true });
  return { folder, id };
}

/**
 * Registers an agent on his words (`insertAgent`), with its own assignment (on `matter` instead when given): active, its
 * first turn due now, in its standing `role` when it has one (one active or stopped of each: the store refuses a
 * second). Refused while the agent service keeps its most agents.
 */
export function register(
  agentService: AgentService,
  a: Parameters<typeof insertAgent>[1] & { matter?: string }
) {
  const { db } = agentService;
  if (isFull(db)) {
    throw new Error(
      "Not done: the agent service keeps 50 agents active at most."
    );
  }
  return db.transaction(() => {
    const { id } = insertAgent(db, a);
    openAssignment(agentService, id, { matter: a.matter, openedBy: "owner" });
    return id;
  })();
}

/**
 * Writes matter assignment `s`'s matter `watch` event in `matter-log.jsonl`: its wait's message/payment triggers, or
 * `null` (no watch) for a wait without any, a finish, a close or a re-point off it (`applyAgentChanges`). The log refuses a
 * clear on a matter with no watch.
 * Not cleared: a first turn that never began (it set no wait) and his Start on another agent (the new assignment's
 * first `set_assignment_wake_conditions` replaces it).
 */
export function writeMatterWatch(
  s: { matter_id: string | null },
  watch: MatterWatch | null,
  at: Date
) {
  // A lone step's assignment (`obs_…`) works no log matter: it has no watch.
  const matter = MatterId.safeParse(s.matter_id);
  if (!matter.success) {
    return;
  }
  appendMatterEvent({
    at: at.toISOString(),
    by: "code",
    kind: "watch",
    matterId: matter.data,
    watch,
  });
}

/**
 * `set_assignment_wake_conditions`: assignment `s`'s new wait, or why it is refused (the old wait then stands): a channel unknown, off or that
 * cannot be read, keys a filter's channels cannot answer, a person who is no one Life knows, or an account not his.
 * On a matter assignment, also records the matter's `watch` event (its triggers, or none) in `matter-log.jsonl`.
 */
export async function setWait(
  agentService: AgentService,
  s: AssignmentRow,
  input: unknown,
  at = clock(),
  beforeCommit?: () => AssignmentRow,
  afterCommit?: (cur: AssignmentRow) => void
) {
  const r = waitOf(input, at.getTime());
  if (!r.wait) {
    return r;
  }
  const asked = r.wait;
  const channels = agentService.channels ?? EVENT_CHANNELS;
  const lists = waitChannelsOf(agentService.sources, channels);
  for (const f of asked.events) {
    const refusal = filterRefusalOf(f, lists, channels);
    if (refusal) {
      return { error: refusal };
    }
  }
  const people = await readPeople();
  const unknown = asked.events
    .map((f) => unknownInFilterOf(f, people))
    .find(Boolean);
  if (unknown) {
    return { error: unknown };
  }
  // His standing filters carry over from the wait this one replaces, read in the commit (`withStandingOf`).
  let committed = s;
  const result = runAgentServiceTransaction(agentService.db, () => {
    const cur = beforeCommit ? beforeCommit() : s;
    committed = cur;
    const merged = withStandingOf(filtersOf(cur), asked);
    if ("wait" in merged) {
      writeWait(agentService.db, cur.id, merged.wait, false);
      markTurnHeard(agentService.db, cur, "waited");
      afterCommit?.(cur);
    }
    return merged;
  });
  if ("wait" in result) {
    writeMatterWatch(committed, matterWatchOf(result.wait) ?? null, at);
  }
  return result;
}

/**
 * What follows an assignment `s` that ended, derived from the store, never queued: its matter's watch cleared when no
 * open assignment of an active agent carries it any more (`canonicalAssignmentOf`), and its open cards withdrawn (the
 * agent service asked them, as `desk`). Each is checked before its write, so a second run (`reconcileAgentService` after a crash)
 * writes nothing.
 */
export const clearEndedAssignmentWork = async (
  agentService: AgentService,
  s: Pick<AssignmentRow, "agent_id" | "id" | "matter_id">
): Promise<void> => {
  if (s.matter_id) {
    clearUncarriedWatch(agentService.db, s.matter_id);
  }
  await withdrawOpenRequests(agentService.db, s, "its agent finished");
};

/** Clears matter `matterId`'s watch now: its worker works it no more. */
export const clearWatchOf = (matterId: string): void => {
  writeMatterWatch({ matter_id: matterId }, null, clock());
};

/** Clears matter `matterId`'s watch when it has one and no open assignment of an active agent carries it. */
const clearUncarriedWatch = (
  db: AgentService["db"],
  matterId: string
): void => {
  const d = deletionsNow();
  const matterNow = readMergedInto(d);
  const canonical = matterNow(matterId);
  const hasWatch = Boolean(readMatterById(canonical, d)?.watch);
  if (hasWatch && !canonicalAssignmentOf(db, canonical, matterNow)) {
    clearWatchOf(matterId);
  }
};

/**
 * The one end of an assignment `s` with `outcome` (its agent ended when it has no other open): its row closed, its
 * events given back and its matter's lease released in one transaction (`closeOpenAssignment`), then what follows it
 * (`clearEndedAssignmentWork`). The turn it ran in ends by itself; the tick's close also stops it (`closeAssignment`).
 */
export const endAssignment = async (
  agentService: AgentService,
  s: Pick<AssignmentRow, "agent_id" | "id" | "matter_id">,
  outcome: string
): Promise<void> => {
  runAgentServiceTransaction(agentService.db, () => {
    closeOpenAssignment(agentService.db, s.id, { outcome });
    markTurnHeard(agentService.db, s, "finished");
  });
  await clearEndedAssignmentWork(agentService, s);
};

/** Stops the agent service's own run of agent `id`'s open turn (`turn`, read before whatever closes it), if it has one (`Runtime.stop`): every end, and his stop. A failure is logged. */
export async function stopOpenRun(
  agentService: AgentService,
  id: string,
  turn = openTurn(agentService.db, id)
) {
  if (!turn?.session) {
    return;
  }
  await runtimeFor(agentService, agentOf(agentService.db, id)?.runtime ?? "")
    ?.stop(turn.session)
    .catch((error: unknown) =>
      log("desk.runtime", {
        agent: id,
        ...errorOf(error),
        ok: false,
        what: "stop",
      })
    );
}

/**
 * Commits agent `a`'s home (`agentHomeOf`) and its assignment `s`'s folder in his agents repo (`desk.agentsRepo`) after
 * a turn: in code, never left to the agent. A failure is logged, never fatal.
 */
export function commitAgentFiles(a: AgentRow, s: AssignmentRow) {
  const repo = settings().desk?.agentsRepo;
  if (!repo) {
    return;
  }
  const paths = [
    agentHomeOf(repo, a),
    dirname(resolveNotesPath(s.notes_path)),
  ].flatMap((p) => {
    const inRepo = p ? pathInside(repo, p) : null;
    return inRepo === null ? [] : [inRepo || "."];
  });
  try {
    commitPaths(
      repo,
      [...new Set(paths)],
      `agent service: ${a.id}'s turn on ${s.id}`
    );
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "commit",
    });
  }
}

/** `replace_matter_work_notes`: replaces assignment `s`'s notes file, which opens its next packet and every wake's record (`resumedRecordOf`, `packet-records.ts`). */
export function writeNotes(
  agentService: AgentService,
  s: AssignmentRow,
  text: string
) {
  const path = resolveNotesPath(s.notes_path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  markTurnHeard(agentService.db, s);
}

/**
 * Writes the one ledger ask that hands his words `said` to open assignment `place` under `ref` (idempotent on `ref`),
 * and records it in `told_work` when tied to a thread entry. Returns the ask's id.
 */
export function tellAssignment(
  agentService: AgentService,
  place: string,
  said: string,
  { entry, kind, ref }: { entry?: number; kind?: HandedKind; ref: string }
) {
  const line = recordAsk(
    { at: clock().toISOString(), quote: said, ref },
    {
      agent: AGENT_SERVICE_ID,
      to: place,
      ...(entry !== undefined && { entry, kind }),
    },
    "connector",
    "his words through Tell Life to one agent"
  );
  recordToldWork(agentService.db, line);
  return line.id;
}
