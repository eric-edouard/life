import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { openReadOnly } from "../../core/sqlite";
import { INDEX } from "./memory-paths";

/**
 * Reads the index read-only with `read`, or null when it isn't built. A rebuild meanwhile is safe (`buildIndex`); the
 * wait covers the moment it checkpoints its log into the file. `read` can't be async: the index closes when it returns.
 */
export function readIndex<T>(
  read: (db: Database) => T extends PromiseLike<unknown> ? never : T
): T | null {
  if (!existsSync(INDEX)) {
    return null;
  }
  const db = openReadOnly(INDEX);
  try {
    return read(db);
  } finally {
    db.close();
  }
}
