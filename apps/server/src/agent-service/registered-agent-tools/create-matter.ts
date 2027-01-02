import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import {
  forwardedAskReceiptOf,
  readForwardedOwnerAsk,
} from "../../agent-service-reads/forwarded-ask-reads";
import { currentSubjectOf } from "../../agent-service-reads/requested-work";
import { shownEntryOf } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import { loadTruth } from "../../memory/identity/read-truth";
import { appendMatterEvent } from "../../memory/matters/matter-direct";
import { isEligibleForMatterReview } from "../../memory/matters/matter-events";
import {
  readMatterById,
  readMatterByKey,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { GoalText } from "../../records/matter";
import { isOneOfTheFour } from "../../records/matter-event";
import { openAssignment } from "../assignments/assignment-writes";
import {
  askLifeRefOf,
  hisWordsIn,
} from "../main-session/main-session-turn-state";
import { setTurnCredentialSubject } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import { setAssignmentAndTurnMatter } from "../store/agent-session-writes";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

// `create_matter` on the agent tool server (#2443): replaces `promote` and one-off projects with strictly less power.
// Opens a matter directly from the owner's verbatim words (via `said` on a main-session turn, or a received
// `ask.told` event for a worker). Never writes `truth/` and never starts or registers an agent.
// On a worker's direct task (`matter_id === null`), `attach: true` binds this assignment to the opened Matter, and
// `drop_own_matter` lets a worker retract a step-less non-protected Matter it opened itself (owner ruling, 25 Dec 2026).

export interface CreateMatterInput {
  /** A worker's received `ask.told` event id (non-main sessions). */
  ask?: string;
  /** Worker on a direct task (`matter_id === null`) only: bind this assignment to the opened Matter. */
  attach?: boolean;
  /** The outcome inferred from the conversation, distinct from the words authorizing it. */
  goal?: string;
  /** Short plain title shown in lists. */
  name?: string;
  /** People involved (`person:<id>` refs), if any. */
  people?: string[];
  /** Existing project slugs in `truth/` to tag this matter under (read-only; never writes `truth/`). */
  projects?: string[];
  /** Main session only: his own words of this ask, verbatim. */
  said?: string;
}

/** Verifies the owner's verbatim words and raw source ref for `create_matter`. */
function verifiedAskOf(
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  o: CreateMatterInput
): {
  at: string;
  matter?: string;
  origin: "agent" | "ask";
  sourceRef: string;
  words: string;
} {
  if (
    agentToolCapabilitiesOf(agentOf(agentService.db, s.agent_id)).requiresSaid
  ) {
    const words = hisWordsIn(agentService, turn?.id, o.said ?? "");
    return {
      at: clock().toISOString(),
      origin: "ask",
      // One ask can open several (what its look back found): the name tells them apart.
      sourceRef: askLifeRefOf(agentService, turn?.id, "open_matter", {
        name: o.name?.trim().toLowerCase(),
        words,
      }),
      words,
    };
  }
  if (o.ask === undefined || o.ask === "") {
    throw notDone("name `ask`, the `ask.told` event id holding his words.");
  }
  const { at, entry, matter, words } = readForwardedOwnerAsk(
    agentService,
    s,
    o.ask
  );
  if (
    entry !== undefined &&
    shownEntryOf(agentService.db, entry)?.words?.includes(words) !== true
  ) {
    throw notDone(`his words of ask ${o.ask} are no longer kept.`);
  }
  return { at, matter, origin: "agent", sourceRef: o.ask, words };
}

/**
 * Binds direct-task assignment `s` (and its active turn + credential) to canonical open unheld Matter `matterId`,
 * or — when `s.matter_id !== null` — opens a separate open assignment on the same agent without touching `s` or focus.
 */
function attachAssignmentToMatter(
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  matterId: string,
  allowSameAgent = false
): { assignmentId?: string; id: string } {
  const canonical = readMergedInto()(matterId);
  const target = readMatterById(canonical);
  if (!(target && isEligibleForMatterReview(target))) {
    throw notDone(`cannot attach: ${canonical} is not open.`);
  }
  const other = openAssignmentOfMatter(agentService.db, canonical);
  if (other !== null && other.id !== s.id) {
    if (allowSameAgent && other.agent_id === s.agent_id) {
      return { assignmentId: other.id, id: canonical };
    }
    throw notDone(
      `cannot attach: ${canonical} is already held by ${other.id}.`
    );
  }
  if (s.matter_id !== null) {
    if (other?.id === s.id) {
      return { id: canonical };
    }
    const assignmentId = openAssignment(agentService, s.agent_id, {
      matter: canonical,
      openedBy: "owner",
    });
    return { assignmentId, id: canonical };
  }
  runAgentServiceTransaction(agentService.db, () => {
    setAssignmentAndTurnMatter(agentService.db, s.id, turn?.id, canonical);
  });
  if (turn !== null && turn !== undefined) {
    setTurnCredentialSubject(agentService.db, turn.id, canonical);
  }
  return { id: canonical };
}

const existingCreateResult = (
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  attach: boolean,
  matterId: string
) => {
  const attached = attach
    ? attachAssignmentToMatter(agentService, s, turn, matterId, true)
    : undefined;
  return {
    ...(attached
      ? {
          attached: true as const,
          ...(attached.assignmentId === undefined
            ? {}
            : { assignmentId: attached.assignmentId }),
        }
      : {}),
    id: attached?.id ?? matterId,
    state: "already_open" as const,
  };
};

/**
 * `create_matter`: opens a durable matter directly from the owner's verbatim words (`verifiedAskOf`) via
 * `appendMatterEvent` (single matter-log writer). Idempotent per `sourceRef`: repeating the same ask (and name, from
 * the main session) returns the existing open matter. Never writes `truth/` and never starts or registers an agent.
 */
export async function createMatter(
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  o: CreateMatterInput
) {
  const isMain = agentToolCapabilitiesOf(
    agentOf(agentService.db, s.agent_id)
  ).requiresSaid;
  const attach = o.attach === true;
  if (attach && isMain) {
    throw notDone("`attach` is for workers, not the main session.");
  }
  const { at, matter, origin, sourceRef, words } = verifiedAskOf(
    agentService,
    s,
    turn,
    o
  );
  const trimmed = words.trim();
  const rawTitle = o.name?.trim() ?? "";
  const title = rawTitle.length > 0 ? rawTitle : undefined;
  const rawGoal = o.goal?.trim() ?? "";
  const goal = GoalText.parse(
    rawGoal.length > 0 ? rawGoal : (title ?? trimmed.slice(0, 200))
  );
  const existing = readMatterByKey(sourceRef);
  if (existing) {
    return existingCreateResult(agentService, s, turn, attach, existing.id);
  }
  // An ask handed on a matter (`forward_owner_ask_to_agent` `matter`) already has it: no second matter for it.
  if (matter !== undefined) {
    return existingCreateResult(agentService, s, turn, attach, matter);
  }
  const truth = await loadTruth();
  // Re-check after the async read so concurrent calls for the same ask cannot open duplicates.
  const concurrent = readMatterByKey(sourceRef);
  if (concurrent) {
    return existingCreateResult(agentService, s, turn, attach, concurrent.id);
  }
  const knownProjects = new Map(truth.projects.map((p) => [p.id, p]));
  const asked = [...new Set(o.projects)];
  const projects = asked.filter((id) => knownProjects.has(id));
  const unknownProjects = asked.filter((id) => !knownProjects.has(id));
  const people = [...new Set(o.people)];
  const matterId = newId("matter");
  const now = clock().toISOString();
  const written = appendMatterEvent({
    at: now,
    by: "owner",
    goal,
    kind: "opened",
    matterId,
    origin,
    people,
    primary: {
      at,
      quote: trimmed.slice(0, 300).trim() || undefined,
      ref: sourceRef,
    },
    projects,
    said: trimmed.slice(0, 2000),
    title,
  });
  if ("refused" in written) {
    throw notDone(`matter log refused open (${written.refused}).`);
  }
  const attached = attach
    ? attachAssignmentToMatter(agentService, s, turn, matterId)
    : undefined;
  log("agent-service.change", {
    agent: s.agent_id,
    ...(attached ? { attached: true } : {}),
    matter: matterId,
    origin,
    what: "create_matter",
  });
  return {
    ...(attached
      ? {
          attached: true as const,
          ...(attached.assignmentId === undefined
            ? {}
            : { assignmentId: attached.assignmentId }),
        }
      : {}),
    id: matterId,
    state: "opened" as const,
    // Tags it could not file under: no project of his has that id (`read_area_page_by_area_or_project` lists them).
    ...(unknownProjects.length > 0 ? { unknownProjects } : {}),
  };
}

/**
 * `drop_own_matter`: lets a worker drop an open, step-less, non-protected Matter it opened itself (`origin === "agent"`),
 * owned by this assignment (either bound to `s.matter_id` or opened from one of `s`'s `ask.told` events), never held by
 * the owner or another open assignment. Unbinds `s.matter_id`, `turn.matter_id` and the turn credential if attached.
 */
export function dropOwnMatter(
  agentService: AgentService,
  s: AssignmentRow,
  turn: TurnRow | null | undefined,
  { matter, reason }: { matter: string; reason: string }
): { id: string; state: "dropped" } {
  const canonical = readMergedInto()(matter);
  const m = readMatterById(canonical);
  if (!(m && isEligibleForMatterReview(m))) {
    throw notDone(`${canonical} is not an open Matter.`);
  }
  if (m.origin !== "agent") {
    throw notDone(
      `${canonical} was not opened by a worker; only a Matter a worker opened can be dropped here.`
    );
  }
  if (m.control === "owner") {
    throw notDone(`${canonical} is held by the owner; cannot drop it.`);
  }
  if (m.steps.length > 0) {
    throw notDone(
      `${canonical} already has steps; end its steps or leave it for the owner.`
    );
  }
  if (isOneOfTheFour(m.followedFor)) {
    throw notDone(
      `${canonical} is protected (${m.followedFor}); only the owner can drop it.`
    );
  }
  const receipt = forwardedAskReceiptOf(agentService.db, m.primary.ref);
  const subjectEvent = currentSubjectOf(agentService.db, s.id)?.event ?? 0;
  const owns =
    receipt !== null &&
    receipt.assignment_id === s.id &&
    receipt.rowid > subjectEvent;
  if (!owns) {
    throw notDone(`${canonical} was not opened by this assignment.`);
  }
  const other = openAssignmentOfMatter(agentService.db, canonical);
  if (other !== null && other.id !== s.id) {
    throw notDone(`${canonical} is held by another assignment (${other.id}).`);
  }
  const at = clock().toISOString();
  const written = appendMatterEvent({
    at,
    by: "code",
    ending: "dropped",
    kind: "closed",
    matterId: canonical,
    refs: [{ at, ref: m.primary.ref }],
  });
  if ("refused" in written) {
    throw notDone(`matter log refused drop (${written.refused}).`);
  }
  if (s.matter_id === canonical) {
    runAgentServiceTransaction(agentService.db, () => {
      setAssignmentAndTurnMatter(agentService.db, s.id, turn?.id, null);
    });
    if (turn !== null && turn !== undefined) {
      setTurnCredentialSubject(agentService.db, turn.id, null);
    }
  }
  log("agent-service.change", {
    agent: s.agent_id,
    matter: canonical,
    reason,
    what: "drop_own_matter",
  });
  return { id: canonical, state: "dropped" };
}
