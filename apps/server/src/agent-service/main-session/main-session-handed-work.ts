import type {
  AgentRow,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  agentWaitOf,
  openAssignmentsOf,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import type { HandedKind } from "../../agent-service-reads/agent-service-turn-reads";
import {
  estimateOf,
  nextOfHanded,
  RESULT_ARRIVES,
} from "../../agent-service-reads/agent-service-turn-reads";
import { ownAssignmentOf } from "../../agent-service-reads/assignment-reads";
import {
  activeAssignmentOfMatter,
  stoppedCarrierOf,
} from "../../agent-service-reads/matter-wake-reads";
import {
  runtimeBlocksOf,
  shortNameOf,
} from "../../agent-service-reads/move-read";
import {
  currentSubjectOf,
  hasBegunOnSubject,
  hasCurrentWait,
  isClosedSubject,
  readIsHeld,
} from "../../agent-service-reads/requested-work";
import {
  handedActivityOf,
  handedWorkOfEntry,
} from "../../agent-service-reads/thread-activity-reads";
import { threadEntryOf } from "../../agent-service-reads/thread-reads";
import { lastTurns } from "../../agent-service-reads/turn-event-reads";
import { requestedWorkSince } from "../../core/settings";
import { entryId } from "../../host/acts/change-todo-item";
import { conversationAroundOf } from "../../host/life-thread/life-thread";
import { readLedgerAskById } from "../../memory/ledger/ledger-store";
import { readIsDirect } from "../../memory/matters/matter-direct";
import { renderMatterDocument } from "../../memory/matters/matter-document";
import {
  isClosingMatter,
  isOpenMatter,
} from "../../memory/matters/matter-events";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import {
  readScopeOfMatter,
  scopeRefusalOf,
} from "../../memory/matters/matter-scope";
import { activeWaitsOfMatter } from "../../records/matter-event";
import {
  presentPrePromptRefusal,
  stoppedOutcomeOf,
} from "../../wire/main-session-wire";
import { stopAndSettleOpenTurn } from "../agent-turns/recover-agent-turns";
import {
  endAssignment,
  openAssignment,
  tellAssignment,
} from "../assignments/assignment-writes";
import { assignmentWakeOf, isHoldingHisWords } from "../contracts/wake-rule";
import { pendingOwnerRequestsOf } from "../owner-requests/owner-request-asks";
import { spendingGateOf } from "../owner-requests/spending-stop";
import { runtimeRefusalOf } from "../runtimes/runtime-for";
import type { AgentService } from "../store/agent-service-writes";
import { markHandedStopped } from "../store/handed-results";
import { postLiveActivities } from "./live-activities";
import { askAssignment, QUESTION_WAIT } from "./main-questions";
import { durationOf } from "./main-session-prompt";
import {
  askLifeRefOf,
  entryOfTurn,
  eyesOn,
  hisWordsEntryOf,
  turnsIn,
} from "./main-session-turn-state";

// A receipt binds a retry to the original handoff, even after a restart.
const handoffOf = (
  agentService: AgentService,
  agent: string,
  turn: number | undefined,
  { place, to, words }: { place: string; to: string | undefined; words: string }
): { destination: string; ref: string } => {
  // The action and serialized argument order identify existing receipts.
  const receipt = (destination?: string): { ref: string } => ({
    ref: askLifeRefOf(agentService, turn, "tell_agent", {
      agent,
      to: destination,
      words,
    }),
  });
  if (
    requestedWorkSince() !== undefined &&
    !agentOf(agentService.db, agent)?.role
  ) {
    const { ref } = receipt();
    const prior = readLedgerAskById(entryId(ref, "ask", ""))?.after.to;
    if (typeof prior === "string" && (to === undefined || prior === to)) {
      return { destination: prior, ref };
    }
    if (to === undefined) {
      return {
        destination: openAssignment(agentService, agent, { openedBy: "owner" }),
        ref,
      };
    }
  }
  return {
    destination: place,
    ...receipt(place),
  };
};

// Ask Life's handed-work and assignment-read agent tool server helpers (`forward_owner_ask_to_agent`, `read_assignment`): routes his words or
// questions to an active agent's open assignment and reads an assignment's record as data.

/** Why `agent` takes no handoff (missing, built-in role, stopped or ended), or nothing. */
function notActiveOf({ db }: AgentService, agent: string) {
  const a = agentOf(db, agent);
  if (a === null) {
    return {
      error: `Not done: no registered agent "${agent}" found. Call \`read_registered_agents\` to list active workers, or start one with \`change_registered_agent\` (\`start\`).`,
    };
  }
  if (a.role !== null) {
    return {
      error: `Not done: ${agent} is a built-in role (${a.role}), not a worker agent you can hand work to. Call \`read_registered_agents\` to pick an active worker, or start one with \`change_registered_agent\` (\`start\`).`,
    };
  }
  if (a.status === "stopped") {
    return {
      error: `Not done: ${agent} is stopped. Resume it with \`change_registered_agent\` (\`resume\`) or start a new worker (\`start\`).`,
    };
  }
  if (a.status !== "active") {
    return {
      error: `Not done: ${agent} is ${a.status}, not active. Start a new worker with \`change_registered_agent\` (\`start\`), or call \`read_registered_agents\` for active workers.`,
    };
  }
  return undefined;
}

/**
 * Where his words to agent `agent` go: `to` when given (one of its open assignments), else its own, else the one it
 * works on now; or why not (an agent not active, the main session itself, an assignment it does not hold open).
 */
function placeOf(agentService: AgentService, agent: string, to?: string) {
  const refused = notActiveOf(agentService, agent);
  if (refused) {
    return refused;
  }
  const open = openAssignmentsOf(agentService.db, agent);
  if (to !== undefined && to !== "" && !open.some((s) => s.id === to)) {
    return { error: `Not done: ${to} is not an open assignment of ${agent}.` };
  }
  return (
    to ??
    ownAssignmentOf(agentService.db, agent) ??
    open[0]?.id ?? { error: `Not done: ${agent} holds no open assignment.` }
  );
}

/**
 * Where his words on matter `matter` (open or closing) go for `agent`, read only: `held`, the matter's open assignment
 * (`to`, when given, must be it), or none when one is to be opened on it; or why not (an unknown, closed or merged
 * matter, or one another agent, stopped or not, carries).
 */
function matterWorkPlaceOf(
  { db }: AgentService,
  agent: string,
  matter: string,
  to?: string
): { held: string | undefined } | { error: string } {
  const m = readMatterById(matter);
  const into = readMergedInto()(matter);
  if (into !== matter) {
    return {
      error: `Not done: ${matter} was merged into ${into}: pass \`matter\` ${into}.`,
    };
  }
  if (!(m && (isOpenMatter(m) || isClosingMatter(m)))) {
    return {
      error: `Not done: ${matter} is not an open matter. Check the id with \`read_matters\`, or omit \`matter\`.`,
    };
  }
  const stopped = stoppedCarrierOf(db, matter);
  if (stopped !== undefined) {
    return {
      error: `Not done: ${matter} is carried by stopped agent ${stopped}: resume it, or hand the matter over (\`change_registered_agent\`), first.`,
    };
  }
  const held = activeAssignmentOfMatter(db, matter);
  if (held && held.agent_id !== agent) {
    return {
      error: `Not done: ${matter} is carried by agent ${held.agent_id}: hand it to that agent.`,
    };
  }
  if (to !== undefined && to !== held?.id) {
    return {
      error: `Not done: ${to} is not ${matter}'s open assignment: omit \`to\`.`,
    };
  }
  return { held: held?.id };
}

/**
 * His words `said` (found in his ask) to agent `agent`, from the main session's `forward_owner_ask_to_agent`: one ask of the agent service in the
 * ledger with the assignment they go `to` (`to` when given, one of its open ones; else its own, else the one it
 * works on now), which the spoken-ask intake places there (`toldPlaceOf`) and the agent reads as data
 * (`read_forwarded_owner_ask`). Refused for an agent not active, the main session itself, or an assignment it does not hold open.
 * Its ref is made from the place they go (`askLifeRefOf` on main session turn `turn`), so the same words to the same
 * place in one ask are told once, however `to` named it. Work handed on is kept with its `kind` on his thread entry
 * and on the ask (`after.entry`, `after.kind`: `recordToldWork`, for `estimateOf`, the item under way and `promote`), with
 * Life's eyes on his words. `context` is Life's own note for the agent, kept beside his words, never in them.
 */
export async function forwardOwnerAskToAgent(
  agentService: AgentService,
  agent: string,
  said: string,
  turn: number | undefined,
  to?: string,
  kind: HandedKind = "other",
  reportsTo?: string,
  matter?: string,
  context?: string,
  interrupt?: boolean
) {
  const { db } = agentService;
  if (interrupt === true && (to === undefined || to === "")) {
    return {
      error: "Not done: `interrupt` requires `to` naming an open assignment.",
    };
  }
  const initialRefusal = notActiveOf(agentService, agent);
  if (initialRefusal) {
    return initialRefusal;
  }
  const initialRuntime = agentOf(db, agent)?.runtime ?? "";
  const blocked = await runtimeRefusalOf(agentService, initialRuntime);
  // The runtime probe can outlive the ask. Recheck both ends before opening any work.
  const ownerTurn = turn === undefined ? undefined : turnsIn(db).get(turn);
  if (
    !ownerTurn ||
    ownerTurn.isStopped === true ||
    ownerTurn.isSettling === true
  ) {
    return { error: "Not done: the asking turn has ended." };
  }
  const activeRefusal = notActiveOf(agentService, agent);
  if (activeRefusal) {
    return activeRefusal;
  }
  const answering =
    reportsTo === undefined ? undefined : assignmentOf(db, reportsTo);
  if (
    answering === null ||
    (answering !== undefined && answering.closed_at !== null)
  ) {
    return {
      error: `Not done: ${reportsTo} is not another open assignment that can take the result.`,
    };
  }
  const currentRuntime = agentOf(db, agent)?.runtime ?? "";
  if (currentRuntime !== initialRuntime) {
    return {
      error:
        "Not done: the agent changed runtimes. Check its current assignment.",
    };
  }
  if (blocked !== undefined) {
    return {
      error: `Not done: ${presentPrePromptRefusal(blocked.refusal).text}`,
    };
  }
  let target = to;
  if (matter !== undefined) {
    const outOfScope = scopeRefusalOf(
      readScopeOfMatter(matter),
      currentRuntime
    );
    const on =
      outOfScope !== undefined
        ? {
            error: `Not done: ${outOfScope}. Hand it to an agent on an allowed program, or start one there.`,
          }
        : matterWorkPlaceOf(agentService, agent, matter, target);
    if ("error" in on) {
      return on;
    }
    // Everything checked: only now is work opened on the matter.
    target =
      on.held ??
      openAssignment(agentService, agent, { matter, openedBy: "owner" });
  }
  const place = placeOf(agentService, agent, target);
  if (typeof place !== "string") {
    return place;
  }
  const { destination, ref } = handoffOf(agentService, agent, turn, {
    words: said,
    place,
    to: target,
  });
  if (reportsTo !== undefined && reportsTo === destination) {
    return {
      error: `Not done: ${reportsTo} is not another open assignment that can take the result.`,
    };
  }
  const told = handOn(agentService, destination, said, kind, {
    context,
    entry:
      entryOfTurn(agentService, turn) === undefined
        ? undefined
        : (hisWordsEntryOf(agentService, turn, said) ?? undefined),
    matter,
    ref,
    reportsTo,
  });
  let interrupted = false;
  if (interrupt === true) {
    const running = openTurn(db, agent);
    if (running?.assignment_id === destination) {
      interrupted = await stopAndSettleOpenTurn(
        agentService,
        agent,
        "cut",
        running
      );
    }
  }
  eyesOn(agentService, turn);
  const kept = readLedgerAskById(told)?.after.context;
  return {
    agent,
    ask: told,
    assignment: destination,
    ...(context !== undefined &&
      kept !== context && {
        context:
          "not added: these words were already handed here with an earlier note",
      }),
    ...(interrupted ? { interrupted: true } : {}),
    kind,
    next: nextOfHanded(db, agent, destination),
    ...(kind === "redraft"
      ? { newCard: "none yet: nothing waits for his approval until it asks" }
      : {}),
    result:
      reportsTo !== undefined && reportsTo !== ""
        ? `goes to ${reportsTo}, which answers for the whole`
        : RESULT_ARRIVES,
    state: "handed",
    usually_takes: durationOf(estimateOf(db, kind)),
  };
}

/**
 * His words `said` handed to assignment `place`: one ask of the agent service in the ledger under `ref` (so the same words to the
 * same place are told once), kept with its `kind` on his thread entry `entry` (`recordToldWork`). Does not withdraw
 * pending drafts automatically; explicit draft edits (`editDraftByHand` / `askRevision` / `revises`) target only their own card.
 */
function handOn(
  agentService: AgentService,
  place: string,
  said: string,
  kind: HandedKind,
  {
    context,
    entry,
    matter,
    ref,
    reportsTo,
  }: {
    context?: string;
    entry: number | undefined;
    matter?: string;
    ref: string;
    reportsTo?: string;
  }
) {
  return tellAssignment(agentService, place, said, {
    context,
    entry,
    kind,
    matter,
    ref,
    reportsTo,
  });
}

/**
 * His question `said` (found in his ask) to agent `agent` about its work, from the main session's `forward_owner_ask_to_agent` with kind
 * `question` on its turn `turn`: asked of its assignment (`placeOf`, `askAssignment`). With `waitMs <= 0` (the default,
 * `QUESTION_WAIT`), returns an immediate receipt (`waiting: false`, `delivery: "owner_thread"`) and delivers the reply
 * later as an entry following his ask; with a positive `waitMs`, waits up to that bound and returns the reply inline
 * if it arrives in time. Returns `reply: null` if he deleted his ask meanwhile: the question is withdrawn.
 */
export async function askAgent(
  agentService: AgentService,
  agent: string,
  said: string,
  turn: number | undefined,
  to?: string,
  matter?: string,
  waitMs = QUESTION_WAIT
) {
  let target = to;
  if (matter !== undefined) {
    const on =
      notActiveOf(agentService, agent) ??
      matterWorkPlaceOf(agentService, agent, matter, target);
    if ("error" in on) {
      return on;
    }
    if (on.held === undefined) {
      return {
        error: `Not done: no work on ${matter} to ask about: hand it the work instead (omit \`kind: question\`).`,
      };
    }
    target = on.held;
  }
  const place = placeOf(agentService, agent, target);
  if (typeof place !== "string") {
    return place;
  }
  const entry =
    entryOfTurn(agentService, turn) === undefined
      ? null
      : (hisWordsEntryOf(agentService, turn, said) ?? null);
  const asked = askAssignment(agentService, place, said, entry);
  if ("error" in asked) {
    return asked;
  }
  if (waitMs <= 0) {
    asked.late();
    return {
      assignment: place,
      delivery: "owner_thread",
      question: asked.id,
      reply: null,
      waiting: false,
      why: "Asked asynchronously: don't sleep or poll. Answer from its record (`read_assignment`) if needed and say its agent's reply will follow on the owner's thread.",
    };
  }
  const reply = await Promise.race([
    asked.reply,
    Bun.sleep(waitMs).then(() => undefined),
  ]);
  if (reply === null) {
    return {
      assignment: place,
      reply: null,
      why: "He deleted the ask this question came from: it is withdrawn, say nothing of it.",
    };
  }
  if (reply !== undefined) {
    return { assignment: place, reply };
  }
  asked.late();
  return {
    assignment: place,
    delivery: "owner_thread",
    question: asked.id,
    reply: null,
    waiting: false,
    why: "No reply within the wait: don't sleep or poll. Answer from its record (`read_assignment`) and say its agent's reply will follow on the owner's thread.",
  };
}

/**
 * Actual pickup state of assignment `s` for Ask Life (`read_assignment`): distinguishes running, picked_up, waiting,
 * pending (never started or holds unread owner words), blocked (stopped agent, closed matter, runtime block, spending
 * approval card, or owner hold), and closed.
 */
function assignmentPickupOf(
  db: AgentService["db"],
  a: AgentRow,
  s: AssignmentRow,
  hasWait: boolean
) {
  const [latest] = lastTurns(db, s.id, 1);
  const lastTurn = latest
    ? {
        at: latest.ended_at ?? latest.started_at,
        begun: latest.begun_at !== null,
        outcome: latest.outcome,
      }
    : null;
  const unreadOwnerAsk = s.closed_at === null && isHoldingHisWords(db, s);
  if (s.closed_at !== null && s.closed_at !== "") {
    return { lastTurn, pickup: "closed" as const, unreadOwnerAsk: false };
  }
  const running = openTurn(db, a.id);
  if (running?.assignment_id === s.id && running.begun_at !== null) {
    return { lastTurn, pickup: "running" as const, unreadOwnerAsk };
  }
  const isHeld = readIsHeld();
  const wake = assignmentWakeOf(db, s, isHeld, readIsDirect());
  const runtimeBlock = runtimeBlocksOf(db)[a.runtime];
  let blocked: string | undefined;
  if (a.status !== "active") {
    blocked = `agent is ${a.status}`;
  } else if (isClosedSubject(s)) {
    blocked = "its matter is closed";
  } else if (typeof runtimeBlock === "string" && runtimeBlock.length > 0) {
    blocked = "runtime is currently blocked";
  } else if (
    wake &&
    spendingGateOf(db, s, {
      cause: wake.cause,
      isHisAnswer: wake.rank === 0,
    }) === "waits"
  ) {
    blocked = "waiting for owner approval on spending limit card";
  } else if (isHeld(s) && !wake) {
    blocked = "owner is handling this matter";
  }
  if (blocked !== undefined) {
    return { blocked, lastTurn, pickup: "blocked" as const, unreadOwnerAsk };
  }
  if (unreadOwnerAsk || !hasBegunOnSubject(db, s)) {
    return {
      ...(running && running.assignment_id !== s.id
        ? { busyOn: running.assignment_id }
        : {}),
      lastTurn,
      pickup: "pending" as const,
      unreadOwnerAsk,
    };
  }
  return {
    lastTurn,
    pickup:
      wake !== null || hasWait ? ("waiting" as const) : ("picked_up" as const),
    unreadOwnerAsk,
  };
}

/**
 * `read_assignment`: what Life records of assignment `id`, for a question about its matter before its agent is asked:
 * its agent, its matter, whether it is open, its actual pickup vs pending/blocked state, its wait and why, its open
 * cards and its notes, all as data.
 */
export function assignmentRecordOf({ db }: AgentService, id: string) {
  const s = assignmentOf(db, id);
  const a = s && agentOf(db, s.agent_id);
  if (!(s && a)) {
    return {
      error: `Not done: ${id} is not a known assignment (pass an \`asg_…\` id from a forward receipt or answered question; use \`read_matter\` or \`read_registered_agents\` to look up open work).`,
    };
  }
  if (a.role !== null) {
    return {
      error: `Not done: ${id} belongs to built-in role ${a.role}, not a worker assignment (pass a worker \`asg_…\` id from a forward receipt or \`read_registered_agents\`).`,
    };
  }
  const stored =
    s.matter_id !== null && s.matter_id !== ""
      ? readMatterById(readMergedInto()(s.matter_id))
      : undefined;
  const direct = agentWaitOf(a, s);
  const waits = [
    ...(stored && isOpenMatter(stored)
      ? activeWaitsOfMatter(stored).map(([waitId, w]) => ({
          matter: stored.id,
          id: waitId,
          reason: w.expects,
          until: w.until,
          triggers: w.triggers,
          since: w.since,
          control: stored.control,
        }))
      : []),
    ...(direct && !direct.isDefault && hasCurrentWait(db, s)
      ? [
          {
            assignment: s.id,
            reason: direct.reason,
            until: direct.until,
            triggers: direct.events,
          },
        ]
      : []),
  ];
  return {
    agent: shortNameOf(a),
    cards: pendingOwnerRequestsOf(db, s).map((d) => d.id),
    closed:
      s.closed_at !== null && s.closed_at !== ""
        ? {
            at: s.closed_at,
            outcome: s.outcome,
            ...(s.why_not_started !== null && s.why_not_started !== ""
              ? { whyNotStarted: s.why_not_started }
              : {}),
          }
        : null,
    matter: s.matter_id,
    notes: stored ? renderMatterDocument(stored) || null : null,
    ...assignmentPickupOf(db, a, s, waits.length > 0),
    waits,
  };
}

/** `read_assignment_origin_conversation`: the talk around his thread entry `entry` (`conversationAroundOf`), only when it was handed to one of this agent's assignments. Data, never his word for an act. */
export function readAssignmentOriginConversation(
  { db }: AgentService,
  s: Pick<AssignmentRow, "agent_id" | "id">,
  entry: number
) {
  const since = requestedWorkSince();
  const handed = db.query(
    `select 1 from handed_work h join assignment s on s.id = h.assignment_id
       where h.entry_id = ?1 and s.agent_id = ?2
       and (?3 = '' or (s.id = ?4 and h.rowid > ?5 and julianday(h.handed_at) >= julianday(?3)))`
  );
  const start = currentSubjectOf(db, s.id)?.handed ?? 0;
  const isHanded = (id: number): boolean =>
    Boolean(handed.get(id, s.agent_id, since ?? "", s.id, start));
  return isHanded(entry)
    ? {
        entries: conversationAroundOf(db, entry).filter(
          (e) => since === undefined || isHanded(e.id)
        ),
      }
    : { error: `Not done: entry ${entry} was not handed to you.` };
}

/**
 * His Undo on one under-way handed work row (`ask_life` `stop: true` + `handed: { entry, kind }`): closes each open
 * assignment handed from `entry` with `kind`, stops its running turn (if any), and marks its handed record stopped so
 * no result is owed and the thread read shows the stopped outcome. Safe to repeat once stopped.
 */
export async function stopHandedWork(
  agentService: AgentService,
  entry: number,
  kind: HandedKind
): Promise<{ outcome: string } | { why: string }> {
  const { db } = agentService;
  if (!threadEntryOf(db, entry)) {
    return { why: "Nothing matching is under way." };
  }
  const matching = handedWorkOfEntry(db, entry).filter((h) => h.kind === kind);
  if (matching.length === 0) {
    return { why: "Nothing matching is under way." };
  }
  const outcome = stoppedOutcomeOf(kind);
  const openAssignments = matching.flatMap((h) => {
    const s = assignmentOf(db, h.assignment_id);
    return s && s.closed_at === null ? [s] : [];
  });
  if (openAssignments.length === 0) {
    if (matching.every((h) => handedActivityOf(db, entry, h) === "stopped")) {
      return { outcome };
    }
    return { why: "That work has already finished." };
  }
  for (const s of openAssignments) {
    const open = openTurn(db, s.agent_id);
    await endAssignment(agentService, s, "stopped by owner", (txDb) => {
      markHandedStopped(txDb, entry, s.id, kind);
    });
    if (open?.assignment_id === s.id) {
      await stopAndSettleOpenTurn(agentService, s.agent_id, { ok: true }, open);
    }
  }
  void postLiveActivities(db);
  return { outcome };
}
