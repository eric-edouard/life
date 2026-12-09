import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openReadOnly, openWritable } from "../../core/sqlite";

// Life's local store of the voice server's feed (derived/watch/voice.sqlite, `voice-server-feed.ts` folds pages into it):
// the conversations, who spoke each turn and when, and the hearing's marks, never the words.

export const WATCH = join(LIFE_STATE_DIR, "watch");

/** The store's file in `dir` and its cursor's. */
export const storeFiles = (dir = WATCH) => ({
  cursor: join(dir, "cursor.json"),
  file: join(dir, "voice.sqlite"),
});

/** The columns added since the first stores: `openStore` adds the ones an older store lacks (`create table if not exists` adds none), and rows fill them as they come again. `closed`, and what `voice-server-speech.ts` reads of a recording. */
const ADDED_COLUMNS = [
  ["conversations", "closed", "integer"],
  ["transcription_jobs", "state", "text"],
  ["transcription_jobs", "source_id", "text"],
  ["transcription_jobs", "first_page", "integer"],
  ["transcription_jobs", "last_page", "integer"],
  ["transcription_jobs", "capture_start", "text"],
  ["transcription_jobs", "capture_end", "text"],
] as const;

/** The store and the cursor beside it. The cursor belongs to its store: a new store starts from the beginning. */
export function openStore(dir = WATCH) {
  mkdirSync(dir, { recursive: true });
  const { cursor, file } = storeFiles(dir);
  if (!existsSync(file)) {
    rmSync(cursor, { force: true });
  }
  // The watcher writes while the memory steps read.
  const db = openWritable(file);
  db.run(`create table if not exists conversations (
    id text primary key, start_at text not null, end_at text not null, kind text not null, state text not null,
    successor text);
  create table if not exists turns (
    job_id text not null, turn_index integer not null, conversation_id text not null, start_at text not null,
    person_id text, person_name text, is_owner integer not null default 0, end_at text, seen_at text,
    primary key (job_id, turn_index));
  create table if not exists transcription_jobs (id text primary key, ended_on_silence integer);
  create table if not exists marks (
    job_id text not null, turn_index integer not null, refs text not null, primary key (job_id, turn_index));
  create index if not exists turns_conversation on turns (conversation_id, start_at);
  create index if not exists turns_start on turns (start_at);
  create index if not exists turns_person on turns (person_id, start_at);
  create index if not exists turns_person_name on turns (person_name collate nocase);
  drop table if exists jobs;`);
  // A store made before the label still has its `title text not null`; two processes may open it at once.
  try {
    db.run("alter table conversations drop column title");
  } catch (e) {
    if (!String(e).includes("no such column")) {
      throw e;
    }
  }
  // ponytail: an older store's `chapters` table is kept unwritten, so a rolled-back Life.app still finds its chapters (else
  // its sync would remove every chapter unit, all seen unsummarized); drop it once no rollback past this is possible.
  // ponytail: a one-time upgrade of older stores; delete it, and the drop above, once every install has run it.
  for (const [table, column, type] of ADDED_COLUMNS) {
    try {
      db.run(`alter table ${table} add column ${column} ${type}`);
    } catch (e) {
      if (!String(e).includes("duplicate column")) {
        throw e;
      }
    }
  }
  return { cursor, db };
}
export type Store = ReturnType<typeof openStore>;

/** `read` on the store, closed after. */
export async function withStore<T>(
  read: (store: Store) => T | Promise<T>,
  open = openStore
) {
  const store = open();
  try {
    return await read(store);
  } finally {
    store.db.close();
  }
}

/** The store opened read-only, for a reader that must not create or change it (the status snapshot). */
export const readStore = (dir = WATCH): Store => ({
  cursor: storeFiles(dir).cursor,
  db: openReadOnly(storeFiles(dir).file),
});

/** The newest speech turn the watcher folded in (null with no store yet): the voice server sends turns once transcribed, minutes after they were spoken. */
export const newestTurn = (dir = WATCH) =>
  existsSync(storeFiles(dir).file)
    ? withStore(
        (s) =>
          s.db
            .query<{ at: string | null }, []>(
              "select max(start_at) as at from turns"
            )
            .get()?.at ?? null,
        () => readStore(dir)
      )
    : null;
