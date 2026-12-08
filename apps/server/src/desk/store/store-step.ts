import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { DESK_STORE, LIFE_STATE_DIR } from "../../core/paths";
import { isAppState } from "../../core/platform";
import { backUpDb, openWritable } from "../../core/sqlite";

// The desk's store steps (.claude/rules/memory.md, "A rename or a new field backfills"): only the desk helper runs them,
// at its start, in order; `openDesk` never migrates. A new step is appended to `STORE_STEPS`, nothing else: its new
// columns in `SCHEMA` make an older store old-shape (`desk-store/desk-shape.ts`) until it runs. Delete it once it has run
// on his store.

/** One change to the store's shape: whether a store still needs it, and the change, run in one transaction. */
export interface StoreStep {
  change: (db: Database) => void;
  id: string;
  isBefore: (db: Database) => boolean;
}

/** Every store step, in order; append only. Each before it has run on his store and gone. */
export const STORE_STEPS: readonly StoreStep[] = [];

/**
 * Runs each step the store at `path` still needs, in order: nothing for none at all or a checkout on the app's state.
 * Each behind its own dated copy (`backUpDb`), then in one transaction; a step that throws rolls back and throws, naming
 * its id, before any later step runs.
 */
export function runStoreSteps(
  path = DESK_STORE,
  state = LIFE_STATE_DIR,
  steps = STORE_STEPS
) {
  if (steps.length === 0 || !existsSync(path) || isAppState(state)) {
    return;
  }
  const db = openWritable(path, 5000, { strict: true });
  try {
    for (const step of steps) {
      if (!step.isBefore(db)) {
        continue;
      }
      backUpDb(path, `desk-before-${step.id}-`);
      try {
        db.transaction(() => step.change(db))();
      } catch (error) {
        throw new Error(`store step ${step.id}: ${errorOf(error).error}`, {
          cause: error,
        });
      }
      log("desk.store_step", { id: step.id, ok: true });
    }
  } finally {
    db.close();
  }
}
