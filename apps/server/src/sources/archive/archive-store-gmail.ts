import {
  boundOf,
  insertRecords,
  matrixArchive,
  openArchive,
} from "./archive-store-schema";
import { ARCHIVE } from "./archived";

const GMAIL_SCHEMA = `${matrixArchive("account text not null, bulk integer not null default 0, recipients text,")};
  create table if not exists cursors (account text primary key, page text, done integer not null);
  create index if not exists messages_event on messages (eventId);
  create index if not exists messages_at on messages (at);
  create index if not exists messages_id on messages (id)`;

/** The archive's Gmail store, its tables made. */
export const openGmail = (dir = ARCHIVE) =>
  openArchive(dir, "gmail", GMAIL_SCHEMA);

/** One Gmail message as the archive keeps it (`type` is always `text`, `deleted` 0). */
export interface GmailMessageRecord {
  account: string;
  at: string;
  bulk: number;
  chat: string;
  chatName: string;
  eventId: string;
  fromMe: number;
  id: string;
  recipients: string | null;
  seenAt: string;
  sender: string | null;
  senderName: string | null;
  text: string;
}

/** A message's attachments, JSON, beside its row. */
export interface GmailFilesRecord {
  chat: string;
  eventId: string;
  files: string;
}

/** The Gmail archive's reads a copy checks and its writes. */
export interface GmailArchive {
  /** Whether `account` holds the message `id`, live or as an export row. */
  has: (account: string, id: string) => boolean;
  /** Whether `account` finished a first pass before checkpoints existed: a cursor, or a non-export row. */
  hasCompletedPrior: (account: string) => boolean;
  /** Archived message ids (`gmail:<chat>/<id>`) stored for `account` matching any of Gmail's `eventIds`. */
  messageIdsForEvents: (
    account: string,
    eventIds: readonly string[]
  ) => string[];
  newestAt: (account: string) => string | undefined;
  readCursor: (account: string) => { done: number; page: string | null } | null;
  /** One message and its files in one immediate transaction: whether it was new. */
  save: (made: {
    files: readonly GmailFilesRecord[];
    message: GmailMessageRecord;
  }) => number;
  saveCursor: (account: string, page: string, done: number) => void;
}

/** Runs `run` on the Gmail archive in `dir`, closed once it settles. */
export async function withGmailArchive<T>(
  dir: string,
  run: (a: GmailArchive) => Promise<T>
) {
  const db = openGmail(dir);
  try {
    const isStored = db.prepare<{ x: number }, [string, string, string]>(
      "select 1 as x from messages where eventId in (?, ?) and account = ? limit 1"
    );
    const insertMessage = db.prepare<
      unknown,
      [Record<string, string | number | null>]
    >(
      `insert or ignore into messages
        (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt, account, bulk, recipients)
        values ($id, $eventId, $chat, $chatName, $sender, $senderName, $fromMe, $at, 'text', $text, 0, $seenAt, $account,
          $bulk, $recipients)`
    );
    const saveMessage = db.transaction(
      (made: Parameters<GmailArchive["save"]>[0]) => {
        const changed = insertMessage.run(boundOf(made.message)).changes;
        insertRecords(
          db,
          "insert or ignore into files (chat, eventId, files) values ($chat, $eventId, $files)",
          made.files
        );
        return changed;
      }
    );
    const one = (sql: string, account: string) =>
      Boolean(db.query<{ x: number }, [string]>(sql).get(account));
    return await run({
      has: (account, id) => Boolean(isStored.get(id, `export:${id}`, account)),
      hasCompletedPrior: (account) =>
        one("select 1 as x from cursors where account = ? limit 1", account) ||
        one(
          "select 1 as x from messages where account = ? and eventId not like 'export:%' limit 1",
          account
        ),
      messageIdsForEvents: (account, eventIds) => {
        if (eventIds.length === 0) {
          return [];
        }
        const wanted = JSON.stringify([
          ...eventIds,
          ...eventIds.map((id) => `export:${id}`),
        ]);
        return db
          .query<{ chat: string; id: string }, [string, string]>(
            `select distinct chat, id from messages
              where account = ?1 and eventId in (select value from json_each(?2))`
          )
          .all(account, wanted)
          .map((r) => `gmail:${r.chat}/${r.id}`);
      },
      newestAt: (account) =>
        db
          .query<{ at: string | null }, [string]>(
            "select max(at) as at from messages where account = ?"
          )
          .get(account)?.at ?? undefined,
      readCursor: (account) =>
        db
          .query<{ done: number; page: string | null }, [string]>(
            "select page, done from cursors where account = ?"
          )
          .get(account),
      save: (made) => saveMessage.immediate(made),
      saveCursor: (account, page, done) => {
        db.run(
          `insert into cursors (account, page, done) values (?, ?, ?)
            on conflict (account) do update set page = excluded.page, done = excluded.done`,
          [account, page, done]
        );
      },
    });
  } finally {
    db.close();
  }
}
