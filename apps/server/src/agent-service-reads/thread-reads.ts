import type { Database } from "bun:sqlite";

import { z } from "zod";

import { parseJsonWith } from "../core/json";
import { pushIdOf } from "../core/push-id";
import { deletionsNow } from "../memory/corrections/corrections";
import { threadEntryRefOf } from "../memory/refs/refs";
import type { VisualBody } from "../wire/answer-blocks";
import { readAgentServiceStore } from "./agent-service-read";
import { askFileNamesSqlOf, isAskSqlOf } from "./ask-files";
import { readThreadVisual } from "./thread-visual-reads";
import { MAIN_ASK } from "./turn-event-reads";

// External host callers still import these thread-activity reads through `thread-reads.ts`.
export {
  askTimingOf,
  entriesOfCards,
  handedActivityOf,
  handedWorkOfEntry,
  hasPendingEventMatching,
  quietLineOf,
  quietLineRefOf,
  quietLinesOf,
  readProviderTurnTimes,
  toldNowSince,
  toldOnMatterOf,
  workerUpdatesSince,
} from "./thread-activity-reads";

// Core thread page & visibility reads behind his thread (`host/life-thread/life-thread.ts`).
// Internal history, exchange, deletion, wake-window, and live-activity reads live in `thread-history-reads.ts`;
// visual block parsing lives in `thread-visual-reads.ts`; activity & quiet-line reads live in `thread-activity-reads.ts`.

export const SPOKEN_KEY = /^entry_[a-f0-9]{12}$/u;

/**
 * One opaque push ID per thread exchange so APNs replaces the "heard" receipt with the answer or failure
 * on iPhone and Watch (owner decision, 17 Dec 2026: "Replace with answer").
 */
export const threadPushIdOf = (entryId: number): string =>
  pushIdOf(`thread:${entryId}`);

/** Include entries hidden before the next cleanup tick, even outside the current page. */
export const deletedThreadEntriesOf = (
  db: Database,
  gone: ReadonlySet<string>
) =>
  db
    .query<{ id: number; key: string | null }, [string]>(
      `with gone as (select value from json_each(?))
         select id, ask_key as key from thread_entry
         where deleted_at is not null or 'thread:' || id in gone
           or (refs != '[]' and exists (select 1 from json_each(refs) where value in gone))
         order by id`
    )
    .all(JSON.stringify([...gone]));

/** The ask thread entry `id` came from, while the entry is not deleted. */
export const askKeyOfEntry = (db: Database, id: number) =>
  db
    .query<{ key: string | null }, [number]>(
      "select ask_key as key from thread_entry where id = ? and deleted_at is null"
    )
    .get(id)?.key ?? undefined;

/** Join for what he said to a voice that answered without asking Life (`insertVoiceExchangeEntry`), of the entry `id` names. */
export const joinVoiceExchangeSqlOf = (id: string) =>
  `left join cursor voice_exchange on voice_exchange.name = 'voice_exchange:' || ${id}`;

// An entry that ended with no words of its own was answered on his next message of the turn, else on the one before.
const threadPageSql = (selection: string): string => `with page as (
    select id, ask_key as askKey, turn_id, asked_at, words, screen, answer, error, refs, reactions, answered_at, follows, acts, wake_start as wakeStart, wake_sent_at as wakeSentAt
    from thread_entry where deleted_at is null and ${selection}
  ), answered as (
    select turn_id, id from thread_entry
    where turn_id in (select turn_id from page where answered_at is not null and follows is null and coalesce(answer, '') = '' and error is null)
      and follows is null and deleted_at is null and coalesce(answer, '') != ''
  ), reply_target as (
    select page.id as page_id,
      coalesce(
        min(case when answered.id > page.id then answered.id end),
        max(case when answered.id < page.id then answered.id end)
      ) as replyEntry
    from page
    join answered on answered.turn_id = page.turn_id
    where page.answered_at is not null and page.follows is null and coalesce(page.answer, '') = '' and page.error is null
    group by page.id
  )
  select page.id, askKey, asked_at, words, screen, answer, error, refs, reactions, answered_at, follows, acts, wakeStart, wakeSentAt,
    speech.value as wakeSpeechStart,
    press.value as pressId,
    paused.name is not null as isPendantPaused,
    peer_direct.value as peerDirect,
    voice_exchange.value as heardByVoice,
    reply_target.replyEntry
  from page
  left join reply_target on reply_target.page_id = page.id
  left join cursor speech on speech.name = 'thread_speech_start:' || page.id
  left join cursor press on press.name = 'thread_press:' || page.id
  left join cursor paused on paused.name = 'thread_press_paused:' || page.id
  left join cursor peer_direct on peer_direct.name = 'peer_direct:' || page.id
  ${joinVoiceExchangeSqlOf("page.id")}
  order by page.id`;

/** A thread entry as the thread reads it. */
export interface ThreadEntryRow {
  /** What its turn's writes confirmed (`MainSessionAct[]` as JSON). */
  acts: string;
  answer: string | null;
  answered_at: string | null;
  asked_at: string;
  askKey: string | null;
  error: string | null;
  follows: number | null;
  /** What he said to a voice that answered without asking Life. Data, never his ask. */
  heardByVoice: string | null;
  id: number;
  /** The pendant was paused at the press that opened it (0 or 1). */
  isPendantPaused: number;
  /** Structured metadata for a `peer_direct` entry (`PeerDirectMeta` as JSON), if stored. */
  peerDirect: string | null;
  /** The pendant press that opened it, as his phone named it. */
  pressId: string | null;
  reactions: string;
  refs: string;
  replyEntry: number | null;
  /** What was open in front of him as he wrote it (`MainSessionScreen` as JSON), if stored. */
  screen: string | null;
  /** The submitted audio end instant for a tapped or verified "Hey Life" ask, if stored. */
  wakeSentAt: string | null;
  /** Captured audio start of a tapped or verified "Hey Life" ask when distinct from `wakeStart` (pre-roll). */
  wakeSpeechStart: string | null;
  /** The "Hey Life" wake whose live words his tap sent as this ask, if it was one. */
  wakeStart: string | null;
  words: string | null;
}

/** A thread page's maximum rows; callers continue explicitly by entry id. */
export const THREAD_PAGE = 200;

/** Entries in [`from`, `to`), not deleted, oldest first within the newest bounded page; `beforeId` continues backward. */
export const threadEntriesAskedIn = (
  db: Database,
  from: string,
  to: string,
  {
    beforeId = Number.MAX_SAFE_INTEGER,
    limit = THREAD_PAGE,
  }: { beforeId?: number; limit?: number } = {}
) => {
  const rows = db
    .query<ThreadEntryRow, [string, string, number, number]>(
      threadPageSql(
        "asked_at >= ? and asked_at < ? and id < ? order by id desc limit ?"
      )
    )
    .all(from, to, beforeId, Math.max(1, Math.min(THREAD_PAGE, limit)));
  return rows;
};

/** The standing entries of `ids` with the answer his thread shows for each: one with no words of its own has another's (`replyEntry`). */
export const threadEntriesShownOf = (db: Database, ids: readonly number[]) => {
  const read = (wanted: readonly number[]) =>
    db
      .query<ThreadEntryRow, [string]>(
        threadPageSql("id in (select value from json_each(?))")
      )
      .all(JSON.stringify(wanted));
  const rows = read(ids);
  const replies = new Map(
    read(rows.flatMap((e) => e.replyEntry ?? [])).map((e) => [e.id, e])
  );
  return rows.map((entry) => ({
    entry,
    reply: entry.replyEntry === null ? entry : replies.get(entry.replyEntry),
  }));
};

/** Read-only store wrapper for `readThreadVisual` (safe when the agent service store is absent or unmigrated). */
export const readThreadVisualFromStore = (
  entryId: number,
  index = 0
): VisualBody | undefined => {
  const res = readAgentServiceStore(
    (db) => readThreadVisual(db, entryId, index),
    undefined
  );
  return res.state === "ok" ? res.value : undefined;
};

/** Whether Life has spoken first since `sinceIso`: a deleted entry counts. */
export const hasSpokenFirstSince = (db: Database, sinceIso: string) =>
  db
    .query(
      "select 1 from thread_entry where kind = 'first_message' and asked_at >= ? limit 1"
    )
    .get(sinceIso) !== null;

/** What he asked Life since `sinceIso`, and his last 10 asks whatever their age, oldest first, not deleted: his words, his files' names, or both. */
export const ownerAsksSince = (db: Database, sinceIso: string) =>
  db
    .query<
      {
        at: string;
        files: string | null;
        id: number;
        refs: string;
        words: string;
      },
      [string]
    >(
      `with asks as (select e.id, e.asked_at as at, e.refs, e.words, ${askFileNamesSqlOf("e")} as files from thread_entry e where ${isAskSqlOf("e")} and e.deleted_at is null)
       select * from asks where at >= ? or id in (select id from asks order by id desc limit 10) order by id`
    )
    .all(sinceIso);

/** Life's first messages since `sinceIso`, oldest first, not deleted: what each said, his reactions, and what he first asked Life in the `withinMs` after it (his files' names when he sent them alone). */
export const firstMessagesSince = (
  db: Database,
  sinceIso: string,
  withinMs: number
) =>
  db
    .query<
      {
        at: string;
        id: number;
        next: string | null;
        reactions: string;
        refs: string;
        said: string;
      },
      [string, number]
    >(
      `select e.id, e.asked_at as at, e.answer as said, e.refs, e.reactions,
        (select coalesce(nullif(n.words, ''), ${askFileNamesSqlOf("n")}) from thread_entry n where n.id > e.id and ${isAskSqlOf("n")} and n.deleted_at is null
          and unixepoch(n.asked_at) - unixepoch(e.asked_at) <= ?2 / 1000 order by n.id limit 1) as next
       from thread_entry e where e.kind = 'first_message' and e.asked_at >= ?1 and e.deleted_at is null order by e.id`
    )
    .all(sinceIso, withinMs);

/** Whether any entry was asked before `at`. */
export const hasThreadEntryBefore = (db: Database, at: string) =>
  Boolean(
    db.query("select 1 from thread_entry where asked_at < ? limit 1").get(at)
  );

/** Whether unanswered entry `entry` is still worked on: its turn runs, or it waits for the one running since before it. */
export const isEntryUnderWay = (db: Database, entry: number): boolean =>
  db
    .query(
      `select 1 from thread_entry e join turn t on t.cause = '${MAIN_ASK}' and t.ended_at is null
        where e.id = ? and (e.turn_id = t.id or (e.turn_id is null and julianday(e.asked_at) >= julianday(t.started_at)))`
    )
    .get(entry) !== null;

/** Entry `entry` unless deleted: its words, when, what it cited and its kind. */
export const threadEntryOf = (db: Database, entry: number) =>
  db
    .query<
      Pick<
        ThreadEntryRow,
        "asked_at" | "heardByVoice" | "id" | "refs" | "words"
      > & {
        kind: string | null;
      },
      [number]
    >(
      `select id, asked_at, words, refs, kind, voice_exchange.value as heardByVoice from thread_entry ${joinVoiceExchangeSqlOf("thread_entry.id")} where id = ? and deleted_at is null`
    )
    .get(entry);

/** Whether a thread entry is hidden: a deletion (`gone`, its refs) names it, or its answer cites what one removed. */
export const isGoneOf = (
  gone: ReadonlySet<string>,
  e: Pick<ThreadEntryRow, "id" | "refs">
) =>
  gone.has(threadEntryRefOf(e.id)) ||
  parseJsonWith(e.refs, z.array(z.string()), "thread entry refs").some((r) =>
    gone.has(r)
  );

/** His thread entry `entry` as he still sees it (its words and when), none when it was deleted (`isGoneOf`): what may leave the thread for an agent or his directory. */
export function shownEntryOf(db: Database, entry: number) {
  const e = threadEntryOf(db, entry);
  return e && !isGoneOf(deletionsNow().refs, e) ? e : undefined;
}

/** Grounded live step recorded for an in-flight thread entry, or null when settled or none. */
export function threadEntryProgressOf(
  db: Database,
  entry: number
): { at: string; verb: string; what: string } | null {
  const raw = db
    .query<{ value: string }, [string]>(
      "select value from cursor where name = ?"
    )
    .get(`thread_progress:${entry}`)?.value;
  if (raw === undefined || raw === "") {
    return null;
  }
  try {
    const parsed = z
      .object({ at: z.string(), verb: z.string(), what: z.string() })
      .safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Recent undeleted entry ids (newest first) for matching an opaque thread notification pushId: a late reply (`follows`) has its own push. */
export const recentThreadEntryIds = (db: Database, limit = 1000) =>
  db
    .query<{ id: number }, [number]>(
      "select id from thread_entry where deleted_at is null order by id desc limit ?"
    )
    .all(limit)
    .map((r) => r.id);

/** One full undeleted thread entry and any late replies following it, oldest first. */
export const threadEntryWithRepliesOf = (db: Database, entryId: number) =>
  db
    .query<ThreadEntryRow, [number, number]>(
      threadPageSql("(id = ? or follows = ?)")
    )
    .all(entryId, entryId);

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
      Pick<
        ThreadEntryRow,
        "answer" | "asked_at" | "heardByVoice" | "id" | "refs" | "words"
      >,
      [string, string, number, number]
    >(
      `select id, asked_at, words, answer, refs, voice_exchange.value as heardByVoice from thread_entry ${joinVoiceExchangeSqlOf("thread_entry.id")} where deleted_at is null and asked_at >= ? and (asked_at < ? or id = ?) order by asked_at desc limit ?`
    )
    .all(from, at, entry, before + 1);

/** The newest entries' ids, ask keys and instants, by primary key: whether his thread changed, read every few seconds during a live voice conversation. */
export const newestEntryStampsOf = (db: Database) =>
  db
    .query<
      {
        answered_at: string | null;
        ask_key: string | null;
        deleted_at: string | null;
        id: number;
      },
      []
    >(
      "select id, ask_key, answered_at, deleted_at from thread_entry order by id desc limit 20"
    )
    .all();

/** Every entry not yet blanked: its words, answer, refs and acts, and how it was asked. */
export const undeletedThreadEntriesOf = (db: Database) =>
  db
    .query<
      Pick<
        ThreadEntryRow,
        | "acts"
        | "answer"
        | "asked_at"
        | "askKey"
        | "heardByVoice"
        | "id"
        | "refs"
        | "screen"
        | "wakeStart"
        | "words"
      >,
      []
    >(
      `select id, asked_at, ask_key as askKey, wake_start as wakeStart, words, screen, answer, refs, acts, voice_exchange.value as heardByVoice from thread_entry ${joinVoiceExchangeSqlOf("thread_entry.id")} where deleted_at is null order by id`
    )
    .all();

/** His time of asking Life last (the newest thread entry), none before his first. */
export const latestAskedAtOf = (db: Database) =>
  db
    .query<{ at: string | null }, []>(
      "select max(asked_at) as at from thread_entry where kind is null"
    )
    .get()?.at ?? null;
