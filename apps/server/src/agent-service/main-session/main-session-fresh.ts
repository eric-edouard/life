import { AGENT_SERVICE_RUN } from "../../agent-service-reads/agent-service-read";
import { isAskSqlOf } from "../../agent-service-reads/ask-files";
import { clock, HOUR, MIN } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { briefText } from "../../models/prompt-parts";
import { runCompactionTurn } from "../agent-turns/run-agent-turn";
import type { Runtime, Usage } from "../runtimes/contract";
import { AGENT_CONTEXT_TOKENS } from "../runtimes/contract";
import { KEEP_WARM_MS } from "../runtimes/session-runtime";
import type { AgentService } from "../store/agent-service-writes";

// The main session's size rules: a big session quiet for a while is compacted in the background (his yes, 6 Dec 2026), so
// his next ask lands in the same small session; one past half an agent's window, or big and quiet past its time with no
// compaction since, starts fresh on the next ask, his last exchanges its first message's head (the brief is its system
// prompt, `mainAgentOf`).

/**
 * How big a main session grows (its last turn's context, in tokens) before the next ask starts a fresh one: half an
 * agent's window (his one window, 6 Dec 2026), so a turn never reaches its runtime's own compaction near the window and a
 * 200k model's session still starts fresh. A fresh one starts near 50k.
 */
const MAIN_CONTEXT_MAX = AGENT_CONTEXT_TOKENS / 2;
/** How big a quiet main session is before it is compacted: below it, a fresh one's brief is most of it, little talk to shrink. */
const MAIN_COMPACT_FROM = AGENT_CONTEXT_TOKENS / 4;
/** How long a main session is quiet before it is compacted: 47% of his asks come over 10 minutes after the last answer, only 4% between 5 and 10 (80 asks, Dec 2026). */
const MAIN_COMPACT_QUIET = 10 * MIN;
/** How long a big main session stays quiet before the next ask starts a fresh one, when no compaction shrank it: by then the provider's cache is gone, so its whole history would be read again at full price. */
const MAIN_QUIET_MAX = HOUR;
/** How many of his last exchanges a fresh main session is given, each answer cut to `CARRIED_CHARS`. */
const CARRIED = 3;
const CARRIED_CHARS = 600;

/**
 * Each agent service's compactions of its main session in this process: the session being compacted, the last one tried (when
 * it began, whether it compacted), and when his presence last warmed it (`keptAt`). ponytail: in memory, owned by the agent service helper's process (the one that runs Ask Life's
 * turns); a restart forgets them, and a big session quiet past `MAIN_QUIET_MAX` starts fresh as before. A store column
 * when that bites.
 */
const compactions = new WeakMap<
  AgentService["db"],
  {
    compacting?: string;
    keptAt?: number;
    last?: { at: number; isCompacted: boolean; session: string };
  }
>();
const compactionsOf = (db: AgentService["db"]) => {
  const c = compactions.get(db) ?? {};
  compactions.set(db, c);
  return c;
};

/** Main session `session`'s last turn: its size (from the last turn that reported one: a failed turn may not), when the last turn ended, and whether a turn of the agent's is open. */
function lastTurnOf(db: AgentService["db"], agent: string, session: string) {
  const last = db
    .query<
      { context_used: number | null; ended_at: string | null; open: number },
      [string, string]
    >(
      `select (select context_used from turn where agent_id = ?1 and session = ?2 and context_used is not null order by id desc limit 1) as context_used, (select max(ended_at) from turn where agent_id = ?1 and session = ?2 and ${AGENT_SERVICE_RUN}) as ended_at, exists (select 1 from turn where agent_id = ?1 and ended_at is null) as open`
    )
    .get(agent, session);
  return {
    contextUsed: last?.context_used ?? 0,
    endedAt: last?.ended_at ? Date.parse(last.ended_at) : undefined,
    isOpen: !!last?.open,
  };
}

/** The compaction of `session` tried since its last turn ended (`endedAt`), if any. */
const compactionSince = (
  db: AgentService["db"],
  session: string,
  endedAt: number
) => {
  const { last } = compactionsOf(db);
  return last?.session === session && last.at > endedAt ? last : undefined;
};

/**
 * Whether main session `session` outgrew itself: unless compacted since its last turn, that turn left it past
 * `MAIN_CONTEXT_MAX`, or past `MAIN_COMPACT_FROM` and over `MAIN_QUIET_MAX` ago. A small session is kept past the hour:
 * read again, it costs no more than a fresh start, and keeps his talk.
 */
export function isOutgrown(
  db: AgentService["db"],
  agent: string,
  session: string
) {
  const { contextUsed, endedAt } = lastTurnOf(db, agent, session);
  if (
    endedAt === undefined ||
    compactionSince(db, session, endedAt)?.isCompacted
  ) {
    return false;
  }
  return (
    contextUsed > MAIN_CONTEXT_MAX ||
    (contextUsed > MAIN_COMPACT_FROM &&
      clock().getTime() - endedAt > MAIN_QUIET_MAX)
  );
}

/**
 * Whether main session `session` is compacted now: no turn of the agent's open, its last past `MAIN_COMPACT_FROM` and
 * quiet `MAIN_COMPACT_QUIET`, none tried since, and his presence not keeping it warm (`KEEP_WARM_MS` since `keptNow`):
 * compacting closes the warm process, and his ask then starts fresh.
 */
export function isCompactable(
  db: AgentService["db"],
  agent: string,
  session: string
) {
  const { contextUsed, endedAt, isOpen } = lastTurnOf(db, agent, session);
  const { compacting, keptAt } = compactionsOf(db);
  const now = clock().getTime();
  return (
    !isOpen &&
    endedAt !== undefined &&
    contextUsed > MAIN_COMPACT_FROM &&
    now - endedAt >= MAIN_COMPACT_QUIET &&
    compacting === undefined &&
    !(keptAt !== undefined && now - keptAt < KEEP_WARM_MS) &&
    !compactionSince(db, session, endedAt)
  );
}

/** His presence warms the main session now (`keepMainSession`): no compaction closes it while it stays warm. */
export const keptNow = (db: AgentService["db"]) => {
  compactionsOf(db).keptAt = clock().getTime();
};

/**
 * Compacts agent `a`'s main session (`Runtime.compact`) as its claimed compaction turn (`runCompactionTurn`, which
 * records what it spent), noting how it went; the caller checked `isCompactable` in the same step, so an ask that comes
 * now finds it `compacting` (`freshenSession`).
 */
export async function compactSession(
  agentService: AgentService,
  compact: () => Promise<Usage | undefined>,
  a: Parameters<typeof runCompactionTurn>[1] & { session: string }
) {
  const { session } = a;
  const c = compactionsOf(agentService.db);
  c.compacting = session;
  const at = clock().getTime();
  try {
    if (await runCompactionTurn(agentService, a, compact)) {
      c.last = { at, isCompacted: true, session };
    }
  } catch (error) {
    c.last = { at, isCompacted: false, session };
    throw error;
  } finally {
    c.compacting = undefined;
  }
}

/** Whether main session `session` is being compacted now: his presence leaves it be (`keepMainSession`). */
export const isCompacting = (db: AgentService["db"], session: string) =>
  compactionsOf(db).compacting === session;

/**
 * His last exchanges before thread entry `entry`, for a fresh main session's first message to open with (none: empty):
 * recorded content of earlier turns in one data block, never this turn's instruction.
 */
export function carriedOf(db: AgentService["db"], entry: number) {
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
    ? `${briefText("main-session-carried.v1", [], { exchanges: asDataOf("carried_exchanges", last.map((e) => JSON.stringify({ answered: e.answer.slice(0, CARRIED_CHARS), asked: e.words, ...(e.files ? { files: e.files } : {}) })).join(" ")) })}\n\n`
    : "";
}

/**
 * Whether the main session's ask starts a fresh session, ending an outgrown one first (`Runtime.stop`): its session
 * gone (none yet included), outgrown, or being compacted (his ask never waits on it: the compaction is stopped, and a
 * fresh session answers sooner than the whole session read again).
 */
export async function freshenSession(
  db: AgentService["db"],
  runtime: Pick<Runtime, "state" | "stop">,
  a: { id: string; session: string | null }
) {
  if (!a.session) {
    return true;
  }
  if ((await runtime.state(a.session).catch(() => null)) === "gone") {
    return true;
  }
  if (isCompacting(db, a.session)) {
    // His ask never waits on it: the stop lets the session go at the call (`Runtime.stop`), its process ends behind.
    runtime.stop(a.session).catch(() => undefined);
    return true;
  }
  if (!isOutgrown(db, a.id, a.session)) {
    return false;
  }
  await runtime.stop(a.session).catch(() => undefined);
  return true;
}
