import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { apifyToken } from "../../apify/backend";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { AgentRole } from "../../core/names";
import { AGENT_POST_SIGNATURE } from "../../core/names";
import { pathInside } from "../../core/path-inside";
import { DESK_AGENT_FOLDERS } from "../../core/paths";
import { commitPaths } from "../../core/proc";
import { settings } from "../../core/settings";
import {
  type AgentRow,
  type AssignmentRow,
  agentHomeOf,
  agentOf,
  agentWaitOf,
  anchorsOf,
  assignmentOf,
  type EventRow,
  filtersOf,
  isFull,
  openTurn,
  queuedEvents,
  readNotes,
  resolveNotesPath,
} from "../../desk-store/desk-read";
import { EVENT_CHANNELS } from "../../events/event-channels";
import { unknownInFilterOf } from "../../events/event-match";
import { waitChannelsOf } from "../../events/events";
import { filterRefusalOf } from "../../events/wait-filters";
import { RECIPIENT_RULE } from "../../memory/decisions/decision-request";
import { lifeVoice } from "../../memory/instructions";
import { watchOfWait } from "../../memory/matters/matter-carry";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { readPacketMatter } from "../../memory/matters/matter-list";
import {
  loadTruth,
  PROJECT_NOTES_MAX,
  projectHeaderOf,
  type Truth,
} from "../../memory/read-truth";
import { clip } from "../../memory/units";
import { readPeople } from "../../memory/who";
import { briefText } from "../../models/prompt-parts";
import type { AgentWait, OpenedBy } from "../../records/registered-agent";
import { caretakerBriefOf } from "../caretaker/caretaker-brief";
import {
  pendingDecisionsOf,
  withdrawOpenDecisions,
} from "../decisions/decision-asks";
import { firstTurnOf } from "../first-turns";
import {
  handStepsTo,
  intentionLineOf,
  marksLinesOf,
  othersOnProjectsOf,
} from "../packet-records";
import { isSecondLifeReading } from "../runtimes/connector-reads";
import {
  closeAssignmentRow,
  type Desk,
  forgetShownSteps,
  markTurnHeard,
  releaseMatterWork,
  upsertMatterWork,
  writeWait,
} from "../store/desk-writes";
import { readLifeWork } from "../t3/life-work";
import { FIRST_TURN_WAIT } from "../wakes/hand-out";
import { eventLineOf, waitOf, withStandingOf } from "../wakes/wake-rule";

// What a registered agent does at the desk (the door's tools, `door-mcp.ts`, which checks it is active) and how one is
// registered. Each writes its row
// at once; a desk turn running notes that it was heard from (`heard_at`) and how it will end.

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

/** Writes the matter's `watch` event in `matter-log.jsonl` when `set_wait` sets valid message/payment triggers on a matter assignment. */
function writeMatterWatch(s: AssignmentRow, wait: AgentWait, at: Date) {
  if (!s.matter_id) {
    return;
  }
  const watch = watchOfWait(wait);
  if (!watch) {
    return;
  }
  appendMatterEvent({
    at: at.toISOString(),
    by: "code",
    kind: "watch",
    matterId: s.matter_id,
    watch,
  });
}

/**
 * `set_wait`: assignment `s`'s new wait, or why it is refused (the old wait then stands): a channel unknown, off or that
 * cannot be read, keys a filter's channels cannot answer, a person who is no one Life knows, or an account not his.
 * On a matter assignment with message/payment triggers, also records the matter's `watch` event in `matter-log.jsonl`.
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
    writeMatterWatch(committed, result.wait, at);
  }
  return result;
}

/** Closes assignment `s` with `outcome` (its agent ended when it has no other open), and withdraws its open card (the desk asked it, as `desk`). */
export async function closeWithdrawing(
  desk: Desk,
  s: { agent_id: string; id: string },
  outcome: string
) {
  desk.db.transaction(() => {
    closeAssignmentRow(desk.db, s.id, { outcome });
    markTurnHeard(desk.db, s, "finished");
  })();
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
  await desk.runtimes[agentOf(desk.db, id)?.runtime ?? ""]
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
 * What every session of a registered agent is told after its brief (the desk spec, 5.4; `prompts/desk-brief.v2.md`): the
 * door's contract, his one gate (what waits on his yes), Life's voice for its cards, where it may write and how it
 * waits; on his own Life, the send guard (`send-guard.ts`) and the repos it may post to itself; while he connected Apify
 * (his word of 22 Nov 2026), how to use it.
 */
function contractOf(id: string, isOwn: boolean) {
  const repos = settings().desk?.agentPostRepos ?? [];
  const on = [
    isOwn ? "ownLife" : "otherLife",
    ...(isOwn && repos.length > 0 ? ["agentPostRepos"] : []),
    ...(!isOwn && isSecondLifeReading() ? ["secondLifeReading"] : []),
    ...(apifyToken() ? ["apify"] : []),
  ];
  return briefText("desk-brief.v2", on, {
    id,
    lifeVoice: lifeVoice(),
    recipientRule: RECIPIENT_RULE,
    repos: repos.join(", "),
    signature: AGENT_POST_SIGNATURE,
  });
}

/** What every session of `a` must always hold, its brief (a caretaker's read fresh, `caretakerBriefOf`) then the door's contract: every desk runtime pins it natively as standing instructions; `read_packet` still includes it for sessions opened outside the desk (`apps/claude-plugin/hooks/life.ts`). */
export const rulesOf = (
  a: Pick<AgentRow, "brief" | "id" | "role">,
  isOwn: boolean
) =>
  `${a.role === "caretaker" ? caretakerBriefOf(readLifeWork(isOwn)) : a.brief}\n\n${contractOf(a.id, isOwn)}`;

/**
 * A project in a packet, read as data: its line and his notes from his directory (`projectHeaderOf`, clipped to
 * `PROJECT_NOTES_MAX`), then its situation (`readProjectSituationNow`); its running matters are `read_matters`'. Nothing for a project no longer in his directory.
 */
function projectContextOf(
  { projects }: Pick<Truth, "projects">,
  id: string,
  situation: string
) {
  const p = projects.find((x) => x.id === id);
  return p
    ? [
        [
          projectHeaderOf(p),
          clip(p.notes.trim(), PROJECT_NOTES_MAX),
          situation,
          `Its running matters: \`read_matters\` with \`project: "${id}"\`.`,
        ]
          .filter(Boolean)
          .join("\n"),
      ]
    : [];
}

/** An assignment's subject as its packet opens: a standing role's (the caretaker's: Life's data, never a matter), else its intention, else its matter as read now. */
function subjectLineOf(
  a: Pick<AgentRow, "role">,
  matter: { id: string } | undefined,
  steps: readonly string[]
) {
  if (a.role === "caretaker") {
    return "Your subject: Life's data. Your work is his complaints, each a `complaint.received` event naming one (`read_complaint`); you hold no matter.";
  }
  const intention = intentionLineOf(steps);
  if (intention) {
    return intention;
  }
  return `Your subject, the matter as read now (\`read_matter\` with ${matter?.id ?? steps[0] ?? "its step"} reads it again):\n${JSON.stringify(matter ?? `No matter holds ${steps.join(", ")} now.`)}`;
}

/**
 * `read_packet`: what a fresh session starts from: its one matter as read now (`oneMatter`: where it stands, its goal and
 * next step, its steps so far); then each of its projects' context (`projectContextOf`), the brief, the
 * contract, its notes, its agent wait, its queued events (facts only) and its open decision. When it starts turn `turn`'s
 * fresh session, that turn is handed every step of the matter this one read holds (`handStepsTo`). The brief and the contract (`rulesOf`) are left out when its runtime pins them.
 */
export async function readPacket(
  desk: Desk,
  s: AssignmentRow,
  isOwn: boolean,
  turn?: number,
  selectedEvents?: readonly Pick<EventRow, "name" | "payload">[]
) {
  const { db } = desk;
  const a = agentOf(db, s.agent_id);
  if (!a) {
    return "";
  }
  const held = agentWaitOf(a, s);
  const events = (selectedEvents ?? queuedEvents(db, s.id)).map(eventLineOf);
  const steps = s.matter_id ? [s.matter_id] : anchorsOf(db, s.id);
  const truth = await loadTruth();
  const { book, ids, matter, situations } = await readPacketMatter(
    steps,
    truth,
    s.matter_id ?? undefined
  );
  if (turn !== undefined && steps.length > 0) {
    handStepsTo(
      db,
      turn,
      (matter?.steps ?? []).map((x) => x.ref)
    );
  }
  const projects = ids.map((p, i) =>
    projectContextOf(truth, p, situations[i] ?? "")
  );
  const others = othersOnProjectsOf(db, s, ids, book);
  return [
    subjectLineOf(a, matter, steps),
    ...projects.flat(),
    ...(others.length > 0
      ? [
          `The other work under the same project, read-only (never their sessions):\n${others.join("\n")}`,
        ]
      : []),
    // Every desk runtime pins `rulesOf` natively (`turn !== undefined`); keep it in `read_packet` (`turn === undefined`)
    // for sessions opened outside the desk (`apps/claude-plugin/hooks/life.ts`).
    ...(turn === undefined ? [rulesOf(a, isOwn)] : []),
    firstTurnOf(a, s).trim(),
    `Your notes:\n${readNotes(s) || "(none yet)"}`,
    ...(held
      ? [
          `Your wait${held.isDefault ? " (the default: the desk set it, replace it with set_wait)" : ""}: ${JSON.stringify({ events: held.events, reason: held.reason, until: held.until })}`,
        ]
      : []),
    `Events waiting:\n${events.join("\n") || "(none)"}`,
    `Your open decisions: ${
      pendingDecisionsOf(db, s)
        .map((d) => d.id)
        .join(", ") || "none"
    }`,
    ...marksLinesOf(db, s, turn),
  ].join("\n\n");
}
