import type { Database } from "bun:sqlite";

// Durable request-owner lookups by Matter subject or direct task assignment (no `request_owner` pin table).

export interface RequestAssignmentLookup {
  agent?: string;
  assignment?: string;
  id: string;
  matter?: string;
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

/** Active open assignment per matter id among `matters` (owner-opened first, oldest first). */
function openByMatterOf(
  db: Database,
  matters: ReadonlySet<string>
): Map<string, string> {
  const out = new Map<string, string>();
  if (matters.size === 0) {
    return out;
  }
  for (const row of db
    .query<{ id: string; matter_id: string }, [string]>(
      `select s.id, s.matter_id from assignment s join agent a on a.id = s.agent_id
       where s.closed_at is null and a.status in ('active', 'stopped')
         and s.matter_id in (select value from json_each(?))
       order by (a.status = 'active') desc, (s.opened_by = 'owner') desc, s.opened_at, s.rowid`
    )
    .all(JSON.stringify([...matters]))) {
    if (!out.has(row.matter_id)) {
      out.set(row.matter_id, row.id);
    }
  }
  return out;
}

/**
 * Resolves the owning assignment id for each card in `cards` that has an `agent` purely by durable subject:
 * 1) For a Matter card (`d.matter`), prefers the Matter's active open assignment (if one exists), else `d.assignment`.
 * 2) For a direct non-Matter task card, uses `d.assignment`, else legacy `firstAssignmentsOf(db, ...)`.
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
  const matters = new Set(
    agentCards.flatMap((d) =>
      typeof d.matter === "string" && d.matter.length > 0 ? [d.matter] : []
    )
  );
  const byMatter = openByMatterOf(db, matters);
  const missingAgents = new Set<string>();
  for (const d of agentCards) {
    const owner =
      (typeof d.matter === "string" ? byMatter.get(d.matter) : undefined) ??
      d.assignment;
    if (owner !== undefined && owner.length > 0) {
      out.set(d.id, owner);
    } else if (d.agent !== undefined && d.agent.length > 0) {
      missingAgents.add(d.agent);
    }
  }
  const firstByAgent = firstAssignmentsOf(db, missingAgents);
  for (const d of agentCards) {
    const first =
      !out.has(d.id) && d.agent !== undefined && d.agent.length > 0
        ? firstByAgent.get(d.agent)
        : null;
    if (first !== null && first !== undefined && first.length > 0) {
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
