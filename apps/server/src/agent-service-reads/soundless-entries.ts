import type { Database } from "bun:sqlite";

import { readCursor } from "./agent-service-read";

/** The newest thread entries posted without a sound (`report_work_result({ silent: true })`), by number. */
export const SOUNDLESS_ENTRIES_CURSOR = "thread-soundless-entries";

export function readSoundlessEntries(db: Database): ReadonlySet<number> {
  const raw = readCursor(db, SOUNDLESS_ENTRIES_CURSOR);
  const ids: unknown = raw === null ? [] : JSON.parse(raw);
  return new Set(
    Array.isArray(ids) ? ids.filter((id) => typeof id === "number") : []
  );
}
