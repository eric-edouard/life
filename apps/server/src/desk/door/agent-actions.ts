import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { z } from "zod";
import { apifyToken } from "../../apify/backend";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { AgentRole } from "../../core/names";
import { AGENT_POST_SIGNATURE, DESK_AGENT } from "../../core/names";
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
  assignmentOfDecision,
  type EventRow,
  filtersOf,
  isFull,
  openTurn,
  queuedEvents,
  readNotes,
  resolveNotesPath,
  siblingOn,
} from "../../desk-store/desk-read";
import { countsAsAskedOf } from "../../desk-store/move-read";
import { EVENT_CHANNELS } from "../../events/event-channels";
import { unknownInFilterOf } from "../../events/event-match";
import { waitChannelsOf } from "../../events/events";
import { filterRefusalOf } from "../../events/wait-filters";
import { communicationStylesOf } from "../../memory/communication-styles";
import { askerStateOf } from "../../memory/decisions/agent-question-state";
import {
  agentQuestionsNow,
  requestDecision,
} from "../../memory/decisions/agent-questions";
import { agentDecisionOf } from "../../memory/decisions/decision-problems";
import {
  type DecisionRequest,
  RECIPIENT_RULE,
} from "../../memory/decisions/decision-request";
import { isPending } from "../../memory/draft-contest";
import { lifeVoice } from "../../memory/instructions";
import { watchOfWait } from "../../memory/matters/matter-carry";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { readPacketMatter } from "../../memory/matters/matter-list";
import {
  loadTruth,
  PROJECT_NOTES_MAX,
  projectHeaderOf,
  projectPeopleAndChatsOf,
  type Truth,
} from "../../memory/read-truth";
import { clip } from "../../memory/units";
import { readPeople } from "../../memory/who";
import { briefText } from "../../models/prompt-parts";
import type { AgentWait, OpenedBy } from "../../records/registered-agent";
import { caretakerBriefOf } from "../caretaker/caretaker-brief";
import { firstTurnOf } from "../first-turns";
import { isSecondLifeReading } from "../runtimes/connector-reads";
import {
  closeAssignmentRow,
  type Desk,
  forgetShownSteps,
  releaseMatterWork,
  upsertMatterWork,
  writeWait,
} from "../store/desk-store";
import {
  handStepsTo,
  intentionLineOf,
  marksLinesOf,
  othersOnProjectsOf,
} from "../store/packet-records";
import { readLifeWork } from "../t3/life-work";
import { FIRST_TURN_WAIT } from "../wakes/hand-out";
import { recordSpendingStopDecision } from "../wakes/spending-stop";
import { eventLineOf, waitOf, withStandingOf } from "./agent-wait";
import { decisionHomeOf } from "./decision-home";

// What a registered agent does at the desk (the door's tools, `door-mcp.ts`, which checks it is active) and how one is
// registered. Each writes its row
// at once; a desk turn running notes that it was heard from (`heard_at`) and how it will end.

/** The cards of assignment `s.id`, else of every assignment agent `s.agent_id` holds (`assignmentOfDecision`): a card folded with its assignment is its new agent's. */
export function assignmentDecisionsOf(
  db: Desk["db"],
  s: { agent_id: string; id?: string },
  list: ReturnType<typeof agentQuestionsNow>
) {
  const mine = new Set(
    s.id
      ? [s.id]
      : db
          .query<{ id: string }, [string]>(
            "select id from assignment where agent_id = ?"
          )
          .all(s.agent_id)
          .map((r) => r.id)
  );
  return list.filter((d) => mine.has(assignmentOfDecision(db, d) ?? ""));
}

/** Assignment `s`'s cards open or waiting on another (`isPending`): one at a time per matter, any number besides. */
export const pendingDecisionsOf = (
  db: Desk["db"],
  s: Pick<AssignmentRow, "agent_id" | "id">,
  list = agentQuestionsNow()
) => assignmentDecisionsOf(db, s, list).filter(isPending);

/** Whether assignment `s` has a card he was asked (`countsAsAskedOf`): one handed out with neither card nor wait in time closes (`isDecisionOverdue`). */
export const hasAsked = (
  db: Desk["db"],
  s: Pick<AssignmentRow, "agent_id" | "id">,
  list = agentQuestionsNow()
) => assignmentDecisionsOf(db, s, list).some(countsAsAskedOf(db, s));

/** Where a new assignment's notes file goes: in his agents repo (`desk.agentsRepo`), else under the desk's folders. */
const notesPathOf = (id: string) =>
  resolveNotesPath(`assignments/${id}/NOTES.md`);

/**
 * Writes assignment `assignment`'s subject, replacing the old one (his re-point): binds directly by `matter` in
 * `assignment.matter_id` and `matter_work` (legacy `steps` anchors only when no `matter` is given), and clears
 * `agent.project` ownership. Nothing of the old subject counts as shown on the new (`forgetShownSteps`).
 */
export function writeSubject(
  { db }: Desk,
  agent: string,
  assignment: string,
  s: { matter?: string; project?: string; role?: "personal"; steps?: string[] }
) {
  const now = clock().toISOString();
  const prev = assignment ? assignmentOf(db, assignment) : null;
  if (prev?.matter_id && prev.matter_id !== s.matter) {
    releaseMatterWork(db, prev.matter_id, agent);
  }
  if (assignment) {
    db.run("update assignment set matter_id = ? where id = ?", [
      s.matter ?? null,
      assignment,
    ]);
    db.run("delete from anchor where assignment_id = ?", [assignment]);
    forgetShownSteps(db, assignment);
    if (s.matter) {
      const a = agentOf(db, agent);
      upsertMatterWork(db, {
        agentId: agent,
        lease: a?.status === "stopped" ? "parked" : "idle",
        matterId: s.matter,
        session: a?.session ?? null,
      });
    } else {
      for (const step of s.steps ?? []) {
        db.run(
          "insert or ignore into anchor (assignment_id, step, added_at) values (?, ?, ?)",
          [assignment, step, now]
        );
      }
    }
  }
  db.run("update agent set project = null, role = ? where id = ?", [
    s.role ?? null,
    agent,
  ]);
}

/** Opens an assignment for agent `agent` bound directly by `matter` (creating its `matter_work` lease; legacy `steps` anchors only when no `matter` is given, e.g. intentions). Its id. */
export function openAssignment(
  { db }: Desk,
  agent: string,
  a: { matter?: string; openedBy: OpenedBy; said?: string; steps?: string[] }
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
    } else {
      for (const step of a.steps ?? []) {
        db.run(
          "insert or ignore into anchor (assignment_id, step, added_at) values (?, ?, ?)",
          [id, step, now]
        );
      }
    }
  })();
  return id;
}

/** Where the Personal agent's sessions start when none is named: its home in his agents repo (`agentHomeOf`), else under the desk's folders. */
const personalHome = () =>
  join(settings().desk?.agentsRepo ?? DESK_AGENT_FOLDERS, "personal");
/** What the Personal agent's home holds until direction writes its rules (his word of 20 Nov 2026). */
const PERSONAL_RULES_PLACEHOLDER =
  "The rules of this agent are being written.\n";

/** Writes a new active registered agent runtime profile (`project` is always null: no project ownership). Its id and folder. */
export function insertAgent(
  db: Desk["db"],
  a: {
    brief: string;
    effort?: string;
    folder?: string;
    model?: string;
    name?: string;
    project?: string;
    role?: AgentRole;
    runtime: string;
  }
) {
  const id = newId("agt");
  const folder = a.folder ?? join(DESK_AGENT_FOLDERS, id);
  db.run(
    "insert into agent (id, brief, runtime, folder, model, effort, project, name, role, status, created_at) values (?, ?, ?, ?, ?, ?, null, ?, ?, 'active', ?)",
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
 * Registers an agent on his words (`insertAgent`), with its own assignment (`steps`: on a matter instead): active, its
 * first turn due now, in its standing `role` when it has one (one active or stopped of each: the store refuses a
 * second). The Personal agent gets a placeholder `AGENTS.md` in its folder when none is there. Refused while the desk
 * keeps its most agents.
 */
export function register(
  desk: Desk,
  a: Parameters<typeof insertAgent>[1] & { steps?: string[] }
) {
  const { db } = desk;
  if (isFull(db)) {
    throw new Error("Not done: the desk keeps 50 agents active at most.");
  }
  const { folder, id } = db.transaction(() => {
    const made = insertAgent(db, {
      ...a,
      folder: a.folder ?? (a.role === "personal" ? personalHome() : undefined),
    });
    openAssignment(desk, made.id, { openedBy: "owner", steps: a.steps });
    return made;
  })();
  const rules = join(folder, "AGENTS.md");
  if (a.role === "personal" && !existsSync(rules)) {
    writeFileSync(rules, PERSONAL_RULES_PLACEHOLDER);
  }
  return id;
}

/** Withdraws the open cards of assignment `s`, or of every assignment of its agent when `s` names none (the desk asked them, as `desk`): it closed or its agent stopped, so no answer could reach them. */
export async function withdrawOpenDecisions(
  db: Desk["db"],
  s: { agent_id: string; id?: string },
  why: string
) {
  for (const d of assignmentDecisionsOf(db, s, agentQuestionsNow())) {
    if (isPending(d)) {
      // As the agent that asked it, a folded card's included: the desk checked it is this assignment's.
      // biome-ignore lint/performance/noAwaitInLoops: one append at a time
      await requestDecision(DESK_AGENT, {
        agent: d.agent,
        why,
        withdraw: d.id,
      });
    }
  }
}

/** Marks the desk turn running on assignment `s`, if any, as heard from now, and how it ends (`outcome`) when given: a turn on another assignment of its agent is never touched. */
function heard(
  { db }: Desk,
  s: Pick<AssignmentRow, "agent_id" | "id">,
  outcome?: "waited" | "finished"
) {
  db.run(
    "update turn set heard_at = ?, outcome = coalesce(?, outcome) where agent_id = ? and assignment_id = ? and ended_at is null",
    [clock().toISOString(), outcome ?? null, s.agent_id, s.id]
  );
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
      heard(desk, cur, "waited");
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
    heard(desk, s, "finished");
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
  heard(desk, s);
}

/**
 * `request_decision`: asks him as the desk, stamped with the agent's id and its session's link first, one open card
 * per matter (cards on other matters, or on none, never wait on it), filed under the assignment holding its subject's matter (`decisionHomeOf`, the woken one or another of its
 * agent's) and never on a step another assignment of its agent is anchored on (`siblingOn`); or withdraws one of this
 * assignment's own cards. `requestDecision` checks the rest, then hands the card's write to the desk's claim, which
 * writes it in one transaction with the row saying it is that assignment's (`card`, read by `assignmentOfDecision`) and, on a
 * matter, the anchor on the subject Life stores (a matter's id is stored as one of its steps): all or, when any fails,
 * none, so no other ask's anchor is ever taken back. The line names its assignment and matter, so a stop between the
 * line and the commit leaves the card its owner; never an anchor alone.
 */
export async function askDecision(
  desk: Desk,
  s: AssignmentRow,
  { keep, withdraw, why, ...ask }: z.infer<typeof DecisionRequest>,
  /** The door's: the preview's digest the agent saw, or null; the card is asked only on its match (`DecisionPreview`). */
  seen?: string | null
) {
  const { db } = desk;
  const id = s.agent_id;
  heard(desk, s);
  const isMine = (card?: string, of = s) =>
    assignmentDecisionsOf(db, of, agentQuestionsNow()).some(
      (d) => d.id === card
    );
  if (withdraw) {
    const card = assignmentDecisionsOf(db, s, agentQuestionsNow()).find(
      (d) => d.id === withdraw
    );
    if (!card) {
      throw new Error(
        `Not done: ${withdraw} is not a card of this turn's assignment (${s.id}).`
      );
    }
    return requestDecision(DESK_AGENT, { agent: card.agent, why, withdraw });
  }
  if (keep) {
    const held = agentQuestionsNow().find((d) => d.id === keep)?.contests;
    if (!isMine(held)) {
      throw new Error(`Not done: ${keep} waits on no decision of ${s.id}.`);
    }
    return requestDecision(DESK_AGENT, { agent: id, keep, why });
  }
  const { home, matter, subject } = await decisionHomeOf(db, s, ask.subject);
  const steps = anchorsOf(db, home.id);
  const { link, project } = agentOf(db, id) ?? {};
  // He never answered: any agent's card that lapsed, and this assignment's own it withdrew (one Life withdrew is not his silence).
  const all = agentQuestionsNow();
  const own = new Set(assignmentDecisionsOf(db, home, all).map((d) => d.id));
  const { instructions, problem, sourceVersions } = agentDecisionOf(
    ask,
    all
      .map((d) => ({ ...d, state: askerStateOf(d, clock()) }))
      .filter((d) => d.state === "lapsed" || own.has(d.id)),
    { isAsked: home.opened_by === "owner", matter, project }
  );
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  const claim = (
    on: string | undefined,
    onMatter: string | undefined,
    decision: string,
    merging: string | undefined,
    write: (stamps: { assignment: string; sourceVersions?: string }) => void
  ) => {
    if (merging && !isMine(merging, home)) {
      throw new Error(`Not done: ${merging} is no decision of ${home.id}.`);
    }
    // One card at a time per matter, checked after every await; a merge's own card goes with it. Independent work
    // never waits on another's card (the tax card withdrawn for a bill's, 28 Nov 2026). Its assignment may have closed
    // or moved to another agent while the ask was read.
    const now = assignmentOf(db, home.id);
    if (!now || now.closed_at || now.agent_id !== home.agent_id) {
      throw new Error(`Not done: ${home.id} closed or moved; ask again.`);
    }
    const open =
      onMatter &&
      pendingDecisionsOf(db, home).find(
        // One past its deadline frees the slot: a new card on its matter takes its place (`supersededBy`).
        (d) =>
          d.matter === onMatter &&
          d.id !== merging &&
          askerStateOf(d, clock()) !== "lapsed"
      );
    if (open) {
      throw new Error(
        `Not done: ${id} already asks ${open.id} on this matter; withdraw it or wait for his answer.`
      );
    }
    const sibling = on && siblingOn(db, home, on, onMatter);
    if (sibling) {
      throw new Error(
        `Not done: ${on} is ${sibling}'s, another assignment of yours: ask on it from its own turn.`
      );
    }
    db.transaction(() => {
      db.run(
        "insert into decision_owner (decision_id, assignment_id) values (?, ?)",
        [decision, home.id]
      );
      if ("options" in ask) {
        recordSpendingStopDecision(db, decision, home, ask);
      }
      if (!home.matter_id && steps.length > 0 && on) {
        db.run(
          "insert or ignore into anchor (assignment_id, step, added_at) values (?, ?, ?)",
          [home.id, on, clock().toISOString()]
        );
      }
      write({ assignment: home.id, sourceVersions });
    })();
  };
  return requestDecision(
    DESK_AGENT,
    {
      ...ask,
      agent: id,
      links: [...(link ? [link] : []), ...(ask.links ?? [])],
      ...(subject ? { subject } : {}),
    },
    undefined,
    undefined,
    { claim, instructions, prefer: matter, project, seen }
  );
}

/**
 * `read_decision`: a card in a contest with one of assignment `s`'s, as data: one waiting on its card (`draft.contested`),
 * or its own waiting card (`draft.kept`: the holder's why). Never one of another contest.
 */
export function readCard({ db }: Desk, s: AssignmentRow, id: string) {
  const all = agentQuestionsNow();
  const mine = new Set(assignmentDecisionsOf(db, s, all).map((x) => x.id));
  const d = all.find((x) => x.id === id);
  if (!(d && (mine.has(d.id) || mine.has(d.contests ?? "")))) {
    throw new Error(
      `Not done: ${id} is in no contest with a decision of ${s.id}.`
    );
  }
  return {
    asker: d.agent ?? d.asker,
    contests: d.contests ?? null,
    context: d.context,
    draft: d.draft ?? null,
    id,
    kept: d.kept?.why ?? null,
    options: d.options.map((o) => o.label),
    question: d.question,
    replaces: d.replaces ?? null,
    state: d.state,
    title: d.title,
  };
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

const NONE =
  "(none in his directory: find them with `read_chats` and `read_people_and_organizations`, and tell him who or which chat is missing)";

/** A project agent's subject: the project, then its people and chats as his directory holds them (what a wait's `person` and `chat` take). */
async function projectLinesOf(project: string) {
  const line = `Your subject: the project ${project} (\`read_area_page\`). A matter of it that has its own agent is that agent's to draft on.`;
  const { nameOf, truth } = await readPeople();
  const held = projectPeopleAndChatsOf(truth, project);
  if (!held) {
    return line;
  }
  const people = held.people.map(
    (p) =>
      `- ${p.id}: ${p.name}${p.aliases.length ? ` (also: ${p.aliases.join(", ")})` : ""}${p.handles.map((h) => `; ${h.platform} ${h.values.join(", ")}`).join("")}`
  );
  const chats = held.chats.map(
    (c) =>
      `- ${c.key}: ${c.name}${c.isSure ? "" : " (a room id he wrote down: check it against `read_chats` before you wait on it)"}`
  );
  return [
    line,
    "Its people, as his directory holds them (a wait's `person` takes the id):",
    ...(people.length ? people : [NONE]),
    "Its chats (a wait's `chat` takes the key):",
    ...(chats.length ? chats : [NONE]),
    ...communicationStylesOf(
      held.people.map((p) => `person:${p.id}`),
      nameOf
    ),
  ].join("\n");
}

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

/** An assignment's subject as its packet opens: a standing role's (the caretaker's: Life's data, never a matter), else its project's lines on its own assignment, else its matter as read now. */
async function subjectLineOf(
  a: Pick<AgentRow, "project" | "role">,
  isOnProject: boolean,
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
  return isOnProject && a.project
    ? await projectLinesOf(a.project)
    : `Your subject, the matter as read now (\`read_matter\` with ${matter?.id ?? steps[0] ?? "its step"} reads it again):\n${JSON.stringify(matter ?? `No matter holds ${steps.join(", ")} now.`)}`;
}

/**
 * `read_packet`: what a fresh session starts from: its one matter as read now (`oneMatter`: where it stands, its goal and
 * next step, its steps so far), or its project; then each project's context (`projectContextOf`), the brief, the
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
  const isOnProject = !s.matter_id && steps.length === 0 && a.project !== null;
  const truth = await loadTruth();
  const { book, ids, matter, situations } = await readPacketMatter(
    steps,
    a.project,
    isOnProject,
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
    await subjectLineOf(a, isOnProject, matter, steps),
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
