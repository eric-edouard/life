import type { Database } from "bun:sqlite";

import { isThreadDone } from "../../../agent-service-reads/agent-service-turn-reads";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { EMBEDDED_T3_BASE } from "../../../core/paths";
import { readListedThreads } from "../../store/t3-listed-threads";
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

/** The threads T3 refused to group (its Thread groups setting off): not asked again by this process. */
const ungroupable = new Set<string>();

/**
 * Groups and settles Life's listed threads in T3, whatever started them. His own choice in T3 stands: a thread he took
 * out of the group, pinned, snoozed or reopened is left alone. T3 refuses to settle one that runs or changed since the
 * read; the next poll looks again.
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
