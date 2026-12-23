import { clock } from "@life/server/src/core/clock";
import { digest } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import {
  holdsTurnOfJob,
  intelligenceCalls,
  intelligenceRuns as runs,
  settled,
} from "@voice/db/schema";
import type { SQL } from "drizzle-orm";
import { and, desc, eq, lte, sql } from "drizzle-orm";

import { TURN_KEY } from "./change-log";

const DUE_CONVERSATIONS_LIMIT = 50;

export type Run = typeof runs.$inferSelect;

export const latestRun = (db: Db, conversationId: string) =>
  db.query.intelligenceRuns
    .findFirst({
      orderBy: desc(runs.createdAt),
      where: eq(runs.conversationId, conversationId),
    })
    .sync();

export const TURNS_OF = sql`turns t left join transcription_jobs j on j.id = t.job_id
  where ${holdsTurnOfJob()}`;

export const fingerprintOf = (open: boolean, refs: string | null) =>
  (open ? "open:" : "") + digest("md5", refs ?? "", 32);

export const fingerprints = (db: Db, where: SQL) =>
  db
    .all<{
      id: string;
      kept: string | null;
      open: number;
      refs: string | null;
    }>(sql`
      select c.id, c.turns_fp as kept, not ${settled()} as open,
        (select group_concat(ref, ',') from (select ${TURN_KEY} as ref from ${TURNS_OF}
          order by t.start_at, t.job_id, t.turn_index)) as refs
      from conversations c where ${where}`)
    .map((r) => ({
      fp: fingerprintOf(Boolean(r.open), r.refs),
      id: r.id,
      kept: r.kept,
      words: r.refs !== null,
    }));

export const among = (ids: string[]) =>
  sql`and c.id in (select value from json_each(${JSON.stringify(ids)}))`;

// Where the call never worked before this server ran it itself, only talk since then is read, never the archive (its
// migration set `voices_read_from`); elsewhere it is null and bounds nothing.
const afterVoicesReadFrom = sql`c.capture_ended_at > coalesce(
  (select voices_read_from from processing_switches where id = 1), 0)`;

export function runDue(db: Db, ids: string[]) {
  const changed = fingerprints(
    db,
    sql`c.retired_at is null and c.kind = 'conversation' and c.source_id is not null ${among(ids)}`
  )
    .filter((r) => r.words && r.fp !== r.kept)
    .map((r) => r.id);
  return sql`(c.retired_at is null and (c.id in (select value from json_each(${JSON.stringify(changed)}))
    or (select r.state from intelligence_runs r where r.conversation_id = c.id
      order by r.created_at desc limit 1) = 'waiting')
    and ${afterVoicesReadFrom})`;
}

export const backingOff = (
  now: number
) => sql`coalesce((select r.state = 'failed' and r.updated_at > ${now}
  - min(${5 * 60_000} * (1 << min((select count(*) - 1 from intelligence_runs f
      where f.conversation_id = c.id and f.state = 'failed'
        and f.created_at > coalesce((select max(o.created_at) from intelligence_runs o
          where o.conversation_id = c.id and o.state <> 'failed'), 0)), 4)),
    ${60 * 60_000})
  from intelligence_runs r where r.conversation_id = c.id
  order by r.created_at desc limit 1), 0)`;

// Rolling supplies batches of 50; bound the fingerprint reads as well as the returned queue.
export function dueConversations(
  db: Db,
  candidates: string[],
  limit = DUE_CONVERSATIONS_LIMIT
) {
  if (candidates.length > DUE_CONVERSATIONS_LIMIT) {
    throw new RangeError(
      "dueConversations needs batches of at most 50 candidates"
    );
  }
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("dueConversations limit must be a positive integer");
  }
  if (candidates.length === 0) {
    return [];
  }
  return db
    .all<{ id: string; at: number; later: number }>(sql`
      select c.id, c.capture_started_at as at, ${backingOff(clock().getTime())} as later from conversations c
      where ${runDue(db, candidates)} ${among(candidates)}
      limit ${DUE_CONVERSATIONS_LIMIT}
      `)
    .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
    .slice(0, Math.min(limit, DUE_CONVERSATIONS_LIMIT))
    .map((r) => ({ id: r.id, later: Boolean(r.later) }));
}

export const fingerprint = (db: Db, id: string) =>
  fingerprints(db, sql`c.id = ${id}`)[0]?.fp ?? null;

export const readValidRun = (
  db: Db,
  conversationId: string,
  maxVersion?: number
) =>
  db.query.intelligenceRuns
    .findFirst({
      orderBy: desc(runs.createdAt),
      where: and(
        eq(runs.conversationId, conversationId),
        eq(runs.state, "valid"),
        maxVersion === undefined
          ? undefined
          : lte(runs.promptVersion, maxVersion)
      ),
    })
    .sync();

export function resumeInterruptedRuns(db: Db) {
  return db
    .update(runs)
    .set({ error: "cut off by a restart", state: "waiting" })
    .where(eq(runs.state, "running"))
    .run();
}

export function waitRunningRun(
  db: Db,
  id: string,
  values: Partial<typeof runs.$inferInsert>
) {
  return db
    .update(runs)
    .set(values)
    .where(and(eq(runs.id, id), eq(runs.state, "running")))
    .run();
}

export function storeIntelligenceCall(
  db: Db,
  values: typeof intelligenceCalls.$inferInsert
) {
  return db
    .insert(intelligenceCalls)
    .values(values)
    .onConflictDoNothing()
    .run();
}

export function readIntelligenceCall(
  db: Db,
  runId: string,
  stage: string,
  key: string
) {
  return db
    .select({ call: intelligenceCalls.call })
    .from(intelligenceCalls)
    .where(
      and(
        eq(intelligenceCalls.runId, runId),
        eq(intelligenceCalls.stage, stage),
        eq(intelligenceCalls.key, key)
      )
    )
    .all();
}

export function updateIntelligenceRun(
  db: Db,
  runId: string,
  values: Partial<typeof runs.$inferInsert>
) {
  return db
    .update(runs)
    .set(values)
    .where(eq(runs.id, runId))
    .returning()
    .get();
}

export function resumeWaitingRun(
  db: Db,
  latestId: string,
  values: Partial<typeof runs.$inferInsert>
) {
  return db
    .update(runs)
    .set(values)
    .where(and(eq(runs.id, latestId), eq(runs.state, "waiting")))
    .returning()
    .all();
}

export function insertIntelligenceRun(
  db: Db,
  values: typeof runs.$inferInsert
) {
  return db.insert(runs).values(values).onConflictDoNothing().returning().all();
}

export const LATEST_VALID_SUMMARY_SQL = sql`select max(updated_at) as at from intelligence_runs where state = 'valid'`;

export interface ConversationPosition {
  at: number;
  row: number;
}
export function liveConversationBatch(
  db: Db,
  after: ConversationPosition | undefined,
  limit: number
) {
  return db.all<{
    id: string;
    at: number;
    row: number;
  }>(sql`select id, capture_started_at as at, rowid as row from conversations
  where retired_at is null
    ${after ? sql`and (capture_started_at, rowid) < (${after.at}, ${after.row})` : sql``}
  order by capture_started_at desc, rowid desc limit ${limit}`);
}
