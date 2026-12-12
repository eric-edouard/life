import type { Database } from "bun:sqlite";

// Batched decision-owner lookups over `decision_owner` (and legacy first-assignment fallback).

export interface RequestAssignmentLookup {
  agent?: string;
  assignment?: string;
  id: string;
}

/** First assignment (oldest by `opened_at, rowid`) for each legacy agent id in `agents`. */
function firstAssignmentsOf(
  db: Database,
  agents: ReadonlySet<string>
): Map<string, string> {
  const firstByAgent = new Map<string, string>();
  if (agents.size === 0) {
    return firstByAgent;
  }
  for (const row of db
    .query<{ agent_id: string; id: string }, [string]>(
      "select agent_id, id from assignment where agent_id in (select value from json_each(?)) order by opened_at, rowid"
    )
    .all(JSON.stringify([...agents]))) {
    if (!firstByAgent.has(row.agent_id)) {
      firstByAgent.set(row.agent_id, row.id);
    }
  }
  return firstByAgent;
}

/**
 * Resolves the owning assignment id for each card in `cards` that has an `agent`, in at most two SQL queries:
 * 1) one batched lookup in `decision_owner`, falling back to `d.assignment`,
 * 2) one batched fallback lookup of each remaining legacy agent's first assignment.
 */
export function requestAssignmentsOf(
  db: Database,
  cards: readonly RequestAssignmentLookup[]
): Map<string, string> {
  const out = new Map<string, string>();
  const agentCards = cards.filter((d) => Boolean(d.agent));
  if (agentCards.length === 0) {
    return out;
  }
  const ids = [...new Set(agentCards.map((d) => d.id))];
  const stored = new Map(
    db
      .query<{ assignment_id: string; decision_id: string }, [string]>(
        "select decision_id, assignment_id from decision_owner where decision_id in (select value from json_each(?))"
      )
      .all(JSON.stringify(ids))
      .map((row) => [row.decision_id, row.assignment_id] as const)
  );
  const missingAgents = new Set<string>();
  for (const d of agentCards) {
    const owner = stored.get(d.id) ?? d.assignment;
    if (owner) {
      out.set(d.id, owner);
    } else if (d.agent) {
      missingAgents.add(d.agent);
    }
  }
  const firstByAgent = firstAssignmentsOf(db, missingAgents);
  for (const d of agentCards) {
    const first = !out.has(d.id) && d.agent ? firstByAgent.get(d.agent) : null;
    if (first) {
      out.set(d.id, first);
    }
  }
  return out;
}

/** Open assignments among `ids` (any agent status: active or stopped), mapped `assignment_id -> agent_id`. */
export function openAssignmentAgentsOf(
  db: Database,
  ids: Iterable<string>
): Map<string, string> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return new Map();
  }
  return new Map(
    db
      .query<{ agent_id: string; id: string }, [string]>(
        "select id, agent_id from assignment where id in (select value from json_each(?)) and closed_at is null"
      )
      .all(JSON.stringify(unique))
      .map((r) => [r.id, r.agent_id])
  );
}

/** The `decision_owner` rows of assignments `ids` (`decision_owner_by_assignment`): the cards each asked, settled ones too. */
export const ownedRequestsOf = (
  db: Database,
  ids: readonly string[]
): { assignmentId: string; decisionId: string }[] =>
  ids.length === 0
    ? []
    : db
        .query<{ assignmentId: string; decisionId: string }, [string]>(
          "select decision_id as decisionId, assignment_id as assignmentId from decision_owner where assignment_id in (select value from json_each(?))"
        )
        .all(JSON.stringify(ids));
