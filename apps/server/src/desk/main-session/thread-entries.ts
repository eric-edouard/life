import { clock } from "../../core/clock";
import { REPLY_REACTED } from "../../events/events";
import type {
  MainSessionAsk,
  MainSessionScreen,
} from "../../records/main-session-wire";
import { type Desk, queue } from "../store/desk-writes";

// The thread entries of his asks (`thread_entry`, the desk's store: `desk-store/desk-schema.ts`): the one place that opens one,
// reads one by its key, writes the main session's answer onto one, ends one with a line, records the cards its prompt
// was told of, writes one that follows his ask (an agent's late reply, Life work going live) and puts a reaction on one
// (his, on an agent's late reply, also to that agent). Its turn link (`turn_id`) is set and cleared by the turn's claim
// and unclaim (`agent-turns/run-agent-turn.ts`) and by a steer (`main-session.ts`), in their own transactions; his
// deletions have their own writer (`thread-deletions.ts`).

/** His screen as entry kept it with his ask (`openEntry` writes it), or nothing; its `title` is the open thing's, never his words. */
export const screenOf = (stored: string | null | undefined) =>
  stored ? { screen: JSON.parse(stored) as MainSessionScreen } : {};

/** His ask as a new thread entry, with its files in his order: its id. */
export const openEntry = (db: Desk["db"], ask: MainSessionAsk) => {
  const entry = db.transaction(() => {
    const id = Number(
      db.run(
        "insert into thread_entry (ask_key, asked_at, words, screen) values (?, ?, ?, ?)",
        [
          ask.key ?? null,
          clock().toISOString(),
          ask.words ?? "",
          ask.screen ? JSON.stringify(ask.screen) : null,
        ]
      ).lastInsertRowid
    );
    for (const [position, f] of (ask.files ?? []).entries()) {
      db.run(
        "insert into thread_entry_file (entry_id, position, file_id, name, type) values (?, ?, ?, ?, ?)",
        [id, position, f.id, f.name, f.type]
      );
    }
    return id;
  })();
  return entry;
};

/**
 * An entry with no words of his that follows his ask `entry` while it stands (not deleted): `checked`, its words and
 * the refs it cites, already checked (`checkedTextOf`); `assignment`, the agent whose running desk turn wrote it (his
 * reaction on it reaches that assignment), none for one no desk turn wrote. Its id, or null when not written.
 */
export const followEntry = (
  db: Desk["db"],
  entry: number,
  checked: { refs: string[]; text: string },
  assignment: string | null = null
) => {
  const r = db.run(
    "insert into thread_entry (asked_at, answer, refs, answered_at, follows, turn_id) select ?1, ?2, ?3, ?1, id, (select id from turn where assignment_id = ?5 and ended_at is null) from thread_entry where id = ?4 and deleted_at is null",
    [
      clock().toISOString(),
      checked.text,
      JSON.stringify(checked.refs),
      entry,
      assignment,
    ]
  );
  return r.changes > 0 ? Number(r.lastInsertRowid) : null;
};

interface StoredEntry {
  answer: string | null;
  answered_at: string | null;
  deleted_at: string | null;
  error: string | null;
  id: number;
  refs: string;
  turn_id: number | null;
  words: string | null;
}

/** The thread entry of the ask kept under key `key`, if any: answered once `answered_at` is set (an answer or an error). */
export const askEntryOf = (db: Desk["db"], key: string) =>
  db
    .query<StoredEntry, [string]>(
      "select id, words, answer, error, refs, answered_at, deleted_at, turn_id from thread_entry where ask_key = ?"
    )
    .get(key);

/** Writes the main session's answer onto entry `entry` (never a deleted one). */
export const answerEntry = (
  db: Desk["db"],
  entry: number,
  { refs, text }: { refs: string[]; text: string }
) =>
  db.run(
    "update thread_entry set answer = ?, refs = ?, answered_at = ? where id = ? and deleted_at is null",
    [text, JSON.stringify(refs), clock().toISOString(), entry]
  );

/** Ends entry `entry` with line `why`, answered now when `isEnded` (else a retry under its key asks again); never a deleted one. */
export const endEntryWith = (
  db: Desk["db"],
  entry: number,
  why: string,
  isEnded: boolean
) =>
  db.run(
    "update thread_entry set error = ?, answered_at = ? where id = ? and deleted_at is null",
    [why, isEnded ? clock().toISOString() : null, entry]
  );

/** Records the cards the prompt of entry `entry` was told were posted (`postedSinceOf`), written as the prompt is built: a retry rewrites its own. */
export const recordTold = (
  db: Desk["db"],
  entry: number,
  told: readonly string[]
) =>
  db.run("update thread_entry set told = ? where id = ?", [
    JSON.stringify(told),
    entry,
  ]);

/**
 * Puts reaction `r` by `by` on entry `entry`'s words (Life's) or answer (his): one each, a new one replacing it, null
 * taking it off. His, on an agent's late reply its desk turn wrote, also reaches that assignment as `reply.reacted`,
 * which wakes its next turn (the main session hears his reactions at his next ask). Whether it changed it, or `missing`
 * when there is no such entry.
 */
export function react(
  db: Desk["db"],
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
    db.run("update thread_entry set reactions = ? where id = ?", [
      JSON.stringify(r === null ? others : [...others, { at, by, with: r }]),
      entry,
    ]);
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
