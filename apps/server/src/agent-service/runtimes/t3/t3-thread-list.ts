import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { WITHOUT_RESULT } from "../../../agent-service-reads/agent-service-schema";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { EMBEDDED_T3_BASE } from "../../../core/paths";
import type { T3Client } from "./t3-client";
import { LIFE_PROJECT_ICON, T3CallFailed } from "./t3-client";

// Keeps the owner's T3 thread list tidy: Life's threads in one group he can collapse, each settled once its work is
// done. T3 holds both facts and his own changes to them; Life keeps no copy.

/** The one group of Life's threads in the owner's T3 app. T3 joins groups by id, so the id never changes. */
export const LIFE_THREAD_GROUP = {
  icon: LIFE_PROJECT_ICON,
  id: "life-agents",
  name: "Life",
};

interface ListedThread {
  /** T3 holds no group and he never took it out of one (T3 then keeps `null`). */
  isNeverGrouped: number;
  /** He neither pinned it, nor reopened it, nor turned its auto-settle off. */
  isLeftToLife: number;
  id: string;
  updatedAt: string;
}

/** T3's threads still listed as active, read from its own store; none before it has one. */
function readListedThreads(base: string): ListedThread[] {
  const file = join(base, "userdata", "statev2.sqlite");
  if (!existsSync(file)) {
    return [];
  }
  const db = new Database(file, { readonly: true });
  try {
    db.run("PRAGMA busy_timeout=100");
    return db
      .query<ListedThread, []>(
        `select thread_id as id, updated_at as updatedAt,
           json_type(payload_json, '$.group') is null as isNeverGrouped,
           (json_extract(payload_json, '$.settledOverride') is null
             and json_extract(payload_json, '$.pinnedAt') is null
             and json_extract(payload_json, '$.autoSettleDisabledAt') is null) as isLeftToLife
         from orchestration_v2_projection_threads
         where deleted_at is null and archived_at is null
           and json_extract(payload_json, '$.settledOverride') is not 'settled'`
      )
      .all();
  } finally {
    db.close();
  }
}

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

/** The threads T3 refused to group (its Thread groups setting off): not asked again by this process. */
const ungroupable = new Set<string>();

/**
 * Groups and settles Life's listed threads in T3, whatever started them. His own choice in T3 stands: a thread he took
 * out of the group, pinned or reopened is left alone. T3 refuses to settle one that runs or changed since the read;
 * the next poll looks again.
 */
export async function tidyThreadList(
  db: Database,
  client: Pick<T3Client, "dispatch">,
  base = EMBEDDED_T3_BASE
): Promise<void> {
  const attempt = async (
    threadId: string,
    command: Record<string, unknown> & { type: string }
  ) => {
    try {
      await client.dispatch({ ...command, threadId });
    } catch (error) {
      if (!(error instanceof T3CallFailed && error.kind === "refused")) {
        throw error;
      }
      if (command.type === "thread.group.set") {
        ungroupable.add(threadId);
      }
      log("agent-service.runtime", {
        runtime: "t3",
        step: command.type,
        thread: threadId,
        what: "t3.thread_list_refused",
        ...errorOf(error),
      });
    }
  };
  for (const thread of readListedThreads(base)) {
    const isDone = isThreadDone(db, thread.id);
    if (isDone === undefined) {
      continue;
    }
    if (thread.isNeverGrouped && !ungroupable.has(thread.id)) {
      await attempt(thread.id, {
        expectedGroup: null,
        group: LIFE_THREAD_GROUP,
        type: "thread.group.set",
      });
    }
    if (isDone && thread.isLeftToLife) {
      await attempt(thread.id, {
        snapshotAt: thread.updatedAt,
        type: "thread.auto-settle",
      });
    }
  }
}
