import { SPOKEN_KEY } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { REPLY_REACTED } from "../../events/events";
import { spokenAsksOf } from "../../host/owner-requests/life-thread";
import type { MainSessionAsk } from "../../wire/main-session-wire";
import type { AgentService } from "../store/agent-service-writes";
import { queue } from "../store/agent-service-writes";
import {
  insertLateReplyEntry,
  insertThreadEntryWithFiles,
  recordThreadEntryOutcome,
  recordThreadEntryTold,
  updateThreadEntryReactions,
} from "../store/thread-writes";

// The thread entries of his asks (`thread_entry`, the agent service's store: `agent-service-reads/agent-service-schema.ts`): the one place that opens one,
// reads one by its key, writes the main session's answer onto one, ends one with a line, records the cards its prompt
// was told of, writes one that follows his ask (an agent's late reply, a forwarded ask's result) and puts a reaction on one
// (his, on an agent's late reply, also to that agent). Its turn link (`turn_id`) is set and cleared by the turn's claim
// and unclaim (`agent-turns/run-agent-turn.ts`) and by a steer (`main-session.ts`), in their own transactions; his
// deletions have their own writer (`thread-deletions.ts`).

/** His ask as a new thread entry, with its files in his order: its id. */
export const openEntry = (db: AgentService["db"], ask: MainSessionAsk) =>
  db.transaction(() =>
    insertThreadEntryWithFiles(db, {
      askedAt: clock().toISOString(),
      files: ask.files,
      key: ask.key ?? null,
      screen: ask.screen ? JSON.stringify(ask.screen) : null,
      ...(ask.wakeStart !== undefined && { wakeStart: ask.wakeStart }),
      words: ask.words ?? "",
    })
  )();

/** The entry his tap sent for the "Hey Life" wake that started at `wakeStart` (its live words), if any. */
export const tappedWakeEntryOf = (db: AgentService["db"], wakeStart: string) =>
  db
    .query<{ id: number }, [string]>(
      "select id from thread_entry where wake_start = ? and deleted_at is null"
    )
    .get(wakeStart)?.id;

/**
 * The entry that already holds the "Hey Life" wake that started at `wakeStart`: the one his tap sent, or the spoken
 * ask the hearing matched to that wake (asked after it), if any.
 */
export function wakeEntryOf(db: AgentService["db"], wakeStart: string) {
  const tapped = tappedWakeEntryOf(db, wakeStart);
  if (tapped !== undefined) {
    return tapped;
  }
  const spoken = db
    .query<{ askKey: string; id: number }, [string]>(
      "select id, ask_key as askKey from thread_entry where asked_at >= ? and ask_key is not null and deleted_at is null"
    )
    .all(wakeStart)
    .filter((e) => SPOKEN_KEY.test(e.askKey));
  const asks = spokenAsksOf(spoken);
  return spoken.find((e) => asks.get(e.askKey)?.wakeStart === wakeStart)?.id;
}

/**
 * An entry with no words of his that follows his ask `entry` while it stands (not deleted): `checked`, its words and
 * the refs it cites, already checked (`checkedTextOf`); `assignment`, the agent whose running agent service turn wrote it (his
 * reaction on it reaches that assignment), none for one no agent service turn wrote. Its id, or null when not written.
 */
export const followEntry = (
  db: AgentService["db"],
  entry: number,
  checked: { refs: string[]; text: string },
  assignment: string | null = null
) =>
  insertLateReplyEntry(db, {
    answer: checked.text,
    assignmentId: assignment,
    at: clock().toISOString(),
    follows: entry,
    refs: checked.refs,
  });

interface StoredEntry {
  answer: string | null;
  answered_at: string | null;
  deleted_at: string | null;
  error: string | null;
  id: number;
  refs: string;
  screen: string | null;
  turn_id: number | null;
  words: string | null;
}

/** The thread entry of the ask kept under key `key`, if any: answered once `answered_at` is set (an answer or an error). */
export const askEntryOf = (db: AgentService["db"], key: string) =>
  db
    .query<StoredEntry, [string]>(
      "select id, words, answer, error, refs, answered_at, deleted_at, screen, turn_id from thread_entry where ask_key = ?"
    )
    .get(key);

/** Writes the main session's answer onto entry `entry` (never a deleted one). */
export const answerEntry = (
  db: AgentService["db"],
  entry: number,
  { refs, text }: { refs: string[]; text: string }
) =>
  recordThreadEntryOutcome(db, entry, {
    answer: text,
    answeredAt: clock().toISOString(),
    refs,
  });

/** Ends entry `entry` with line `why`, answered now when `isEnded` (else a retry under its key asks again); never a deleted one. */
export const endEntryWith = (
  db: AgentService["db"],
  entry: number,
  why: string,
  isEnded: boolean
) =>
  recordThreadEntryOutcome(db, entry, {
    answeredAt: isEnded ? clock().toISOString() : null,
    error: why,
  });

/** Records the cards the prompt of entry `entry` was told were posted (`postedSinceOf`), written as the prompt is built: a retry rewrites its own. */
export const recordTold = (
  db: AgentService["db"],
  entry: number,
  told: readonly string[]
) => recordThreadEntryTold(db, entry, told);

/**
 * Puts reaction `r` by `by` on entry `entry`'s words (Life's) or answer (his): one each, a new one replacing it, null
 * taking it off. His, on an agent's late reply its agent service turn wrote, also reaches that assignment as `reply.reacted`,
 * which wakes its next turn (the main session hears his reactions at his next ask). Whether it changed it, or `missing`
 * when there is no such entry.
 */
export function react(
  db: AgentService["db"],
  entry: number,
  by: "life" | "owner",
  r: string | null
): "changed" | "missing" | "unchanged" {
  const row = db
    .query<
      { assignment: string | null; follows: number | null; reactions: string },
      [number]
    >(
      "select e.reactions, e.follows, t.assignment_id as assignment from thread_entry e left join turn t on t.id = e.turn_id and e.follows is not null where e.id = ? and e.deleted_at is null"
    )
    .get(entry);
  if (!row) {
    return "missing";
  }
  const reactions = JSON.parse(row.reactions) as {
    at: string;
    by: string;
    with: string;
  }[];
  const others = reactions.filter((x) => x.by !== by);
  if (reactions.find((x) => x.by === by)?.with === (r ?? undefined)) {
    return "unchanged";
  }
  const at = clock().toISOString();
  db.transaction(() => {
    updateThreadEntryReactions(
      db,
      entry,
      JSON.stringify(r === null ? others : [...others, { at, by, with: r }])
    );
    if (by === "owner" && r !== null && row.assignment) {
      queue(db, REPLY_REACTED, [
        {
          assignment: row.assignment,
          eventId: `reaction:${entry}:${at}:${r}`,
          payload: { entry, follows: row.follows, with: r },
        },
      ]);
    }
  })();
  return "changed";
}
