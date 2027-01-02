import type { Database } from "bun:sqlite";

import { threadEntryRefOf } from "../memory/refs/refs";
import { askFileNamesSqlOf, isAskSqlOf } from "./ask-files";
import { isGoneOf, joinVoiceExchangeSqlOf } from "./thread-reads";

// Read-only queries over thread entry history, exchanges, notices, deletion checks, wake windows, and live activities.

/** Live thread entry ids whose cited `refs` hold a deleted ref, not yet blanked. */
export const unblankedDeletedRefEntryIdsOf = (
  db: Database,
  gone: ReadonlySet<string>
) =>
  db
    .query<{ id: number }, [string]>(
      `with gone as (select value from json_each(?))
         select id from thread_entry
         where deleted_at is null and refs != '[]'
           and exists (select 1 from json_each(refs) where value in gone)
         order by id`
    )
    .all(JSON.stringify([...gone]))
    .map((r) => r.id);

/** Whether `thread_entry` `entryId` is already blanked or hidden by `gone` (directly or via cited `refs`). */
export const isThreadEntryDeleted = (
  db: Database,
  entryId: number,
  gone: ReadonlySet<string>
): boolean => {
  if (gone.has(threadEntryRefOf(entryId))) {
    return true;
  }
  const row = db
    .query<{ deleted_at: string | null; refs: string }, [number]>(
      "select deleted_at, refs from thread_entry where id = ?"
    )
    .get(entryId);
  if (row === null) {
    return false;
  }
  return (
    row.deleted_at !== null ||
    (row.refs !== "[]" && isGoneOf(gone, { id: entryId, refs: row.refs }))
  );
};

/** Highest `thread_entry.id` in the store, or 0 when empty. */
export const maxThreadEntryIdOf = (db: Database): number =>
  db
    .query<{ id: number | null }, []>("select max(id) as id from thread_entry")
    .get()?.id ?? 0;

/** When he tapped the Stop that spent ask key `key`, if one did. */
export const askKeySpentAt = (db: Database, key: string) =>
  db
    .query<{ value: string }, [string]>(
      "select value from cursor where name = ?"
    )
    .get(`ask_key_spent:${key}`)?.value;

/** What `isRequestClosed` and `requestSendHoldOf` read of `thread_entry` `id`: its closed, unconfirmed and live-voice marks, wake and ask key. */
export const requestCloseOf = (db: Database, id: number) =>
  db
    .query<
      {
        askKey: string | null;
        isLiveVoice: number;
        isMarked: number;
        isPartlyUnconfirmed: number;
        wakeStart: string | null;
      },
      [number]
    >(
      "select ask_key as askKey, wake_start as wakeStart, closed.name is not null as isMarked, unconfirmed.name is not null as isPartlyUnconfirmed, live_voice.name is not null as isLiveVoice from thread_entry left join cursor closed on closed.name = 'thread_request_closed:' || thread_entry.id left join cursor unconfirmed on unconfirmed.name = 'thread_partly_unconfirmed:' || thread_entry.id left join cursor live_voice on live_voice.name = 'thread_live_voice:' || thread_entry.id where id = ?"
    )
    .get(id);

interface OwnerAskRow {
  askKey: string | null;
  id: number;
  screen: string | null;
  words: string;
}

/** The newest thread entry before `beforeEntry` that a begun turn of `(agentId, runtime, session)` already saw, or undefined. */
export const lastEntrySeenBySession = (
  db: Database,
  agentId: string,
  runtime: string,
  session: string,
  beforeEntry: number
): number | undefined =>
  db
    .query<{ id: number | null }, [string, string, string, string, number]>(
      "select max(e.id) as id from thread_entry e join turn t on t.id = e.turn_id where t.agent_id = ? and t.session = ? and (t.model = ? or t.model like ? || ':%') and t.begun_at is not null and e.id < ?"
    )
    .get(agentId, session, runtime, runtime, beforeEntry)?.id ?? undefined;

/** Retained asks that reached a turn, including failures. Keep screen data so callers can strip the automatic title. */
export const recentOwnerAsksBefore = (
  db: Database,
  entry: number
): OwnerAskRow[] =>
  db
    .query<OwnerAskRow, [number]>(
      `select id, ask_key as askKey, words, screen from thread_entry where id < ? and deleted_at is null and turn_id is not null and words != '' order by id desc limit 10`
    )
    .all(entry);

/** What was said on one entry of his thread: his words, their answer or why none, and their files' names; or, with no words, what an agent posted on entry `follows`. */
export interface Exchange {
  askKey: string | null;
  acts: string;
  answer: string | null;
  error: string | null;
  files: string | null;
  follows: number | null;
  heardByVoice: string | null;
  id: number;
  /** `first_message` on what Life said first (`firstMessagesSince`). */
  kind: string | null;
  refs: string;
  words: string | null;
}

/** The `limit` newest exchanges before entry `entry` that ended, newest first, not deleted; a reminder's ring is none (`remindersTold`). */
export const exchangesBefore = (
  db: Database,
  entry: number,
  limit: number
): Exchange[] =>
  db
    .query<Exchange, [number, number]>(
      `select e.id, e.ask_key as askKey, e.words, e.answer, e.error, e.refs, e.follows, e.kind, e.acts, voice_exchange.value as heardByVoice, ${askFileNamesSqlOf("e")} as files from thread_entry e ${joinVoiceExchangeSqlOf("e.id")} where e.id < ? and e.deleted_at is null and e.kind is not 'reminder' and ((e.answered_at is not null and ${isAskSqlOf("e")}) or (e.words is null and e.answer is not null)) order by e.id desc limit ?`
    )
    .all(entry, limit);

/** Life's own notices on his thread (`insertNoticeEntry`), not deleted: what each says, of which message on which matter. */
export const noticesOf = (db: Database) =>
  db
    .query<{ answer: string; at: string; matter: string; message: string }, []>(
      "select answer, asked_at as at, refs ->> 0 as message, refs ->> 1 as matter from thread_entry where words is null and follows is null and kind is null and answer is not null and deleted_at is null and refs ->> 1 is not null"
    )
    .all();

/** Whether a notice of Life's own (`insertNoticeEntry`) was ever left on record `ref`: a deleted one counts. */
export const hasNoticeOn = (db: Database, ref: string) =>
  db
    .query(
      "select 1 from thread_entry where words is null and follows is null and kind is null and refs ->> 0 = ? limit 1"
    )
    .get(ref) !== null;

/** An ask and how it ended, when it ended without an answer. */
interface EndedAsk {
  askedAt: string;
  askKey: string | null;
  acts: string;
  refs: string;
  error: string | null;
  id: number;
  words: string | null;
}

/** The `limit` newest entries of his before `entry`, newest first, not deleted; never a notice of Life's own (`insertNoticeEntry`). */
export const endedAsksBefore = (
  db: Database,
  entry: number,
  limit: number
): EndedAsk[] =>
  db
    .query<EndedAsk, [number, number]>(
      "select id, ask_key as askKey, asked_at as askedAt, words, error, acts, refs from thread_entry where id < ? and follows is null and deleted_at is null and (words is not null or answer is null) order by id desc limit ?"
    )
    .all(entry, limit);

/** Entry `entry`'s words and how it ended, unless deleted. */
export const endedAskOf = (db: Database, entry: number): EndedAsk | undefined =>
  db
    .query<EndedAsk, [number]>(
      "select id, ask_key as askKey, asked_at as askedAt, words, error, acts, refs from thread_entry where id = ? and deleted_at is null"
    )
    .get(entry) ?? undefined;

/** Whether entry `entry` still waits for its answer: neither ended nor deleted. */
export const isEntryOpen = (db: Database, entry: number): boolean =>
  db
    .query(
      "select 1 from thread_entry where id = ? and answered_at is null and deleted_at is null"
    )
    .get(entry) !== null;

/** What entry `entry` says and since when, unless deleted. */
export const saidOnEntry = (db: Database, entry: number) =>
  db
    .query<{ at: string; said: string }, [number]>(
      "select asked_at as at, answer as said from thread_entry where id = ? and deleted_at is null and answer is not null"
    )
    .get(entry);

/** The `ask_key` of a live (non-deleted) `thread_entry`, or null. */
export const readLiveEntryAskKey = (db: Database, id: number) =>
  db
    .query<{ ask_key: string | null }, [number]>(
      "select ask_key from thread_entry where id = ? and deleted_at is null"
    )
    .get(id)?.ask_key ?? null;

/** Whether a `thread_entry` with `ask_key = key` already exists (used for `host_updated:<from>><to>` idempotency). */
export const hasHostUpdatedEntry = (db: Database, key: string): boolean =>
  db
    .query<{ id: number }, [string]>(
      "select id from thread_entry where ask_key = ? limit 1"
    )
    .get(key) !== null;

/** Most recent root `thread_entry` row (`follows is null`), or null when none exists. */
export const latestRootThreadEntryOf = (db: Database) =>
  db
    .query<
      {
        answered_at: string | null;
        deleted_at: string | null;
        id: number;
        turn_id: number | null;
      },
      []
    >(
      "select id, turn_id, answered_at, deleted_at from thread_entry where follows is null and kind is null order by id desc limit 1"
    )
    .get();

/** Tapped wake `thread_entry` rows asked at or after `sinceIso` (deleted entries included). */
export const tappedWakeEntriesSinceOf = (db: Database, sinceIso: string) =>
  db
    .query<
      {
        askedAt: string;
        id: number;
        isCancelled: number;
        sentAt: string | null;
        speechStart: string | null;
        wakeStart: string;
      },
      [string]
    >(
      "select id, wake_start as wakeStart, wake_sent_at as sentAt, speech.value as speechStart, asked_at as askedAt, ((deleted_at is not null and words = '') or kind = 'wake_dismissed') as isCancelled from thread_entry left join cursor speech on speech.name = 'thread_speech_start:' || thread_entry.id where wake_start is not null and asked_at >= ? order by isCancelled desc, id desc"
    )
    .all(sinceIso);

/** `thread_entry` rows with `asked_at` in `[fromIso, toIso]` inclusive (deleted entries included). */
export const threadEntriesAskedBetweenOf = (
  db: Database,
  fromIso: string,
  toIso: string
) =>
  db
    .query<
      {
        askKey: string | null;
        askedAt: string;
        id: number;
        isCancelled: number;
        sentAt: string | null;
        speechStart: string | null;
        wakeStart: string | null;
      },
      [string, string]
    >(
      "select id, ask_key as askKey, asked_at as askedAt, wake_start as wakeStart, wake_sent_at as sentAt, speech.value as speechStart, ((deleted_at is not null and words = '') or kind = 'wake_dismissed') as isCancelled from thread_entry left join cursor speech on speech.name = 'thread_speech_start:' || thread_entry.id where asked_at >= ? and asked_at <= ?"
    )
    .all(fromIso, toIso);

/** What an ask's Live Activity reads of its entry `id` (not deleted). */
export const liveActivityThreadEntryOf = (db: Database, id: number) =>
  db
    .query<
      {
        answer: string | null;
        answered_at: string | null;
        asked_at: string;
        ask_key: string | null;
        error: string | null;
        id: number;
        refs: string;
        turn_id: number | null;
        words: string | null;
      },
      [number]
    >(
      "select id, ask_key, asked_at, words, answer, answered_at, error, refs, turn_id from thread_entry where id = ? and deleted_at is null"
    )
    .get(id);

/** The stored rows of the live activities: the cursors named from `prefix` on. */
export const liveActivityRowsOf = (db: Database, prefix: string) =>
  db
    .query<{ name: string; value: string }, [string]>(
      "select name, value from cursor where name glob ?1 || '*' order by name"
    )
    .all(prefix);
