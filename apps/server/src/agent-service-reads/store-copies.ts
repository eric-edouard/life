import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { resolveNotesPath } from "./agent-service-read";
import { hasTable } from "./agent-service-shape";

// Work on copies of the agent service's store, never the live one: a restore's staged copy, before it is moved in.

/**
 * Rehomes absolute `assignment.notes_path` values in the staged agent service store for the target install root
 * (opened in rollback-journal mode so no WAL side files are created before the store is renamed in place).
 */
export function rehomeRestoredAgentServiceNotes(
  store: string,
  stateDir: string,
  agentsRepo?: string
) {
  if (!existsSync(store)) {
    return;
  }
  const db = new Database(store);
  try {
    if (!hasTable(db, "assignment")) {
      return;
    }
    const rows = db
      .query<{ id: string; notes_path: string }, []>(
        "select id, notes_path from assignment"
      )
      .all();
    const update = db.prepare(
      "update assignment set notes_path = ? where id = ?"
    );
    db.transaction(() => {
      for (const row of rows) {
        const rehomed = resolveNotesPath(row.notes_path, {
          agentsRepo,
          stateDir,
        });
        if (rehomed !== row.notes_path) {
          update.run(rehomed, row.id);
        }
      }
    }).immediate();
  } finally {
    db.close();
  }
}
