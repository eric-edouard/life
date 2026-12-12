import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openAssignmentOfMatter,
  openAssignmentsOf,
  readNotes,
} from "../../agent-service-reads/agent-service-read";
import type { HandedKind } from "../../agent-service-reads/agent-service-turn-reads";
import { shortNameOf } from "../../agent-service-reads/move-read";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { conversationAroundOf } from "../../host/owner-requests/life-thread";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import type {
  MainSessionAnswer,
  MainSessionAsk,
  MainSessionLine,
} from "../../wire/main-session-wire";
import { tellAssignment } from "../assignments/assignment-writes";
import { ownAssignmentOf } from "../assignments/role-agents";
import { pendingOwnerRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import { askAssignment, QUESTION_WAIT } from "./main-questions";
import { askMainSession, isAsking, storedAnswerOf } from "./main-session";
import { askLifeRefOf, entryOfTurn, eyesOn } from "./main-session-turn-state";
import { answerEntry, openEntry } from "./thread-entries";

// Ask Life's handed-work and assignment-read agent tool server helpers (`forward_owner_ask_to_agent`, `read_assignment`): routes his words or
// questions to an active agent's open assignment and reads an assignment's record as data.

/**
 * Where his words to agent `agent` go: `to` when given (one of its open assignments), else its own, else the one it
 * works on now; or why not (an agent not active, the main session itself, an assignment it does not hold open).
 */
function placeOf(agentService: AgentService, agent: string, to?: string) {
  const a = agentOf(agentService.db, agent);
  if (a?.status !== "active" || a.role === "main") {
    return { error: `Not done: ${agent} is not an active agent of his.` };
  }
  const open = openAssignmentsOf(agentService.db, agent);
  if (to && !open.some((s) => s.id === to)) {
    return { error: `Not done: ${to} is not an open assignment of ${agent}.` };
  }
  return (
    to ??
    ownAssignmentOf(agentService.db, agent) ??
    open[0]?.id ?? { error: `Not done: ${agent} holds no open assignment.` }
  );
}

/**
 * His words `said` (found in his ask) to agent `agent`, from the main session's `forward_owner_ask_to_agent`: one ask of the agent service in the
 * ledger with the assignment they go `to` (`to` when given, one of its open ones; else its own, else the one it
 * works on now), which the spoken-ask intake places there (`toldPlaceOf`) and the agent reads as data
 * (`read_forwarded_owner_ask`). Refused for an agent not active, the main session itself, or an assignment it does not hold open.
 * Its ref is made from the place they go (`askLifeRefOf` on main session turn `turn`), so the same words to the same
 * place in one ask are told once, however `to` named it. Work handed on is kept with its `kind` on his thread entry
 * and on the ask (`after.entry`, `after.kind`: `recordToldWork`, for `estimateOf`, the item under way and `promote`), with
 * Life's eyes on his words.
 */
export async function tellAgent(
  agentService: AgentService,
  agent: string,
  said: string,
  turn: number | undefined,
  to?: string,
  kind: HandedKind = "other"
) {
  const place = placeOf(agentService, agent, to);
  if (typeof place !== "string") {
    return place;
  }
  const told = await handOn(agentService, place, said, kind, {
    entry: entryOfTurn(agentService, turn),
    ref: askLifeRefOf(agentService, turn, "tell_agent", {
      agent,
      to: place,
      words: said,
    }),
  });
  eyesOn(agentService, turn);
  return { agent, ask: told, assignment: place, kind, state: "handed" };
}

/**
 * His words `said` handed to assignment `place`: one ask of the agent service in the ledger under `ref` (so the same words to the
 * same place are told once), kept with its `kind` on his thread entry `entry` (`recordToldWork`); a redraft withdraws
 * its matter's pending cards at once. The ask's id.
 */
async function handOn(
  agentService: AgentService,
  place: string,
  said: string,
  kind: HandedKind,
  { entry, ref }: { entry: number | undefined; ref: string }
) {
  const id = tellAssignment(agentService, place, said, { entry, kind, ref });
  if (kind === "redraft") {
    await withdrawStaleDrafts(agentService, place);
  }
  return id;
}

/**
 * His words in matter `matter`'s conversation (`ask_life` with `matter`): with a worker, told to it, the open
 * assignment on it, never routed by meaning and with no main session turn: a change he asks while one of its cards holds
 * a draft (`redraft`, which withdraws it), else `other`. His thread entry keeps them under his ask's key, so a retry
 * tells once. With none, they are an ask about that matter, answered like any (`askMainSession`, its lines `hear`d):
 * his word on a matter always changes it, never a dead end (4 Dec 2026).
 */
export async function tellMatter(
  agentService: AgentService,
  ask: MainSessionAsk & { matter: string; words: string },
  hear: (l: MainSessionLine) => void
): Promise<MainSessionAnswer> {
  const s = openAssignmentOfMatter(
    agentService.db,
    readMergedInto()(ask.matter)
  );
  const a = s && agentOf(agentService.db, s.agent_id);
  // An ask still under way stays one, even once a worker began on the matter meanwhile.
  if (
    !(s && a?.status === "active") ||
    (ask.key && isAsking(agentService, ask.key))
  ) {
    return await askMainSession(
      agentService,
      { ...ask, screen: ask.screen ?? { open: ask.matter } },
      hear
    );
  }
  const stored = ask.key
    ? storedAnswerOf(agentService.db, ask.key, ask)
    : undefined;
  if (stored && "kind" in stored) {
    return stored;
  }
  const entry = stored?.entry ?? openEntry(agentService.db, ask);
  const isDrafting = pendingOwnerRequestsOf(agentService.db, s).some(
    (d) => d.draft !== undefined
  );
  await handOn(
    agentService,
    s.id,
    ask.words,
    isDrafting ? "redraft" : "other",
    {
      entry,
      ref: `tell-life:entry:${entry}:tell_matter`,
    }
  );
  const name = shortNameOf(a);
  const text = `Told the ${name} agent.`;
  answerEntry(agentService.db, entry, { refs: [], text });
  return {
    acts: [{ agent: name, kind: "agent", told: ask.words }],
    entry,
    kind: "reply",
    refs: [],
    text,
  };
}

/** Why the agent service withdraws a card he asked to change: the old draft can no longer be sent, the redraft asks afresh. */
export const CHANGE_ASKED = "he asked for a change; the new draft follows";

/**
 * His ask for a change withdraws the pending cards of matter assignment `id` on its matter, so the draft he asked to change
 * is never sent and its redraft is a fresh card he approves. ponytail: an agent's own assignment (no matter) keeps its
 * cards, its words naming no card; 6b's draft revisions name the card.
 */
async function withdrawStaleDrafts(agentService: AgentService, id: string) {
  const s = assignmentOf(agentService.db, id);
  if (!s?.matter_id) {
    return;
  }
  // A card's matter is read where it is now (`agentQuestionsNow`): the assignment's id too, so a fold keeps them equal.
  const matter = readMergedInto()(s.matter_id);
  for (const d of pendingOwnerRequestsOf(agentService.db, s)) {
    if (d.matter === matter) {
      // biome-ignore lint/performance/noAwaitInLoops: one append at a time
      await submitOwnerRequest(AGENT_SERVICE_ID, {
        agent: d.agent,
        why: CHANGE_ASKED,
        withdraw: d.id,
      });
    }
  }
}

/**
 * His question `said` (found in his ask) to agent `agent` about its work, from the main session's `forward_owner_ask_to_agent` with kind
 * `question` on its turn `turn`: asked of its assignment (`placeOf`, `askAssignment`); its reply, read as data, once the
 * agent answers within `QUESTION_WAIT`, else none: the main session answers from the record, and the reply lands later
 * as an entry following his ask. None either when he deleted his ask meanwhile: the question is withdrawn.
 */
export async function askAgent(
  agentService: AgentService,
  agent: string,
  said: string,
  turn: number | undefined,
  to?: string
) {
  const place = placeOf(agentService, agent, to);
  if (typeof place !== "string") {
    return place;
  }
  const entry = entryOfTurn(agentService, turn) ?? null;
  const asked = askAssignment(agentService, place, said, entry);
  if ("error" in asked) {
    return asked;
  }
  const reply = await Promise.race([
    asked.reply,
    Bun.sleep(QUESTION_WAIT).then(() => undefined),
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
    reply: null,
    why: "No reply within a minute: answer from its record (`read_assignment`) and say its agent's reply will follow.",
  };
}

/**
 * `read_assignment`: what Life records of assignment `id`, for a question about its matter before its agent is asked:
 * its agent, its matter, whether it is open, its wait and why, its open cards and its notes, all as data.
 */
export function assignmentRecordOf({ db }: AgentService, id: string) {
  const s = assignmentOf(db, id);
  const a = s && agentOf(db, s.agent_id);
  if (!(s && a) || a.role === "main") {
    return { error: `Not done: ${id} is not an assignment of his agents.` };
  }
  return {
    agent: shortNameOf(a),
    cards: pendingOwnerRequestsOf(db, s).map((d) => d.id),
    closed: s.closed_at ? { at: s.closed_at, outcome: s.outcome } : null,
    matter: s.matter_id,
    notes: readNotes(s) || null,
    wait: { reason: s.wait_reason, until: s.wait_until },
  };
}

/** `read_assignment_origin_conversation`: the talk around his thread entry `entry` (`conversationAroundOf`), only when it was handed to one of this agent's assignments. Data, never his word for an act. */
export function readHandedConversation(
  { db }: AgentService,
  s: Pick<AssignmentRow, "agent_id">,
  entry: number
) {
  const isHanded = db
    .query(
      "select 1 from handed_work h join assignment s on s.id = h.assignment_id where h.entry_id = ? and s.agent_id = ?"
    )
    .get(entry, s.agent_id);
  return isHanded
    ? { entries: conversationAroundOf(db, entry) }
    : { error: `Not done: entry ${entry} was not handed to you.` };
}
