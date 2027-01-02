import type { Database } from "bun:sqlite";

import { z } from "zod";

import type { TurnSpent } from "../memory/runs/run-log";
import { spendOfTurn } from "../memory/runs/run-log";
import type { HandedKind } from "../wire/main-session-wire";
import type { TurnRow } from "./agent-service-read";
import {
  AGENT_SERVICE_RUN,
  assignmentOf,
  openTurn,
} from "./agent-service-read";
import { WITHOUT_RESULT } from "./agent-service-schema";
import { isReadsThread, READS_THREAD } from "./t3-thread-class";
import { HIS_ASK_CAUSES } from "./turn-event-reads";

// The agent service store's turns as spending reads them (`host/health/spending.ts`, the nightly's token rows), and how long handed work
// takes (`estimateOf`): beside `agent-service-read.ts`, read-only. A turn keeps its matter at claim.

/** Historical runtime is frozen at conversion, including unknown providers. */
const SPENT_COLS =
  "turn.id, agent_id, assignment_id, matter_id, cost_usd, delegated_usd, ended_at, model, runtime, tokens_cached, tokens_in, tokens_out";

type TurnSpendWithMatter = TurnSpent & Pick<TurnRow, "matter_id">;

/** A move's notes turn that never began ran no model (no session to resume, or a send that failed): never counted as spent. */
const RAN = "not (turn.cause = 'move_notes' and turn.begun_at is null)";

/** One ended turn's tokens, written when it ended (`close()`). */
export type TurnTokens = {
  [
    K in
      | "agent_id"
      | "assignment_id"
      | "ended_at"
      | "tokens_cached"
      | "tokens_in"
      | "tokens_out"
  ]: NonNullable<TurnSpent[K]>;
};

/** The turns that ended since `since` (the last report), by `turn_by_ended`: a turn running across a report shows in the next. */
export const tokensSince = (db: Database, since: string) =>
  db
    .query<TurnTokens, [string]>(
      "select agent_id, assignment_id, ended_at, coalesce(tokens_in, 0) as tokens_in, coalesce(tokens_cached, 0) as tokens_cached, coalesce(tokens_out, 0) as tokens_out from turn where ended_at > ? order by ended_at"
    )
    .all(since);

/** The turns that ended from `from` to `to` (instants, `to` excluded), by `turn_by_ended`, as spends read them. */
export const turnsEndedIn = (db: Database, from: string, to: string) =>
  db
    .query<TurnSpendWithMatter, [string, string]>(
      `select ${SPENT_COLS} from turn where ended_at >= ? and ended_at < ? and ${RAN} order by ended_at`
    )
    .all(from, to);

const ON_HIS_ASK = HIS_ASK_CAUSES.map((c) => `'${c}'`).join(", ");

/**
 * What agents did, for Life's window: their ended turns from `from`, newest first, and how many work now. His own asks
 * of Ask Life and turns that never began are no work of an agent's. The matter is the turn's at its claim.
 */
export const agentWorkSince = (db: Database, from: string) => ({
  ended: db
    .query<
      {
        assignment_id: string;
        ended_at: string;
        id: number;
        matter_id: string | null;
        outcome: string | null;
      },
      [string]
    >(
      `select turn.id, assignment_id, turn.matter_id, turn.ended_at, turn.outcome from turn join agent on agent.id = turn.agent_id
       where turn.ended_at >= ? and turn.begun_at is not null and agent.role is null
         and turn.cause not in (${ON_HIS_ASK}) and turn.${AGENT_SERVICE_RUN} and coalesce(turn.outcome, '') != 'cut'
       order by turn.ended_at desc`
    )
    .all(from),
  working:
    db
      .query<{ n: number }, []>(
        `select count(*) as n from turn join agent on agent.id = turn.agent_id
         where turn.ended_at is null and turn.begun_at is not null and agent.role is null
           and turn.cause not in (${ON_HIS_ASK}) and turn.${AGENT_SERVICE_RUN}`
      )
      .get()?.n ?? 0,
});

/** How many turns have ended (the e2e demo's wait). */
export const endedTurnsCount = (db: Database): number =>
  db
    .query<{ n: number }, []>(
      "select count(*) as n from turn where ended_at is not null"
    )
    .get()?.n ?? 0;

/** Whether any turn is still open (the e2e script's wait). */
export const hasOpenTurn = (db: Database): boolean =>
  db.query("select 1 from turn where ended_at is null").get() !== null;

/** Whether any reminder exists (the e2e script's check). */
export const hasReminder = (db: Database): boolean =>
  db.query("select 1 from reminder").get() !== null;

/** Answers recorded for a thread entry and its follow-ups (the e2e script's check). */
export const answersForEntry = (db: Database, entry: number): string[] =>
  db
    .query<{ answer: string | null }, [number, number]>(
      "select answer from thread_entry where id = ? or follows = ? order by id"
    )
    .all(entry, entry)
    .map((r) => r.answer ?? "");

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
          .query<TurnSpendWithMatter & { session: string }, [string]>(
            `select session, ${SPENT_COLS} from turn where session in (select value from json_each(?)) and ended_at is not null and ${RAN}`
          )
          .all(JSON.stringify(activeSessions))
          .filter((t) => sessionByAgent.get(t.agent_id) === t.session);
  return { sessions, turns: raw.map(({ session, ...turn }) => turn) };
}

/** The turns a spending stop counts: ended, ran a model, not his own asks (`HIS_ASK_CAUSES`). */
// A legacy cost stays under the cap it counted against at upgrade. A new turn always uses its own matter.
const COUNTED_TURNS = `assignment_id = ?1 and coalesce(turn.cap_matter_id,turn.matter_id) is ?2 and ended_at is not null and ${RAN} and turn.cause not in (${HIS_ASK_CAUSES.map((c) => `'${c}'`).join(", ")})`;

const currentMatterOf = (db: Database, id: string): string | null =>
  assignmentOf(db, id)?.matter_id ?? null;

/** Assignment spending, summed inside SQLite; no historical turn array crosses into the caller. */
export function assignmentSpendOf(
  db: Database,
  id: string,
  through = -1,
  matter = currentMatterOf(db, id)
): { stoppedAtUsd: number; usd: number } {
  const groups = db.query<
    Omit<TurnSpent, "id"> & { stopped: number },
    [string, string | null, number]
  >(
    `select agent_id, assignment_id, model, substr(ended_at, 1, 10) as ended_at,
      runtime,
      sum(cost_usd) as cost_usd, sum(delegated_usd) as delegated_usd,
      sum(tokens_in) as tokens_in, sum(tokens_out) as tokens_out, sum(tokens_cached) as tokens_cached,
      id <= ?3 as stopped
      from turn where ${COUNTED_TURNS}
      group by model, substr(ended_at, 1, 10), runtime, cost_usd is null,
        (tokens_in is null and tokens_out is null), id <= ?3`
  );
  let usd = 0;
  let stoppedAtUsd = 0;
  // Price aggregated usage with the same historical model/runtime rule as every other spend reader.
  for (const group of groups.iterate(id, matter, through)) {
    const amount =
      group.cost_usd === null
        ? (spendOfTurn(group).equivalentUsd ?? 0)
        : group.cost_usd + (group.delegated_usd ?? 0);
    usd += amount;
    if (group.stopped) {
      stoppedAtUsd += amount;
    }
  }
  return { stoppedAtUsd, usd };
}

/** An assignment's `spending_stop_request` rows, as `spendStampOf` reads them. */
const BoundRows = z.array(
  z.object({
    approveOption: z.string(),
    askedAt: z.string(),
    requestId: z.string(),
    turnId: z.number(),
  })
);

/**
 * One read of where assignment `id`'s spend stands: a stamp of its counted turns (how many, the last, what they were
 * billed and used: unchanged, their cost is too) and its `spending_stop_request` rows. What `spentOf` keeps its cost on.
 */
export const spendStampOf = (
  db: Database,
  id: string,
  matter = currentMatterOf(db, id)
): { bound: z.infer<typeof BoundRows>; stamp: string } => {
  const row = db
    .query<{ bound: string; stamp: string }, [string, string | null]>(
      `select count(*) || ':' || coalesce(max(id), 0) || ':' || total(cost_usd) || ':' || total(delegated_usd) || ':' || total(coalesce(tokens_in, 0) + coalesce(tokens_out, 0) + coalesce(tokens_cached, 0)) as stamp, (select json_group_array(json_object('approveOption', approve_option, 'askedAt', asked_at, 'requestId', request_id, 'turnId', turn_id)) from spending_stop_request d join turn t on t.id = d.turn_id
        where d.assignment_id = ?1 and t.assignment_id = ?1 and t.matter_id is ?2) as bound from turn where ${COUNTED_TURNS}`
    )
    .get(id, matter);
  return {
    bound: BoundRows.parse(JSON.parse(row?.bound ?? "[]")),
    stamp: row?.stamp ?? "",
  };
};

/** Ended turns known to have started on `matterId`. */
export const matterDirectTurnsOf = (db: Database, matterId: string) =>
  db
    .query<TurnSpendWithMatter, [string]>(
      `select ${SPENT_COLS} from turn where ended_at is not null and ${RAN} and matter_id = ?`
    )
    .all(matterId);

export { HANDED_KINDS, type HandedKind } from "../wire/main-session-wire";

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
 * of its assignment that began after the hand-over ends (the agent's next card or `finish_assignment`).
 */
export const HANDED_END =
  "(case when h.kind = 'project' then s.closed_at else min(t.ended_at) end)";

/** What `HANDED_END` reads, joined to handed work row `h` (each row its own group: `group by h.ask`): its assignment `s` and the turns `t` that began after the hand-over. */
export const HANDED_END_JOINS = `left join assignment s on s.id = h.assignment_id left join turn t on h.kind <> 'project' and t.assignment_id = h.assignment_id and t.started_at >= h.handed_at and t.ended_at is not null and t.${AGENT_SERVICE_RUN}`;

/** Where the result of work handed on from Ask Life goes, as its receipt says it. */
export const RESULT_ARRIVES =
  "arrives in this conversation by itself, even after your reply";

/** What happens next to work handed to `agent`'s assignment `place`, from the turn it runs now. */
export function nextOfHanded(db: Database, agent: string, place: string) {
  const running = openTurn(db, agent)?.assignment_id;
  if (running === undefined) {
    return "queued for pickup by the free agent";
  }
  return running === place
    ? "its agent is on this work now and gets these words while it runs"
    : "waits: its agent is busy with other work and takes this when that turn ends";
}

/** How many of a kind's last hand-overs `estimateOf` reads, and how many it needs before it trusts them over its guess. */
const ESTIMATE_OF_LAST = 20;
const ESTIMATE_FROM = 5;

/**
 * How long handed work of `kind` takes now, in ms: the median of its last 20 hand-overs, each from the hand-over to its
 * end (`HANDED_END`), whole ms (the phone reads an integer); its fixed guess until five have ended.
 */
export function estimateOf(db: Database, kind: HandedKind) {
  const took = db
    .query<{ ms: number | null }, [string, number]>(
      `select (julianday(${HANDED_END}) - julianday(h.handed_at)) * 86400000 as ms
        from (select * from handed_work where kind = ? order by handed_at desc limit ?) h ${HANDED_END_JOINS} group by h.ask`
    )
    .all(kind, ESTIMATE_OF_LAST)
    .flatMap((r) => (r.ms === null ? [] : [r.ms]))
    .sort((a, b) => a - b);
  const median = took[Math.floor(took.length / 2)];
  return took.length < ESTIMATE_FROM || median === undefined
    ? HANDED_GUESS_MS[kind]
    : Math.round(median);
}

/** Each of assignments `ids`' last `n` turns, newest first, in one windowed read (`turn_by_assignment`). */
export const lastTurnsOf = (
  db: Database,
  ids: readonly string[],
  n: number
): Map<string, TurnRow[]> => {
  const out = new Map<string, TurnRow[]>();
  const rows =
    ids.length === 0
      ? []
      : db
          .query<TurnRow & { nth: number }, [string, number]>(
            `select * from (select t.*, row_number() over (partition by t.assignment_id order by t.id desc) as nth from turn t where t.assignment_id in (select value from json_each(?1)) and ${AGENT_SERVICE_RUN}) where nth <= ?2 order by assignment_id, id desc`
          )
          .all(JSON.stringify([...new Set(ids)]), n);
  for (const { nth: _, ...t } of rows) {
    out.set(t.assignment_id, [...(out.get(t.assignment_id) ?? []), t]);
  }
  return out;
};

/** A read-only turn's session, as `session.why_ended` kept it before `session.is_reads`. */
export const READS_SESSION = "reads";

/** Whether session `session` of agent `agentId` was started by a read-only turn, whatever its work's power or `why_ended` is now. */
export const isReadsSession = (
  db: Database,
  agentId: string,
  session: string
): boolean =>
  isReadsThread(session) ||
  db
    .query(
      "select 1 from session where agent_id = ? and ref = ? and (is_reads = 1 or why_ended = ?) limit 1"
    )
    .get(agentId, session, READS_SESSION) !== null;

/**
 * The latest open session of `agentId` on `runtime` whose begun turns belong to `assignmentId` and match `isReads`,
 * if any: one reusable conversation per assignment, rotated on power change.
 */
export const assignmentSessionOf = (
  db: Database,
  agentId: string,
  assignmentId: string,
  runtime: string,
  isReads: boolean
): { link: string; ref: string } | null =>
  db
    .query<
      { link: string; ref: string },
      [string, string, number, string, string]
    >(
      `select s.ref, s.link from session s
       where s.agent_id = ?1 and s.runtime = ?2 and s.ended_at is null
         and (case when s.is_reads = 1 or s.why_ended = 'reads' or s.ref like ?5 then 1 else 0 end) = ?3
         and exists (select 1 from turn t where t.agent_id = s.agent_id and t.session = s.ref and t.assignment_id = ?4 and t.begun_at is not null)
       order by s.rowid desc limit 1`
    )
    .get(agentId, runtime, isReads ? 1 : 0, assignmentId, `${READS_THREAD}%`) ??
  null;

/** When a turn last ran to its end (`ran`) and last failed, by its matter and its agent's runtime. */
export const lastEndsByMatter = (db: Database) =>
  db
    .query<
      { at: string; matter: string | null; ran: number; runtime: string },
      []
    >(
      "select t.matter_id as matter, a.runtime, t.outcome not in ('failed', 'cut') as ran, max(t.ended_at) as at from turn t join agent a on a.id = t.agent_id where t.ended_at is not null group by 1, 2, 3"
    )
    .all();

/**
 * Whether thread `id` is one of Life's (`undefined`: none of its turns ran there) and its work is done: no assignment's
 * latest turn is in it, save those closed with a result. So an assignment still open, waiting included, keeps its
 * thread listed, as does one that ended without a result; one that went on in another thread leaves this one done. A
 * plugin chat is his to end.
 */
export function isThreadDone(db: Database, id: string): boolean | undefined {
  const row = db
    .query<{ held: number | null; turns: number }, string[]>(
      `select count(*) as turns, sum(
         a.role is 'plugin_chat' or t.ended_at is null or (
           t.id = (select max(id) from turn where assignment_id = t.assignment_id and session is not null)
           and (s.closed_at is null or s.outcome is null or s.outcome in (${WITHOUT_RESULT.map(() => "?").join(", ")}))
         )) as held
       from turn t join assignment s on s.id = t.assignment_id left join agent a on a.id = t.agent_id
       where t.session = ?`
    )
    .get(...WITHOUT_RESULT, id);
  return row && row.turns > 0 ? (row.held ?? 0) === 0 : undefined;
}
