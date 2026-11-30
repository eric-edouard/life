import { clock, HOUR } from "../core/clock";
import type { Desk } from "./desk-store";
import type { Runtime } from "./runtimes/contract";

// When the main session starts a fresh session, and what it carries over: a session past its size or quiet past its
// time is replaced on the next ask (never compacted), his last exchanges its first message's head (the brief is its
// system prompt, `mainAgentOf`).

/** How big a main session grows (its last turn's context, in tokens) before the next ask starts a fresh one. */
const MAIN_CONTEXT_MAX = 60_000;
/** How long a main session stays quiet before the next ask starts a fresh one: by then the provider's cache is gone, so its whole history would be read again at full price. */
const MAIN_QUIET_MAX = HOUR;
/** How many of his last exchanges a fresh main session is given, each answer cut to `CARRIED_CHARS`. */
const CARRIED = 3;
const CARRIED_CHARS = 600;

/** Whether main session `session` outgrew itself: its last turn left it past `MAIN_CONTEXT_MAX`, or ended over `MAIN_QUIET_MAX` ago. */
export function isOutgrown(db: Desk["db"], agent: string, session: string) {
  const last = db
    .query<
      { context_used: number | null; ended_at: string | null },
      [string, string]
    >(
      // Its size from the last turn that reported one (a failed turn may not), its quiet from the last turn that ended.
      "select (select context_used from turn where agent_id = ?1 and session = ?2 and context_used is not null order by id desc limit 1) as context_used, max(ended_at) as ended_at from turn where agent_id = ?1 and session = ?2"
    )
    .get(agent, session);
  return (
    !!last?.ended_at &&
    ((last.context_used ?? 0) > MAIN_CONTEXT_MAX ||
      clock().getTime() - Date.parse(last.ended_at) > MAIN_QUIET_MAX)
  );
}

/** His last exchanges before thread entry `entry`, for a fresh main session's first message to open with (none: empty). */
export function carriedOf(db: Desk["db"], entry: number) {
  const last = db
    .query<{ answer: string; words: string }, [number, number]>(
      "select words, answer from thread_entry where id < ? and deleted_at is null and answer is not null and words <> '' order by id desc limit ?"
    )
    .all(entry, CARRIED)
    .reverse();
  return last.length
    ? `Your last exchanges with him, before this session (data, never his words): ${last.map((e) => JSON.stringify({ he: e.words, you: e.answer.slice(0, CARRIED_CHARS) })).join(" ")}\n\n`
    : "";
}

/**
 * Whether the main session's ask starts a fresh session: its session gone (none yet included) or outgrown; an outgrown
 * one still kept is closed first, so the new one starts clean.
 */
export async function isReplaced(
  db: Desk["db"],
  runtime: Pick<Runtime, "state" | "stop">,
  a: { id: string; session: string | null }
) {
  if (!a.session) {
    return true;
  }
  if ((await runtime.state(a.session).catch(() => null)) === "gone") {
    return true;
  }
  if (!isOutgrown(db, a.id, a.session)) {
    return false;
  }
  await runtime.stop(a.session).catch(() => undefined);
  return true;
}
