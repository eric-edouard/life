import type { Database } from "bun:sqlite";

import { z } from "zod";

import { DAY, SECOND } from "../core/clock";
import { parseJsonWith } from "../core/json";
import { pushIdOf } from "../core/push-id";
import { deletionsNow } from "../memory/corrections/corrections";
import { threadEntryRefOf } from "../memory/refs/refs";
import type { VisualBody } from "../wire/answer-blocks";
import { blockSplitter, parseBlock, visualOf } from "../wire/answer-blocks";
import { isProviderFailure } from "../wire/main-session-wire";
import {
  AGENT_SERVICE_RUN,
  MAIN_ASK,
  readAgentServiceStore,
} from "./agent-service-read";
import { hasTable } from "./agent-service-shape";
import type { HandedKind } from "./agent-service-turn-reads";
import { HANDED_END, HANDED_END_JOINS } from "./agent-service-turn-reads";
import { askFileNamesSqlOf, isAskSqlOf } from "./ask-files";

// The agent service store's reads behind his thread: his thread entries and their handed work, his words told on a matter and
// the agents' quiet lines. Raw rows only; the thread's shaping, its joins with memory and its wakes stay with their
// callers (`host/life-thread/life-thread.ts`).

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

interface OwnerAskRow {
  askKey: string | null;
  id: number;
  screen: string | null;
  words: string;
}

/** Join for what he said to a voice that answered without asking Life (`insertVoiceExchangeEntry`), of the entry `id` names. */
const joinVoiceExchangeSqlOf = (id: string) =>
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

/** The cards an entry's acts name. */
const CardActs = z.array(z.object({ requestForOwner: z.string().optional() }));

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

/** Extracts valid, closed `life:visual` blocks in zero-based order from a completed answer text. */
export function extractThreadVisuals(answer: string): VisualBody[] {
  const visuals: VisualBody[] = [];
  const splitter = blockSplitter({
    block: (f, isOpen) => {
      if (isOpen || f.kind !== "visual") {
        return;
      }
      const parsed = parseBlock(f);
      if ("error" in parsed) {
        return;
      }
      const visual = visualOf(parsed);
      if (visual) {
        visuals.push(visual);
      }
    },
    words: () => undefined,
  });
  splitter.push(answer);
  splitter.end();
  return visuals;
}

/** Looks up the zero-based `index`-th closed `life:visual` block from an undeleted, completed thread entry. */
export function readThreadVisual(
  db: Database,
  entryId: number,
  index = 0,
  gone: ReadonlySet<string> = deletionsNow().refs
): VisualBody | undefined {
  if (
    !Number.isInteger(entryId) ||
    entryId < 1 ||
    !Number.isInteger(index) ||
    index < 0
  ) {
    return undefined;
  }
  if (!hasTable(db, "thread_entry")) {
    return undefined;
  }
  if (gone.has(`thread:${entryId}`)) {
    return undefined;
  }
  const row = db
    .query<{ answer: string | null; refs: string | null }, [number]>(
      "select answer, refs from thread_entry where id = ? and deleted_at is null and answered_at is not null"
    )
    .get(entryId);
  if (row === null || row.answer === null || row.answer === "") {
    return undefined;
  }
  if (row.refs !== null && row.refs !== "") {
    try {
      const cited = JSON.parse(row.refs) as unknown;
      if (
        Array.isArray(cited) &&
        cited.some((r) => typeof r === "string" && gone.has(r))
      ) {
        return undefined;
      }
    } catch {
      return undefined;
    }
  }
  return extractThreadVisuals(row.answer)[index];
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

/** An ask and how it ended, when it ended without an answer. */
export interface EndedAsk {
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

/**
 * Entry `entry`'s handed work, oldest first, one row per assignment: its oldest ask still owed a result (the
 * one its running turn began on), else its newest. Each with its kind, since when, its matter, and whether it runs.
 */
export const handedWorkOfEntry = (db: Database, entry: number) => {
  const rows = db
    .query<
      {
        ask: string;
        assignment_id: string;
        handed_at: string;
        kind: HandedKind;
        matter: string | null;
        owed: number;
        running: number;
      },
      [number]
    >(
      `select c.value is not null and json_extract(c.value, '$.deliveredAt') is null as owed, h.ask, h.kind, h.handed_at, h.assignment_id, s.matter_id as matter, ${HANDED_END} is null as running from handed_work h ${HANDED_END_JOINS}
        left join cursor c on c.name = 'work:' || h.entry_id || ':' || h.ask
        where h.entry_id = ? group by h.ask order by h.handed_at, h.rowid`
    )
    .all(entry);
  const shown = new Map<string, (typeof rows)[number]>();
  for (const h of rows) {
    if (shown.get(h.assignment_id)?.owed !== 1) {
      shown.set(h.assignment_id, h);
    }
  }
  return [...shown.values()].sort((a, b) =>
    a.handed_at.localeCompare(b.handed_at)
  );
};

/** Whether an agent works now on something entry `entry` handed over: its assignment is open and has an open turn, or it was handed over after `since` and no turn on it ended yet. Queued or waiting work doesn't count. */
export const isHandedWorkRunning = (
  db: Database,
  entry: number,
  since: string
) =>
  db
    .query(
      `select 1 from handed_work h ${HANDED_END_JOINS} where h.entry_id = ?1 and s.closed_at is null
        group by h.ask
        having (h.handed_at >= ?2 and ${HANDED_END} is null)
          or exists (select 1 from turn o where o.assignment_id = h.assignment_id and o.ended_at is null and o.${AGENT_SERVICE_RUN})`
    )
    .get(entry, since) !== null;

/** The phone needs a begun turn, not the estimate window used for handed work. A delivered update remains visible after later turns. */
export function handedActivityOf(
  db: Database,
  entry: number,
  h: { ask: string; assignment_id: string; handed_at: string }
) {
  return (
    db
      .query<
        {
          activity:
            | "stopped"
            | "reported"
            | "running"
            | "failed"
            | "unknown"
            | "assigned";
        },
        [string, number, string, string]
      >(
        `select case
      when json_extract(c.value, '$.stoppedAt') is not null then 'stopped'
      when json_extract(c.value, '$.result.isFailure') = 1 then 'failed'
      when json_extract(c.value, '$.deliveredAt') is not null then 'reported'
      when t.outcome in ('failed','cut') then 'failed'
      when s.closed_at is not null then 'unknown'
      when t.begun_at is not null and t.ended_at is null then 'running'
      else 'assigned' end as activity
    from assignment s
    left join cursor c on c.name = 'work:' || ?2 || ':' || ?4
    left join turn t on t.id = (select id from turn where assignment_id = ?1 and started_at >= ?3 and ${AGENT_SERVICE_RUN} order by id desc limit 1)
    where s.id = ?1`
      )
      .get(h.assignment_id, entry, h.handed_at, h.ask)?.activity ?? "unknown"
  );
}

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

/** Every record state Life has told him now, as the entries' `ask_key` keep them. */
export const toldNowKeys = (db: Database) =>
  new Set(
    db
      .query<{ key: string }, []>(
        "select ask_key as key from thread_entry where kind = 'told_now' and ask_key like 'told:%'"
      )
      .all()
      .flatMap((r) => r.key.slice("told:".length).split("+"))
  );

/** What Life told him now since `since`, oldest first (`kind` `told_now`; excludes any legacy `peer_*` rows). */
export const toldNowSince = (db: Database, since: string) =>
  db
    .query<{ at: string; id: number; refs: string; said: string }, [string]>(
      "select id, asked_at as at, answer as said, refs from thread_entry where kind = 'told_now' and (ask_key is null or ask_key not like 'peer_%') and deleted_at is null and asked_at >= ? order by asked_at, id"
    )
    .all(since);

/** Worker late-reply / recurring updates (`insertLateReplyEntry` with an active worker turn) since `since`, oldest first. */
export const workerUpdatesSince = (db: Database, since: string) =>
  db
    .query<{ at: string; id: number; refs: string; said: string }, [string]>(
      "select id, asked_at as at, answer as said, refs from thread_entry where follows is not null and turn_id is not null and answer is not null and deleted_at is null and asked_at >= ? order by asked_at, id"
    )
    .all(since);

/** What entry `entry` says and since when, unless deleted. */
export const saidOnEntry = (db: Database, entry: number) =>
  db
    .query<{ at: string; said: string }, [number]>(
      "select asked_at as at, answer as said from thread_entry where id = ? and deleted_at is null and answer is not null"
    )
    .get(entry);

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
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as {
      at?: unknown;
      verb?: unknown;
      what?: unknown;
    };
    return typeof parsed.verb === "string" &&
      typeof parsed.what === "string" &&
      typeof parsed.at === "string"
      ? { at: parsed.at, verb: parsed.verb, what: parsed.what }
      : null;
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

/** His words told to matter `id`'s workers, oldest first; a deleted thread entry's never. Its kind: `redraft` is a change he asked of a draft. */
export const toldOnMatterOf = (db: Database, id: string) =>
  db
    .query<{ at: string; kind: string; words: string }, [string]>(
      "select min(h.handed_at) as at, h.kind, e.words from handed_work h join assignment s on s.id = h.assignment_id join thread_entry e on e.id = h.entry_id where s.matter_id = ? and e.deleted_at is null and e.words is not null group by h.entry_id, h.kind order by min(h.handed_at), h.rowid"
    )
    .all(id);

/**
 * Every entry of the turns that made `cards` (asked from a day before `oldest`), oldest first, with the cards each made:
 * a card is kept on its turn's first entry, and what he added while the turn ran is on the entries after it. A deleted one
 * is there with its mark, so what rests on it can go too.
 */
export const entriesOfCards = (
  db: Database,
  cards: readonly string[],
  oldest?: string
) => {
  if (cards.length === 0 || oldest === undefined) {
    return [];
  }
  const from = new Date(Date.parse(oldest) - DAY).toISOString();
  const wanted = new Set(cards);
  const rows = db
    .query<
      Pick<ThreadEntryRow, "acts" | "asked_at" | "id" | "refs" | "words"> & {
        deleted_at: string | null;
        turn_id: number | null;
      },
      [string]
    >(
      "select id, asked_at, words, refs, turn_id, acts, deleted_at from thread_entry where asked_at >= ? order by id"
    )
    .all(from)
    .map(({ acts, ...e }) => {
      const fromActs = parseJsonWith(
        acts,
        CardActs,
        "thread entry acts"
      ).flatMap((a) =>
        a.requestForOwner !== undefined && wanted.has(a.requestForOwner)
          ? [a.requestForOwner]
          : []
      );
      // `blankThreadEntries` clears `acts` and keeps opaque card ids in `refs` so a deleted ask stays linked to its card.
      const fromDeletedRefs =
        e.deleted_at === null
          ? []
          : parseJsonWith(
              e.refs,
              z.array(z.string()),
              "thread entry refs"
            ).filter((r) => wanted.has(r));
      return {
        ...e,
        cards: [...new Set([...fromActs, ...fromDeletedRefs])],
      };
    });
  const byTurn = new Map<number, string[]>();
  for (const e of rows) {
    if (e.turn_id !== null && e.cards.length > 0) {
      byTurn.set(e.turn_id, [...(byTurn.get(e.turn_id) ?? []), ...e.cards]);
    }
  }
  return rows.flatMap((e) => {
    const made =
      e.turn_id === null ? e.cards : (byTurn.get(e.turn_id) ?? e.cards);
    return made.length > 0 ? [{ ...e, cards: made }] : [];
  });
};

/** His words handed to assignment `id`, oldest first, each entry once: what its work was asked for. */
export const handedWordsOfAssignment = (db: Database, id: string) =>
  db
    .query<Pick<ThreadEntryRow, "id" | "refs" | "words">, [string]>(
      "select e.id, e.refs, e.words from thread_entry e where e.id in (select entry_id from handed_work where assignment_id = ?) and e.deleted_at is null and e.words is not null order by e.id"
    )
    .all(id);

/** A quiet line's ref, as a deletion names it (`threadEntriesHolding`): its assignment and its revision, so a deletion hides that line only; the agent service deletes it on its tick. */
export const quietLineRefOf = (line: { assignment_id: string; rev: string }) =>
  `quiet:${line.assignment_id}@${line.rev}`;

/** Whether a deletion named this quiet line (hidden until the agent service deletes it). */
export const isQuietLineDeleted = (line: {
  assignment_id: string;
  rev: string;
}) => deletionsNow().refs.has(quietLineRefOf(line));

/** Assignment `id`'s quiet line (docs/glossary.md): what its agent last said it does now and when it expects the work done; none before it gave one, or once a deletion named it. */
export function quietLineOf(db: Database, id: string) {
  if (!hasTable(db, "quiet_line")) {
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

/**
 * The non-deleted thread entries reacted to since `since` (ms): their last reaction (the writer appends each new one last,
 * `react`) is at or after it, read by the whole second through `thread_entry_reacted_at`; a caller keeps its exact instant.
 */
export const reactedThreadEntriesSince = (
  db: Database,
  since: number
): { answer: string | null; id: number; reactions: string; refs: string }[] =>
  db
    .query<
      { answer: string | null; id: number; reactions: string; refs: string },
      [number]
    >(
      "select id, answer, reactions, refs from thread_entry where reactions != '[]' and deleted_at is null and unixepoch(json_extract(reactions, '$[#-1].at')) >= ?"
    )
    .all(Math.floor(since / SECOND));

/** Every quiet line's words, by assignment; none in a store the agent service has not opened since quiet lines came. */
export const quietLinesOf = (db: Database) =>
  hasTable(db, "quiet_line")
    ? db
        .query<{ assignment_id: string; doing: string; rev: string }, []>(
          "select assignment_id, doing, rev from quiet_line order by assignment_id"
        )
        .all()
    : [];

/** Delivery health needs only the entry id and timing, including whether he deleted it. */
export const askTimingOf = (db: Database, key: string) =>
  db
    .query<
      { id: number; answered: string | null; deleted: string | null },
      [string]
    >(
      "select id, answered_at as answered, deleted_at as deleted from thread_entry where ask_key = ?"
    )
    .get(key);

const newestInstantOf = (times: readonly string[]): string | null => {
  let best: { at: string; ms: number } | undefined;
  for (const at of times) {
    const ms = Date.parse(at);
    if (Number.isFinite(ms) && (best === undefined || ms > best.ms)) {
      best = { at, ms };
    }
  }
  return best?.at ?? null;
};

/**
 * Latest main-session provider answer and provider failure timestamps (from `thread_entry`, bounded scans).
 * Times only, never text; distinguishes real provider answers (`turn_id` set) and `PROVIDER_FAILURE` / `StoredFailure`
 * errors from voice refusals, Stop, or local stream/host interruptions.
 */
export const readProviderTurnTimes = (
  db: Database
): { lastAnswerAt: string | null; lastFailureAt: string | null } => {
  const answers = db
    .query<{ answered_at: string }, []>(
      "select answered_at from thread_entry where turn_id is not null and follows is null and answer is not null and error is null and answered_at is not null order by id desc limit 20"
    )
    .all();
  const failures = db
    .query<{ answered_at: string; error: string }, []>(
      "select answered_at, error from thread_entry where follows is null and error is not null and answered_at is not null order by id desc limit 200"
    )
    .all();
  return {
    lastAnswerAt: newestInstantOf(answers.map((r) => r.answered_at)),
    lastFailureAt: newestInstantOf(
      failures
        .filter((r) => isProviderFailure(r.error))
        .map((r) => r.answered_at)
    ),
  };
};
