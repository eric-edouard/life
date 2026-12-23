import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { LIFE_STATE_DIR } from "../core/paths";
import { openReadOnly, openWritable } from "../core/sqlite";
import { dbOf, storeOver } from "./voice-store-db";

// Life's local store of the voice server's feed (derived/watch/voice.sqlite, `voice-server-feed.ts` folds pages into it):
// the conversations, who spoke each turn and when, and the hearing's marks, never the words.

export const WATCH = join(LIFE_STATE_DIR, "watch");

/** The store's file in `dir` and its cursor's. */
export const storeFiles = (dir = WATCH) => ({
  cursor: join(dir, "cursor.json"),
  file: join(dir, "voice.sqlite"),
});

/** A computer's recordings (`computer:<id>`, the contract's `SourceId`); a range, so an index can answer it. */
export const IS_COMPUTER = (source: string) =>
  `${source} >= 'computer:' and ${source} < 'computer;'`;
const endOf = (turn: string) => `coalesce(${turn}.end_at, ${turn}.start_at)`;
const daysOf = (turn: string) =>
  `(julianday(${endOf(turn)}) - julianday(${turn}.start_at))`;
/** How long turns `a` and `b` share, in days; negative when apart. */
export const SHARED_DAYS = (a: string, b: string) =>
  `(min(julianday(${endOf(a)}), julianday(${endOf(b)})) - max(julianday(${a}.start_at), julianday(${b}.start_at)))`;
/** Whether turns `a` and `b` share at least half of `a`, or of the shorter one: a split-second touch is two people taking turns. */
export const SHARES_HALF = (a: string, b: string, of: "a" | "shorter") =>
  `2 * ${SHARED_DAYS(a, b)}
    >= ${of === "a" ? daysOf(a) : `min(${daysOf(a)}, ${daysOf(b)})`}`;
/** How near a computer's turn must be for a named person's to be the same speech: their clocks and cuts differ by seconds. */
const SAME_SPEECH_S = 5;

/**
 * The one read door for what was said, `heard_turns`: the turns, without a Pendant's that a computer recorded too. A
 * call on the computer is read from the computer, which has both sides; what the Pendant heard of it stays stored,
 * hidden here only. A turn is hidden when a computer's recording covers at least half of it and someone spoke in that
 * recording within `SAME_SPEECH_S` of it, whichever came first. The computer may have heard the other person alone (a
 * microphone that failed), so the owner's own turn is hidden only by one the computer has as the owner's, and a turn
 * whose voice is unknown, maybe his, only by one that covers half of it: showing words twice beats losing them. Hearing a press or a marked wake reads `turns`, the
 * Pendant's own (`scripts/gates/heard-turns.test.ts` lists who may).
 * A view of the connection, never of the file: a read-only reader has it too, and nothing stored changes.
 */
const openHeardTurns = (db: Database) =>
  db.run(`create temp view heard_turns as select t.* from main.turns t where not exists (
    select 1 from main.transcription_jobs p join main.transcription_jobs c
      on ${IS_COMPUTER("c.source_id")} and c.capture_start <= coalesce(t.end_at, t.start_at)
        and c.capture_start >= strftime('%Y-%m-%dT%H:%M:%fZ', t.start_at, '-1 hour') and c.capture_end >= t.start_at
      where p.id = t.job_id and p.source_id not like 'import:%' and not (${IS_COMPUTER("p.source_id")})
        and 2 * (min(julianday(c.capture_end), julianday(coalesce(t.end_at, t.start_at)))
            - max(julianday(c.capture_start), julianday(t.start_at)))
          >= julianday(coalesce(t.end_at, t.start_at)) - julianday(t.start_at)
        and exists (select 1 from main.turns s where s.job_id = c.id
          and (coalesce(t.is_owner, 0) = 0 or s.is_owner = 1)
          and case when t.is_owner = 1 or t.person_id is not null or t.person_name is not null
            then julianday(s.start_at) <= julianday(coalesce(t.end_at, t.start_at)) + ${SAME_SPEECH_S} / 86400.0
              and julianday(coalesce(s.end_at, s.start_at)) >= julianday(t.start_at) - ${SAME_SPEECH_S} / 86400.0
            else ${SHARES_HALF("t", "s", "a")} end))`);

// Increment when the projection changes: replay the feed instead of keeping incomplete old rows.
const STORE_VERSION = 3;

/** The store and the cursor beside it. The cursor belongs to its store: a new store starts from the beginning. */
export function openStore(dir = WATCH) {
  mkdirSync(dir, { recursive: true });
  const { cursor, file } = storeFiles(dir);
  if (!existsSync(file)) {
    rmSync(cursor, { force: true });
  }
  // The watcher writes while the memory steps read.
  const db = openWritable(file);
  db.transaction(() => {
    const version = db
      .query<{ user_version: number }, []>("pragma user_version")
      .get()?.user_version;
    if (version === STORE_VERSION) {
      db.run(`create table if not exists button_presses (
        id text primary key, source_id text not null, pressed_at text not null, ready_at text, handled_at text)`);
      const jobCols = new Set(
        db
          .query<{ name: string }, []>("pragma table_info(transcription_jobs)")
          .all()
          .map((c) => c.name)
      );
      if (!jobCols.has("wake_start_at")) {
        db.run("alter table transcription_jobs add column wake_start_at text");
      }
      if (!jobCols.has("wake_end_at")) {
        db.run("alter table transcription_jobs add column wake_end_at text");
      }
      if (!jobCols.has("wake_speech_end_at")) {
        db.run(
          "alter table transcription_jobs add column wake_speech_end_at text"
        );
      }
      if (!jobCols.has("wake_closed")) {
        db.run("alter table transcription_jobs add column wake_closed integer");
      }
      const turnCols = new Set(
        db
          .query<{ name: string }, []>("pragma table_info(turns)")
          .all()
          .map((c) => c.name)
      );
      if (!turnCols.has("speaker_basis")) {
        db.run("alter table turns add column speaker_basis text");
      }
      return;
    }
    // seen_at belongs to Life, not the feed; retain it until the replay finishes, including across restarts.
    db.run(`create table if not exists refold_turn_seen (
      job_id text not null, turn_index integer not null, seen_at text not null, primary key (job_id, turn_index))`);
    if (
      db
        .query<{ name: string }, []>("pragma table_info(turns)")
        .all()
        .some((c) => c.name === "seen_at")
    ) {
      db.run(
        "insert or ignore into refold_turn_seen select job_id, turn_index, seen_at from turns where seen_at is not null"
      );
    }
    // Reset the cursor before committing the empty projection: a crash can replay, never skip rows.
    rmSync(cursor, { force: true });
    // The feed owns conversations, turns and transcription_jobs; the hearing owns marks and must keep them.
    db.run(`drop table if exists conversations;
      drop table if exists turns;
      drop table if exists transcription_jobs;
      drop table if exists chapters;
      drop table if exists jobs;
      create table conversations (
        id text primary key, start_at text not null, end_at text not null, kind text not null, state text not null,
        successor text, closed integer not null default 0);
      create table turns (
        job_id text not null, turn_index integer not null, conversation_id text not null, start_at text not null,
        person_id text, person_name text, is_owner integer not null default 0, end_at text, seen_at text,
        speaker_basis text,
        primary key (job_id, turn_index));
      create table transcription_jobs (id text primary key, ended_on_silence integer,
        state text, source_id text, first_page integer, last_page integer, capture_start text, capture_end text,
        wake_start_at text, wake_end_at text, wake_speech_end_at text, wake_closed integer);
      create table if not exists marks (
        job_id text not null, turn_index integer not null, refs text not null, primary key (job_id, turn_index));
      create table if not exists button_presses (
        id text primary key, source_id text not null, pressed_at text not null, ready_at text, handled_at text);
      create index turns_conversation on turns (conversation_id, start_at);
      create index turns_start on turns (start_at);
      create index turns_person on turns (person_id, start_at);
      create index turns_person_name on turns (person_name collate nocase);
      create table if not exists feed_state (id integer primary key check (id = 1), refolding integer not null);
      insert or replace into feed_state values (1, 1);
      pragma user_version = ${STORE_VERSION};`);
  }).immediate();
  // A computer's recordings by time, for `heard_turns`: an index alone, so the version stays.
  db.run(`create index if not exists computer_jobs on transcription_jobs (capture_start)
    where ${IS_COMPUTER("source_id")}`);
  openHeardTurns(db);
  return storeOver(cursor, db);
}
export type Store = ReturnType<typeof openStore>;

export const isCaughtUp = (store: Store) =>
  dbOf(store)
    .query("select 1 from feed_state where id = 1 and refolding <> 0")
    .get() === null;

/** Memory reads must fail until the watcher has rebuilt the whole feed projection. */
export function requireCaughtUp(store: Store) {
  if (!isCaughtUp(store)) {
    throw new Error(
      "Life is rebuilding its recordings. Try again in a few minutes."
    );
  }
}

/** `read` on the store, closed after. */
export async function withStore<T>(
  read: (store: Store) => T | Promise<T>,
  open = openStore
) {
  const store = open();
  try {
    return await read(store);
  } finally {
    store.close();
  }
}

/** A synchronous read of a caught-up voice projection, with readiness and rows in one snapshot, closing the handle. */
export function readCaughtUpStore<T>(
  read: (store: Store) => T,
  open = readStore
): T {
  const store = open();
  try {
    return store.transaction(() => {
      requireCaughtUp(store);
      return read(store);
    });
  } finally {
    store.close();
  }
}

/** A synchronous read of a caught-up voice projection, with readiness and rows in one snapshot. */
export const withCaughtUpStore = <T>(
  read: (store: Store) => T,
  open = readStore
) =>
  withStore(
    (store) =>
      store.transaction(() => {
        requireCaughtUp(store);
        return read(store);
      }),
    open
  );

/** The store opened read-only, for a reader that must not create or change it (the status snapshot). */
export const readStore = (dir = WATCH): Store => {
  const { cursor, file } = storeFiles(dir);
  const db = openReadOnly(file);
  openHeardTurns(db);
  return storeOver(cursor, db);
};

/** The newest speech turn the watcher folded in (null with no store yet): the voice server sends turns once transcribed, minutes after they were spoken. */
export const newestTurn = (dir = WATCH) =>
  existsSync(storeFiles(dir).file)
    ? withStore(
        (s) =>
          dbOf(s)
            .query<{ at: string | null }, []>(
              "select max(start_at) as at from turns"
            )
            .get()?.at ?? null,
        () => readStore(dir)
      )
    : null;
