import type { Database } from "bun:sqlite";

import { clock, MIN } from "../core/clock";

// Nothing of Life's lands in his thread while the main session answers him (his words of 28 Dec 2026: "it would not even
// show up in the UI, it would wait for you to be done with your work"). It is written as ever and shows, with its push,
// once that turn is over: nothing is stored, so nothing can stay held.

/** A turn longer than this holds nothing more, as an agent's card not read by the gate shows by then. */
export const HELD_FOR = 10 * MIN;

/** When the main session's running turn began, while what Life posts waits for its end; null when nothing waits. */
export function holdingTurnStart(db: Database, now = clock()): string | null {
  const turn = db
    .query<{ started_at: string }, []>(
      "select t.started_at from agent a join turn t on t.agent_id = a.id where a.role = 'main' and t.ended_at is null order by t.id desc limit 1"
    )
    .get();
  return turn !== null && now.getTime() - Date.parse(turn.started_at) < HELD_FOR
    ? turn.started_at
    : null;
}

/**
 * The thread entries that wait for the main session's running turn: posted by Life since it began. Never his own words (a file sent alone has
 * empty ones), a part the turn itself delivers, a reminder's ring, nor what a voice answered him by itself, nor news told now: that one waits before it is
 * written (`tellNow`), so what rang is always there.
 */
export function entriesHeldByMainTurn(
  db: Database,
  now = clock()
): ReadonlySet<number> {
  const since = holdingTurnStart(db, now);
  return new Set(
    since === null
      ? []
      : db
          .query<{ id: number }, [string]>(
            "select id from thread_entry where asked_at >= ? and words is null and coalesce(kind, '') not in ('delivered_part', 'reminder', 'told_now', 'voice_exchange')"
          )
          .all(since)
          .map((e) => e.id)
  );
}
