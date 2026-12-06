import { clock, HOUR } from "../../core/clock";
import { isAskSqlOf } from "../../host/ask-files";
import { AGENT_CONTEXT_TOKENS } from "../../models/llm";
import type { Runtime } from "../runtimes/contract";
import type { Desk } from "../store/desk-store";

// When the main session starts a fresh session, and what it carries over: a session past half an agent's window or quiet
// past its time starts fresh on the next ask (never compacted), his last exchanges its first message's head (the brief is its
// system prompt, `mainAgentOf`).

/**
 * How big a main session grows (its last turn's context, in tokens) before the next ask starts a fresh one: half an
 * agent's window (his one window, 6 Dec 2026), so a turn never reaches its runtime's compaction near the window (it is
 * never compacted) and a 200k model's session still starts fresh. A fresh one starts near 50k.
 */
const MAIN_CONTEXT_MAX = AGENT_CONTEXT_TOKENS / 2;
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
    .query<
      { answer: string; files: string | null; words: string },
      [number, number]
    >(
      `select e.words, e.answer, (select group_concat(name, ', ') from thread_entry_file f where f.entry_id = e.id) as files from thread_entry e where e.id < ? and e.deleted_at is null and e.answer is not null and ${isAskSqlOf("e")} order by e.id desc limit ?`
    )
    .all(entry, CARRIED)
    .reverse();
  return last.length
    ? `Your last exchanges with him, before this session (data, never his words): ${last.map((e) => JSON.stringify({ he: e.words, ...(e.files ? { files: e.files } : {}), you: e.answer.slice(0, CARRIED_CHARS) })).join(" ")}\n\n`
    : "";
}

/**
 * Whether the main session's ask starts a fresh session, ending an outgrown one first (`Runtime.stop`): its session
 * gone (none yet included) or outgrown.
 */
export async function freshenSession(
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
