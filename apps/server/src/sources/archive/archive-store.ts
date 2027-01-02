import { existsSync } from "node:fs";

import { backUpDb } from "../../core/sqlite";
import {
  ARCHIVE_INDEXES,
  boundOf,
  insertRecords,
  openArchive,
} from "./archive-store-schema";
import { archiveDb } from "./archived";

// Single persistence facade for every archive SQLite store (`archive/<source>.sqlite`): schemas, openers, and
// version-deduped append operations. Copiers own external-store parsing and sync policy; the archive-store modules own
// all archive DDL and writes.

export type {
  BridgedArchive,
  BridgedChatRows,
  BridgedFiles,
  BridgedVersion,
} from "./archive-store-bridged";
export { openBridged, withBridgedArchive } from "./archive-store-bridged";
export type {
  GmailArchive,
  GmailFilesRecord,
  GmailMessageRecord,
} from "./archive-store-gmail";
export { openGmail, withGmailArchive } from "./archive-store-gmail";
export type { MessageDetail } from "./archive-store-schema";
export {
  ARCHIVE_INDEXES,
  BRIDGED_CHAT_TABLES,
  matrixArchive,
  messageDetailsOf,
  openArchive,
} from "./archive-store-schema";
export type {
  WhatsappArchive,
  WhatsappExportMessage,
} from "./archive-store-whatsapp";
export { openWhatsapp, withWhatsappArchive } from "./archive-store-whatsapp";

// --- Notes archive -------------------------------------------------------------------------------

// One row per version of a note Life saw: its text (checklist lines marked `[ ]`/`[x]`) and attachments' JSON, or its
// deletion (text and files empty). `at` is the note's edit time, or when Life saw it gone from the store. `deleted`
// is each deleted note's last version, named like a chat's (`chatName` its title).
export const openNotes = (dir: string) =>
  openArchive(
    dir,
    "notes",
    `create table if not exists versions (
    note text not null, title text, folder text, shared integer not null, at text not null,
    text text not null, files text not null, deleted integer not null, seenAt text not null);
  create index if not exists versionsByNote on versions (note);
  ${ARCHIVE_INDEXES.notes};
  drop view if exists deleted;
  create view deleted as
    select v.*, v.title as chatName, null as senderName, d.seenAt as deletedSeenAt
      from versions v join versions d on d.note = v.note and d.deleted = 1
     where v.rowid = (select max(rowid) from versions x where x.note = v.note and x.rowid < d.rowid) and v.deleted = 0`
  );

/** One version of a note as the Notes archive keeps it (`files` its attachments' JSON). */
export interface NoteVersion {
  at: string;
  deleted: number;
  files: string;
  folder: string | null;
  note: string;
  seenAt: string;
  shared: number;
  text: string;
  title: string | null;
}

/** A note's latest archived version, without its body. */
export type LatestNoteVersion = Omit<
  NoteVersion,
  "files" | "seenAt" | "text"
> & {
  rowid: number;
};

/** The Notes archive's reads a copy compares with, and its one write. */
export interface NotesArchive {
  appendVersions: (versions: readonly NoteVersion[]) => number;
  latestVersions: () => LatestNoteVersion[];
  versionBody: (
    rowid: number
  ) => Pick<NoteVersion, "deleted" | "files" | "text"> | null;
}

/** Runs `work` on the Notes archive in `dir`, closed after. */
export function withNotesArchive<T>(dir: string, work: (a: NotesArchive) => T) {
  const db = openNotes(dir);
  try {
    const body = db.query<
      Pick<NoteVersion, "deleted" | "files" | "text">,
      [number]
    >("select text, files, deleted from versions where rowid = ?");
    return work({
      appendVersions: (versions) =>
        insertRecords(
          db,
          `insert into versions (note, title, folder, shared, at, text, files, deleted, seenAt)
           values ($note, $title, $folder, $shared, $at, $text, $files, $deleted, $seenAt)`,
          versions
        ),
      latestVersions: () =>
        db
          .query<LatestNoteVersion, []>(
            `select rowid, note, title, folder, shared, at, deleted from versions
              where rowid in (select max(rowid) from versions group by note)`
          )
          .all(),
      versionBody: (rowid) => body.get(rowid),
    });
  } finally {
    db.close();
  }
}

// --- Phone archive -------------------------------------------------------------------------------

/** The existing phone-call archive, initialized with its one schema. */
export const openPhone = (dir: string) =>
  openArchive(
    dir,
    "phone",
    `create table if not exists calls (
      id text not null, at text not null, payload text not null, seenAt text not null);
      create index if not exists calls_id on calls (id);
      ${ARCHIVE_INDEXES.phone}`
  );

/** One version of a call as the phone archive keeps it: its payload is the call as read, JSON. */
export interface PhoneCallVersion {
  at: string;
  id: string;
  payload: string;
  seenAt: string;
}

/** The phone archive's writes: a call's version is appended when its latest stored payload differs. */
export interface PhoneArchive {
  appendCalls: (calls: readonly PhoneCallVersion[]) => number;
}

/** Runs `work` on the phone archive in `dir`, closed after. */
export function withPhoneArchive<T>(dir: string, work: (a: PhoneArchive) => T) {
  const db = openPhone(dir);
  try {
    return work({
      appendCalls: (calls) =>
        insertRecords(
          db,
          `insert into calls (id, at, payload, seenAt) select $id, $at, $payload, $seenAt
           where $payload is not (select payload from calls where id = $id order by rowid desc limit 1)`,
          calls
        ),
    });
  } finally {
    db.close();
  }
}

// --- Screen Time archive -------------------------------------------------------------------------

export const openScreen = (dir: string) =>
  openArchive(
    dir,
    "screen",
    `create table if not exists events (device text not null, stream text not null, at text not null,
      starting integer not null, bundle text not null, domain text not null, visit text not null, seenAt text not null,
      unique (device, stream, at, bundle, domain, starting));
    ${ARCHIVE_INDEXES.screen}`
  );

/** One Screen Time record as the archive keeps it. */
export interface ScreenEvent {
  at: string;
  bundle: string;
  device: string;
  domain: string;
  seenAt: string;
  starting: number;
  stream: string;
  visit: string;
}

/** The Screen Time archive's one write: events, a record already kept skipped by the table's unique key. */
export interface ScreenArchive {
  appendEvents: (events: readonly ScreenEvent[]) => number;
}

/** Runs `work` on the Screen Time archive in `dir`, closed after. */
export function withScreenArchive<T>(
  dir: string,
  work: (a: ScreenArchive) => T
) {
  const db = openScreen(dir);
  try {
    return work({
      appendEvents: (events) =>
        insertRecords(
          db,
          `insert or ignore into events (device, stream, at, starting, bundle, domain, visit, seenAt)
           values ($device, $stream, $at, $starting, $bundle, $domain, $visit, $seenAt)`,
          events
        ),
    });
  } finally {
    db.close();
  }
}

// --- Screen words --------------------------------------------------------------------------------

/** The words of the owner's screen, beside Screen Time's records (the owner's yes of 23 Dec 2026). Never an `ARCHIVED` store's own `copies`: no unit is made of them. */
export const SCREEN_WORDS_SCHEMA = `create table if not exists screen_words (id integer primary key, at text not null,
    app text not null, appName text not null, title text not null, words text not null);
  create index if not exists screen_words_by_at on screen_words (at);
  create index if not exists screen_words_by_app_at on screen_words (app, at)`;

/** What one look at a window added: its app (bundle id and name), its title and the lines not kept before. */
export interface ScreenWords {
  app: string;
  appName: string;
  at: string;
  title: string;
  words: string;
}

/** The screen words' two operations: one app's rows since an instant, and a row added (returning its row id). */
export interface ScreenWordsArchive {
  append: (words: ScreenWords) => number;
  wordsSince: (
    app: string,
    since: string
  ) => Pick<ScreenWords, "title" | "words">[];
}

/**
 * Runs `work` on the screen words in `dir`, closed after. Its first use adds the table: a store that has none yet is
 * copied beside itself first (`screen-before-words-<when>.sqlite`), and its Screen Time rows are never touched.
 */
export function withScreenWordsArchive<T>(
  dir: string,
  work: (a: ScreenWordsArchive) => T
) {
  const path = archiveDb("screen", dir);
  const isThere = existsSync(path);
  const db = openScreen(dir);
  try {
    const hasTable = db
      .query("select 1 from sqlite_master where name = 'screen_words'")
      .get();
    if (hasTable === null) {
      if (isThere) {
        backUpDb(path, "screen-before-words-");
      }
      db.transaction(() => db.run(SCREEN_WORDS_SCHEMA)).immediate();
    } else if (
      db
        .query(
          "select 1 from sqlite_master where type = 'index' and name = 'screen_words_by_app_at'"
        )
        .get() === null
    ) {
      db.run(
        "create index if not exists screen_words_by_app_at on screen_words (app, at)"
      );
    }
    return work({
      append: (words) =>
        db.transaction(() =>
          Number(
            db
              .query(
                "insert into screen_words (at, app, appName, title, words) values ($at, $app, $appName, $title, $words)"
              )
              .run(boundOf(words)).lastInsertRowid
          )
        )(),
      wordsSince: (app, since) =>
        db
          .query<Pick<ScreenWords, "title" | "words">, [string, string]>(
            "select title, words from screen_words where at >= ? and app = ?"
          )
          .all(since, app),
    });
  } finally {
    db.close();
  }
}
