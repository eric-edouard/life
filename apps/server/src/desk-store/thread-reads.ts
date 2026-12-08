import type { Database } from "bun:sqlite";
import { deletionsNow } from "../memory/memory-files";
import { isAskSqlOf } from "./ask-files";
import { hasColumn } from "./desk-shape";
import { HANDED_END, type HandedKind } from "./desk-turn-reads";

// The desk store's reads behind his thread: his thread entries and their handed work, the asks waiting on the
// answerer, what the desk handed it, his words told on a matter and the agents' quiet lines. Raw rows only; the
// thread's shaping, its joins with memory and its wakes stay with their callers (`host/life-thread.ts`,
// `host/event-poll.ts`).

/** A thread entry as the thread reads it. */
export interface ThreadEntryRow {
  answer: string | null;
  answered_at: string | null;
  asked_at: string;
  error: string | null;
  follows: number | null;
  id: number;
  reactions: string;
  refs: string;
  words: string | null;
}

/** The entries asked in [`from`, `to`), not deleted, oldest first. */
export const threadEntriesAskedIn = (db: Database, from: string, to: string) =>
  db
    .query<ThreadEntryRow, [string, string]>(
      "select id, asked_at, words, answer, error, refs, reactions, answered_at, follows from thread_entry where asked_at >= ? and asked_at < ? and deleted_at is null order by asked_at"
    )
    .all(from, to);

/** Whether any entry was asked before `at`. */
export const hasThreadEntryBefore = (db: Database, at: string) =>
  Boolean(
    db.query("select 1 from thread_entry where asked_at < ? limit 1").get(at)
  );

/** Entry `entry`'s handed work, oldest first: its kind, since when, its assignment and that one's matter, and whether it runs. */
export const handedWorkOfEntry = (db: Database, entry: number) =>
  db
    .query<
      {
        assignment_id: string;
        handed_at: string;
        kind: HandedKind;
        matter: string | null;
        running: number;
      },
      [number]
    >(
      `select h.kind, h.handed_at, h.assignment_id, (select s.matter_id from assignment s where s.id = h.assignment_id) as matter, ${HANDED_END} is null as running from handed_work h where h.entry_id = ? order by h.handed_at`
    )
    .all(entry);

/** Whether a queued event `base` (or one matching `glob`) is neither consumed nor dropped yet. */
export const hasPendingEventMatching = (
  db: Database,
  base: string,
  glob: string
) =>
  Boolean(
    db
      .query(
        "select 1 from event where (event_id = ?1 or event_id glob ?2) and consumed_at is null and dropped_at is null"
      )
      .get(base, glob)
  );

/** Entry `entry` unless deleted: its words, when, and what it cited. */
export const threadEntryOf = (db: Database, entry: number) =>
  db
    .query<
      Pick<ThreadEntryRow, "asked_at" | "id" | "refs" | "words">,
      [number]
    >(
      "select id, asked_at, words, refs from thread_entry where id = ? and deleted_at is null"
    )
    .get(entry);

/** Entry `entry` and up to `before` entries asked in [`from`, `at`), not deleted, newest first. */
export const threadEntriesUpTo = (
  db: Database,
  entry: number,
  from: string,
  at: string,
  before: number
) =>
  db
    .query<
      Pick<ThreadEntryRow, "answer" | "asked_at" | "id" | "refs" | "words">,
      [string, string, number, number]
    >(
      "select id, asked_at, words, answer, refs from thread_entry where deleted_at is null and asked_at >= ? and (asked_at < ? or id = ?) order by asked_at desc limit ?"
    )
    .all(from, at, entry, before + 1);

/** Every entry not yet blanked: its words, answer and refs. */
export const undeletedThreadEntriesOf = (db: Database) =>
  db
    .query<Pick<ThreadEntryRow, "answer" | "id" | "refs" | "words">, []>(
      "select id, words, answer, refs from thread_entry where deleted_at is null order by id"
    )
    .all();

/** His time of asking Life last (the newest thread entry), none before his first. */
export const latestAskedAtOf = (db: Database) =>
  db
    .query<{ at: string | null }, []>(
      "select max(asked_at) as at from thread_entry"
    )
    .get()?.at ?? null;

/**
 * His thread entries asked after `since` still waiting on an answer from outside: words, no answer, no error, no turn (a
 * native turn's entry is the main session's), not deleted. The desk resumes these after a restart (`resumeOutsideAsks`).
 */
export const waitingAsksOf = (db: Database, since: string) =>
  db
    .query<
      {
        ask_key: string | null;
        asked_at: string;
        id: number;
        screen: string | null;
        words: string;
      },
      [string]
    >(
      `select id, ask_key, asked_at, screen, words from thread_entry e where asked_at > ? and ${isAskSqlOf("e")} and answer is null and error is null and turn_id is null and deleted_at is null order by id`
    )
    .all(since);

/** The last row the desk handed the answerer before `at` (0 when none). */
export const latestAnswererRowBefore = (db: Database, at: string) =>
  db
    .query<{ n: number | null }, [string]>(
      "select max(rowid) as n from answerer_event where handed_at < ?"
    )
    .get(at)?.n ?? 0;

/** The events named `name` the desk handed the answerer past row `after`, in order. */
export const answererEventsAfter = (
  db: Database,
  name: string,
  after: number
) =>
  db
    .query<
      { handed_at: string; payload: string; row: number },
      [string, number]
    >(
      "select rowid as row, payload, handed_at from answerer_event where name = ? and rowid > ? order by rowid"
    )
    .all(name, after);

/** His words told to matter `id`'s workers, oldest first; a deleted thread entry's never. Its kind: `redraft` is a change he asked of a draft. */
export const toldOnMatterOf = (db: Database, id: string) =>
  db
    .query<{ at: string; kind: string; words: string }, [string]>(
      "select h.handed_at as at, h.kind, e.words from handed_work h join assignment s on s.id = h.assignment_id join thread_entry e on e.id = h.entry_id where s.matter_id = ? and e.deleted_at is null and e.words is not null order by h.handed_at, h.rowid"
    )
    .all(id);

/** A quiet line's ref, as a deletion names it (`threadEntriesHolding`): its assignment and its revision, so a deletion hides that line only; the desk deletes it on its tick. */
export const quietLineRefOf = (line: { assignment_id: string; rev: string }) =>
  `quiet:${line.assignment_id}@${line.rev}`;

/** Whether a deletion named this quiet line (hidden until the desk deletes it). */
export const isQuietLineDeleted = (line: {
  assignment_id: string;
  rev: string;
}) => deletionsNow().refs.has(quietLineRefOf(line));

/** Assignment `id`'s quiet line (docs/glossary.md): what its agent last said it does now and when it expects the work done; none before it gave one, or once a deletion named it. */
export function quietLineOf(db: Database, id: string) {
  if (!hasColumn(db, "quiet_line", "rev")) {
    return;
  }
  const line = db
    .query<
      {
        assignment_id: string;
        at: string;
        doing: string;
        eta: string | null;
        rev: string;
      },
      [string]
    >(
      "select assignment_id, doing, eta, at, rev from quiet_line where assignment_id = ?"
    )
    .get(id);
  return line && !isQuietLineDeleted(line) ? line : undefined;
}

/** Every quiet line's words, by assignment; none in a store the desk has not opened since quiet lines came. */
export const quietLinesOf = (db: Database) =>
  hasColumn(db, "quiet_line", "rev")
    ? db
        .query<{ assignment_id: string; doing: string; rev: string }, []>(
          "select assignment_id, doing, rev from quiet_line order by assignment_id"
        )
        .all()
    : [];
