import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { type AgentRole, DESK_AGENT } from "../../core/names";
import { pathInside } from "../../core/path-inside";
import { DESK_AGENT_FOLDERS } from "../../core/paths";
import { commitPaths } from "../../core/proc";
import { settings } from "../../core/settings";
import {
  type AgentRow,
  type AssignmentRow,
  agentHomeOf,
  agentOf,
  assignmentOf,
  filtersOf,
  isFull,
  openTurn,
  resolveNotesPath,
} from "../../desk-store/desk-read";
import type { HandedKind } from "../../desk-store/desk-turn-reads";
import { canonicalAssignmentOf } from "../../desk-store/matter-wake-reads";
import { EVENT_CHANNELS } from "../../events/event-channels";
import { unknownInFilterOf } from "../../events/event-match";
import { waitChannelsOf } from "../../events/events";
import { filterRefusalOf } from "../../events/wait-filters";
import { ask as recordAsk } from "../../host/asks";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { deletionsNow } from "../../memory/memory-files";
import { readPeople } from "../../memory/who";
import { MatterId } from "../../records/matter";
import type { MatterWatch } from "../../records/matter-event";
import { watchOfWait } from "../../records/matter-event";
import type { OpenedBy } from "../../records/registered-agent";
import { withdrawOpenDecisions } from "../decisions/decision-asks";
import { runtimeFor } from "../runtimes/runtime-fallback";
import {
  closeAssignmentRow,
  type Desk,
  forgetShownSteps,
  markTurnHeard,
  recordToldWork,
  releaseMatterWork,
  upsertMatterWork,
  writeWait,
} from "../store/desk-writes";
import { waitOf, withStandingOf } from "../wakes/wake-rule";

// An assignment's lifecycle, written by the desk and by an agent's door tools (`door-mcp.ts`, which checks it is
// active): how an agent is registered, an assignment opened, re-pointed, waited, noted and closed. Each writes its row
// at once; a desk turn running notes that it was heard from (`heard_at`) and how it will end.

/** The wait a new assignment opens with (`openAssignment`): due at once, never its agent's own. */
export const FIRST_TURN_WAIT = "first turn";

/** Where a new assignment's notes file goes: in his agents repo (`desk.agentsRepo`), else under the desk's folders. */
const notesPathOf = (id: string) =>
  resolveNotesPath(`assignments/${id}/NOTES.md`);

/**
 * Writes assignment `assignment`'s subject, replacing the old one (his re-point): binds `matter` in
 * `assignment.matter_id` and `matter_work`. Nothing of the old subject counts as shown on the new (`forgetShownSteps`).
 */
export function writeSubject(
  { db }: Desk,
  agent: string,
  assignment: string,
  matter: string
) {
  const prev = assignmentOf(db, assignment);
  if (prev?.matter_id && prev.matter_id !== matter) {
    releaseMatterWork(db, prev.matter_id, agent);
  }
  db.run("update assignment set matter_id = ? where id = ?", [
    matter,
    assignment,
  ]);
  db.run("delete from anchor where assignment_id = ?", [assignment]);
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
  { db }: Desk,
  agent: string,
  a: { intention?: string; matter?: string; openedBy: OpenedBy; said?: string }
) {
  const id = newId("asg");
  const now = clock().toISOString();
  const { matter = null, openedBy, said = null } = a;
  db.transaction(() => {
    db.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, said, wait_until, wait_reason, notes_path, matter_id) values (?1, ?2, ?3, ?4, ?5, ?3, ?8, ?6, ?7)",
      [id, agent, now, openedBy, said, notesPathOf(id), matter, FIRST_TURN_WAIT]
    );
    if (matter) {
      const row = agentOf(db, agent);
      upsertMatterWork(db, {
        agentId: agent,
        lease: row?.status === "stopped" ? "parked" : "idle",
        matterId: matter,
        session: row?.session ?? null,
      });
    } else if (a.intention) {
      db.run(
        "insert into anchor (assignment_id, step, added_at) values (?, ?, ?)",
        [id, a.intention, now]
      );
    }
  })();
  return id;
}

/** Writes a new active registered agent runtime profile. Its id and folder. */
export function insertAgent(
  db: Desk["db"],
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
  const folder = a.folder ?? join(DESK_AGENT_FOLDERS, id);
  db.run(
    "insert into agent (id, brief, runtime, folder, model, effort, name, role, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)",
    [
      id,
      a.brief,
      a.runtime,
      folder,
      a.model ?? null,
      a.effort ?? null,
      a.name ?? null,
      a.role ?? null,
      clock().toISOString(),
    ]
  );
  mkdirSync(folder, { recursive: true });
  return { folder, id };
}

/**
 * Registers an agent on his words (`insertAgent`), with its own assignment (on `matter` instead when given): active, its
 * first turn due now, in its standing `role` when it has one (one active or stopped of each: the store refuses a
 * second). Refused while the desk keeps its most agents.
 */
export function register(
  desk: Desk,
  a: Parameters<typeof insertAgent>[1] & { matter?: string }
) {
  const { db } = desk;
  if (isFull(db)) {
    throw new Error("Not done: the desk keeps 50 agents active at most.");
  }
  return db.transaction(() => {
    const { id } = insertAgent(db, a);
    openAssignment(desk, id, { matter: a.matter, openedBy: "owner" });
    return id;
  })();
}

/**
 * Writes matter assignment `s`'s matter `watch` event in `matter-log.jsonl`: its wait's message/payment triggers, or
 * `null` (no watch) for a wait without any, a finish, a close or a re-point off it (`applyAgentChanges`). The log refuses a
 * clear on a matter with no watch.
 * Not cleared: a first turn that never began (it set no wait) and his Start on another agent (the new assignment's
 * first `set_wait` replaces it).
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
 * `set_wait`: assignment `s`'s new wait, or why it is refused (the old wait then stands): a channel unknown, off or that
 * cannot be read, keys a filter's channels cannot answer, a person who is no one Life knows, or an account not his.
 * On a matter assignment, also records the matter's `watch` event (its triggers, or none) in `matter-log.jsonl`.
 */
export async function setWait(
  desk: Desk,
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
  const channels = desk.channels ?? EVENT_CHANNELS;
  const lists = waitChannelsOf(desk.sources, channels);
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
  const result = desk.db.transaction(() => {
    const cur = beforeCommit ? beforeCommit() : s;
    committed = cur;
    const merged = withStandingOf(filtersOf(cur), asked);
    if ("wait" in merged) {
      writeWait(desk.db, cur.id, merged.wait, false);
      markTurnHeard(desk.db, cur, "waited");
      afterCommit?.(cur);
    }
    return merged;
  })();
  if ("wait" in result) {
    writeMatterWatch(committed, watchOfWait(result.wait) ?? null, at);
  }
  return result;
}

/** Closes assignment `s` with `outcome` (its agent ended when it has no other open), clears its matter's watch if no assignment still carries it, and withdraws its open card (the desk asked it, as `desk`). */
export async function closeWithdrawing(
  desk: Desk,
  s: { agent_id: string; id: string; matter_id: string | null },
  outcome: string
) {
  desk.db.transaction(() => {
    closeAssignmentRow(desk.db, s.id, { outcome });
    markTurnHeard(desk.db, s, "finished");
  })();
  if (s.matter_id) {
    const d = deletionsNow();
    const matterNow = readMergedInto(d);
    if (!canonicalAssignmentOf(desk.db, matterNow(s.matter_id), matterNow)) {
      writeMatterWatch(s, null, clock());
    }
  }
  await withdrawOpenDecisions(desk.db, s, "its agent finished");
}

/** `finish`: assignment `s` is closed with its outcome; its turn ends by itself. The door refuses it while his words wait unread (`refusalOf`). */
export const finish = (desk: Desk, s: AssignmentRow, outcome: string) =>
  closeWithdrawing(desk, s, outcome);

/** Stops the desk's own run of agent `id`'s open turn (`turn`, read before whatever closes it), if it has one (`Runtime.stop`): every end, and his stop. A failure is logged. */
export async function stopOpenRun(
  desk: Desk,
  id: string,
  turn = openTurn(desk.db, id)
) {
  if (!turn?.session) {
    return;
  }
  await runtimeFor(desk, agentOf(desk.db, id)?.runtime ?? "")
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
    commitPaths(repo, [...new Set(paths)], `desk: ${a.id}'s turn on ${s.id}`);
  } catch (error) {
    log("desk.runtime", {
      agent: a.id,
      ...errorOf(error),
      ok: false,
      what: "commit",
    });
  }
}

/** `write_notes`: replaces assignment `s`'s notes file, which opens its next packet and every wake's record (`resumedRecordOf`, `packet-records.ts`). */
export function writeNotes(desk: Desk, s: AssignmentRow, text: string) {
  const path = resolveNotesPath(s.notes_path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  markTurnHeard(desk.db, s);
}

/**
 * Writes the one ledger ask that hands his words `said` to open assignment `place` under `ref` (idempotent on `ref`),
 * and records it in `told_work` when tied to a thread entry. Returns the ask's id.
 */
export function tellAssignment(
  desk: Desk,
  place: string,
  said: string,
  { entry, kind, ref }: { entry?: number; kind?: HandedKind; ref: string }
) {
  const line = recordAsk(
    { at: clock().toISOString(), quote: said, ref },
    {
      agent: DESK_AGENT,
      to: place,
      ...(entry !== undefined && { entry, kind }),
    },
    "connector",
    "his words through Tell Life to one agent"
  );
  recordToldWork(desk.db, line);
  return line.id;
}
