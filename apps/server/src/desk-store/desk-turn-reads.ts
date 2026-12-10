import type { Database } from "bun:sqlite";
import type { TurnSpent } from "../memory/runs/spends";
import { DESK_RUN, HIS_ASK_CAUSES } from "./desk-read";

// The desk store's turns as spending reads them (`host/outputs/spending.ts`, the nightly's token rows), and how long handed work
// takes (`estimateOf`): beside `desk-read.ts`, read-only. A turn's matter is its assignment's (`matter_id`).

/** The turn columns needed for spend accounting, plus `session` for optional legacy (`model is null`) runtime lookup. */
const SPENT_COLS =
  "turn.id, agent_id, assignment_id, cost_usd, ended_at, model, search_usd, session, tokens_cached, tokens_in, tokens_out";

type RawTurnSpent = Omit<TurnSpent, "runtime"> & { session: string | null };

/** Attaches `session.runtime` only for legacy turns whose `model` is null, using `session_by_ref` in one batched lookup. */
function attachLegacyRuntimes(db: Database, rows: RawTurnSpent[]): TurnSpent[] {
  const legacyRefs = [
    ...new Set(
      rows.flatMap((r) => (r.model === null && r.session ? [r.session] : []))
    ),
  ];
  const runtimeByRef = new Map<string, string>();
  if (legacyRefs.length > 0) {
    for (const r of db
      .query<{ ref: string; runtime: string }, [string]>(
        "select ref, min(runtime) as runtime from session where ref in (select value from json_each(?)) group by ref"
      )
      .all(JSON.stringify(legacyRefs))) {
      runtimeByRef.set(r.ref, r.runtime);
    }
  }
  return rows.map(({ session, ...rest }) => ({
    ...rest,
    runtime:
      rest.model === null && session
        ? (runtimeByRef.get(session) ?? null)
        : null,
  }));
}

/** A move's notes turn that never began ran no model (no session to resume, or a send that failed): never counted as spent. */
const RAN = "not (turn.cause = 'move_notes' and turn.begun_at is null)";

/** One ended turn's tokens, written when it ended (`close()`). */
export interface TurnTokens {
  agent_id: string;
  assignment_id: string;
  ended_at: string;
  tokens_cached: number;
  tokens_in: number;
  tokens_out: number;
}

/** The turns that ended since `since` (the last report), by `turn_by_ended`: a turn running across a report shows in the next. */
export const tokensSince = (db: Database, since: string) =>
  db
    .query<TurnTokens, [string]>(
      "select agent_id, assignment_id, ended_at, coalesce(tokens_in, 0) as tokens_in, coalesce(tokens_cached, 0) as tokens_cached, coalesce(tokens_out, 0) as tokens_out from turn where ended_at > ? order by ended_at"
    )
    .all(since);

/** The turns that ended from `from` to `to` (instants, `to` excluded), by `turn_by_ended`, as spends read them. */
export const turnsEndedIn = (db: Database, from: string, to: string) =>
  attachLegacyRuntimes(
    db,
    db
      .query<RawTurnSpent, [string, string]>(
        `select ${SPENT_COLS} from turn where ended_at >= ? and ended_at < ? and ${RAN} order by ended_at`
      )
      .all(from, to)
  );

/** The ended turns of each agent's current session, with the session's start: what its read shows it has spent. */
export function sessionTurnsOf(db: Database, agentIds: string[]) {
  if (agentIds.length === 0) {
    return { sessions: [], turns: [] };
  }
  const marks = agentIds.map(() => "?").join(",");
  const active = db
    .query<{ agent_id: string; session: string; started_at: string }, string[]>(
      `select a.id as agent_id, a.session, s.started_at from agent a join session s on s.ref = a.session where a.id in (${marks}) and a.session is not null`
    )
    .all(...agentIds);
  const sessions = active.map(({ agent_id, started_at }) => ({
    agent_id,
    started_at,
  }));
  const sessionByAgent = new Map(active.map((r) => [r.agent_id, r.session]));
  const activeSessions = [...new Set(active.map((r) => r.session))];
  const raw =
    activeSessions.length === 0
      ? []
      : db
          .query<RawTurnSpent, [string]>(
            `select ${SPENT_COLS} from turn where session in (select value from json_each(?)) and ended_at is not null and ${RAN}`
          )
          .all(JSON.stringify(activeSessions))
          .filter((t) => sessionByAgent.get(t.agent_id) === t.session);
  return { sessions, turns: attachLegacyRuntimes(db, raw) };
}

/** The ended turns of assignment `id`, as spends read them: what its spending stop counts (`spentOf`); his own asks (`HIS_ASK_CAUSES`) never count toward it. */
export const assignmentTurnsOf = (db: Database, id: string) =>
  attachLegacyRuntimes(
    db,
    db
      .query<RawTurnSpent, [string]>(
        `select ${SPENT_COLS} from turn where ended_at is not null and ${RAN} and turn.cause not in (${HIS_ASK_CAUSES.map((c) => `'${c}'`).join(", ")}) and assignment_id = ?`
      )
      .all(id)
  );

/** The ended turns of every assignment bound directly to `matterId` (`assignment.matter_id`). */
export const matterDirectTurnsOf = (db: Database, matterId: string) =>
  attachLegacyRuntimes(
    db,
    db
      .query<RawTurnSpent, [string]>(
        `select ${SPENT_COLS} from turn where ended_at is not null and ${RAN} and assignment_id in (select id from assignment where matter_id = ?)`
      )
      .all(matterId)
  );

/** The kinds of work the main session hands to an agent (`tell_agent`). */
export const HANDED_KINDS = [
  "booking",
  "lookup",
  "other",
  "redraft",
  "reply",
  "research",
] as const;
/** ... and `project`, a retired one-off project's handed work (#2443), still read from older rows. */
export type HandedKind = (typeof HANDED_KINDS)[number] | "project";

/** Each kind's first guess of how long it takes, until it has run five times. */
const HANDED_GUESS_MS: Record<HandedKind, number> = {
  booking: 600_000,
  lookup: 60_000,
  other: 180_000,
  project: 3_600_000,
  redraft: 30_000,
  reply: 60_000,
  research: 300_000,
};

/**
 * When handed work `h` ended, null while it runs: a project when its assignment closes; other work when the first turn
 * of its assignment that began after the hand-over ends (the agent's next card or `finish`).
 */
export const HANDED_END = `(case when h.kind = 'project' then (select s.closed_at from assignment s where s.id = h.assignment_id) else (select min(t.ended_at) from turn t where t.assignment_id = h.assignment_id and t.started_at >= h.handed_at and t.ended_at is not null and ${DESK_RUN}) end)`;

/** How many of a kind's last hand-overs `estimateOf` reads, and how many it needs before it trusts them over its guess. */
const ESTIMATE_OF_LAST = 20;
const ESTIMATE_FROM = 5;

/**
 * How long handed work of `kind` takes now, in ms: the median of its last 20 hand-overs, each from the hand-over to its
 * end (`HANDED_END`), whole ms (the phone reads an integer); its fixed guess until five have ended.
 */
export function estimateOf(db: Database, kind: HandedKind) {
  const took = db
    .query<{ ms: number }, [string, number]>(
      `select (julianday(${HANDED_END}) - julianday(h.handed_at)) * 86400000 as ms
        from handed_work h where h.kind = ? order by h.handed_at desc limit ?`
    )
    .all(kind, ESTIMATE_OF_LAST)
    .flatMap((r) => (r.ms === null ? [] : [r.ms]))
    .sort((a, b) => a - b);
  return took.length < ESTIMATE_FROM
    ? HANDED_GUESS_MS[kind]
    : Math.round(took[Math.floor(took.length / 2)] as number);
}
