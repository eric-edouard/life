import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  hasTable,
  isOldShape,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { clock } from "../../core/clock";

// Prior exports stored absolute paths. Only a complete internal root is portable.
const internal =
  /^(?:[A-Za-z]:)?(?:\/[^/]+)*\/state\/(?<root>(?:desk|agent-service)\/agents|projects)(?:\/(?<suffix>.*))?$/u;
const internalPath = (raw: string, state: string): string => {
  const match = internal.exec(raw.replaceAll("\\", "/"));
  if (!match) {
    return raw;
  }
  const parts = match.groups?.suffix?.split("/") ?? [];
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new Error("Invalid restored service path");
  }
  const base =
    match.groups?.root === "projects"
      ? ["projects"]
      : ["agent-service", "agents"];
  return join(state, ...base, ...parts);
};
const validateStore = (db: Database): void => {
  if (
    storeVersionOf(db) !== STORE_VERSION ||
    isOldShape(db, true) ||
    hasTable(db, "decision_owner") ||
    hasTable(db, "spending_stop_decision") ||
    hasTable(db, "matter_work") ||
    hasTable(db, "request_owner") ||
    db.query("pragma integrity_check").values().flat().join(",") !== "ok"
  ) {
    throw new Error("Unsupported restored service store");
  }
};

// Work on copies of the agent service's store, never the live one: a restore's staged copy, before it is moved in.

/** Patterns indicating an open assignment paused on an old-host path or missing local tool/folder. */
const HOST_ENV_BLOCKER =
  /(?:\/Users\/|[A-Za-z]:\\|\b(?:enoent|not found|not installed|missing|unavailable|permission denied|access denied|folder|directory|binary|executable|cli)\b)/iu;

/**
 * Rehomes internal `agent.folder` paths in the staged agent service store for the target install root,
 * and clears stale old-host runtime/environment blockers so restored workers re-evaluate on next wake
 * (opened in rollback-journal mode so no WAL side files are created before the store is renamed in place).
 */
export function rehomeRestoredAgentServiceNotes(
  store: string,
  stateDir: string,
  _agentsRepo?: string
) {
  if (!existsSync(store)) {
    return;
  }
  const db = new Database(store);
  try {
    validateStore(db);
    const now = clock().toISOString();
    db.transaction(() => {
      // Cached (`query`), so `close` finalizes it: an unfinalized statement keeps the file open past `close`, and
      // Windows then refuses to remove the restore's staging folder (EBUSY).
      const folderUpdate = db.query("update agent set folder=? where id=?");
      for (const row of db
        .query<{ id: string; folder: string }, []>(
          "select id,folder from agent"
        )
        .all()) {
        const target = internalPath(row.folder, stateDir);
        if (target !== row.folder) {
          folderUpdate.run(target, row.id);
        }
      }
      // Old-host runtime blocks (missing/signed-out CLI on the previous computer) must be re-checked here.
      db.query("delete from runtime_block").run();
      // Open assignments blocked on old-host paths or missing tools are queued for immediate re-evaluation on next wake.
      const reevaluate = db.query(
        "update assignment set why_not_started = null, wait_until = ?, wait_reason = ? where id = ?"
      );
      for (const row of db
        .query<
          {
            id: string;
            wait_reason: string | null;
            why_not_started: string | null;
          },
          []
        >(
          "select id, wait_reason, why_not_started from assignment where closed_at is null and (why_not_started is not null or wait_reason is not null)"
        )
        .all()) {
        const hasHostBlocker =
          (row.why_not_started !== null && row.why_not_started.length > 0) ||
          (row.wait_reason !== null && HOST_ENV_BLOCKER.test(row.wait_reason));
        if (hasHostBlocker) {
          reevaluate.run(
            now,
            "Re-evaluating after moving to this computer",
            row.id
          );
        }
      }
    }).immediate();
  } finally {
    db.close();
  }
}
