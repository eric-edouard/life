import type { MessageDetail } from "./archive-store-schema";
import {
  ARCHIVE_INDEXES,
  BRIDGED_CHAT_TABLES,
  boundOf,
  insertDetails,
  insertRecords,
  matrixArchive,
  messageDetailsOf,
  openArchive,
} from "./archive-store-schema";

/** A bridged chat's archive (`archive/<name>.sqlite`): messages, files, chat rows, copied cursor and cutover. */
export const openBridged = (name: string, dir: string) =>
  openArchive(
    dir,
    name,
    `${matrixArchive("")};
  ${BRIDGED_CHAT_TABLES};
  ${messageDetailsOf("eventId")};
  create table if not exists copied (stream integer not null);
  create table if not exists cutover (at text not null);
  ${ARCHIVE_INDEXES.bridged}`
  );

/** One version of a bridged message as the archive keeps it (`id` its event number, `eventId` its message's). */
export interface BridgedVersion {
  at: string;
  chat: string;
  chatName: string | null;
  deleted: number;
  eventId: string;
  fromMe: number;
  id: number;
  seenAt: string;
  sender: string | null;
  senderName: string | null;
  text: string;
  type: string;
}

/** A bridged message's files row (`files` their JSON). */
export interface BridgedFiles {
  chat: string;
  eventId: string;
  files: string;
}

/** A chat reaction, or its removal (`removed` 1). */
export interface BridgedReaction {
  at: string;
  chat: string;
  eventId: string;
  fromMe: number;
  key: string;
  onEventId: string;
  removed: number;
  seenAt: string;
  sender: string;
}

/** A sticker, or its removal (`removed` 1); `file` its JSON. */
export interface BridgedSticker {
  alt: string | null;
  at: string;
  chat: string;
  eventId: string;
  file: string;
  fromMe: number;
  removed: number;
  seenAt: string;
  sender: string;
  stream: number;
}

/** The rows one bridged copy pass writes beside messages. */
export interface BridgedChatRows {
  details: MessageDetail[];
  reactions: BridgedReaction[];
  stickers: BridgedSticker[];
}

interface BridgedBatch {
  files: readonly BridgedFiles[];
  versions: readonly BridgedVersion[];
}

/** A bridged archive's writes, and the copier's cursor. */
export interface BridgedArchive {
  /** Chat rows alone, in one transaction (a backfill's): reactions and stickers by their unique keys, details deduped. */
  appendChatRows: (rows: BridgedChatRows) => number;
  /**
   * Adds message versions and their files: how many were new. Deduplicates against a message's current state (not all
   * earlier versions), so an `A -> B -> A` edit revert appends a new row, while a repeat of the current state or of a
   * deletion stays idempotent.
   */
  appendVersions: (batches: Iterable<BridgedBatch>) => number;
  /** One live pass, atomically: its versions, chat rows and the `copied` event number they reach. */
  commitPass: (
    pass: BridgedBatch & { chat: BridgedChatRows },
    lastStream: number | undefined,
    options?: { dedupeAcrossGenerations?: boolean }
  ) => { chatRows: number; messages: number };
  /** The homeserver event number the live copy reached. */
  copiedStream: () => number;
  /** The newest archived message timestamp in epoch ms (0 when the archive has no messages). */
  maxMessageAt: () => number;
}

/** Runs `run` on network `name`'s archive in `dir`, closed after. */
export function withBridgedArchive<T>(
  name: string,
  dir: string,
  run: (a: BridgedArchive) => T
) {
  const db = openBridged(name, dir);
  try {
    const latestVisible = db.prepare<
      { deleted: number; text: string },
      [string, string]
    >(
      `select text, deleted from messages
        where chat = ? and eventId = ? and (text <> '' or not deleted)
        order by rowid desc limit 1`
    );
    const hasDeleted = db.prepare<{ x: number }, [string, string]>(
      "select 1 as x from messages where chat = ? and eventId = ? and deleted = 1 limit 1"
    );
    const hasCrossGenMessage = db.prepare<
      { x: number },
      [string, number, string, number, string | null, string | null, string]
    >(
      `select 1 as x from messages
        where at = ? and fromMe = ? and text = ? and deleted = ?
          and sender is ? and chatName is ? and eventId <> ?
        limit 1`
    );
    const hasCrossGenFile = db.prepare<{ x: number }, [string, string]>(
      `select 1 as x from files f
         join messages m on m.chat = f.chat and m.eventId = f.eventId
        where m.at = ? and f.files = ?
        limit 1`
    );
    const isDuplicate = (v: BridgedVersion) =>
      v.deleted === 1 && v.text === ""
        ? Boolean(hasDeleted.get(v.chat, v.eventId))
        : (() => {
            const current = latestVisible.get(v.chat, v.eventId);
            return current?.text === v.text && current.deleted === v.deleted;
          })();
    const insertVersion = db.prepare<
      unknown,
      [Record<string, string | number | null>]
    >(
      `insert or ignore into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
       values ($id, $eventId, $chat, $chatName, $sender, $senderName, $fromMe, $at, $type, $text, $deleted, $seenAt)`
    );
    const insertFile = db.prepare<
      unknown,
      [Record<string, string | number | null>]
    >(
      "insert or ignore into files (chat, eventId, files) values ($chat, $eventId, $files)"
    );
    // Each version is compared after the ones before it in the batch landed: a repeat inside one pass adds nothing.
    const appendVersions: BridgedArchive["appendVersions"] = db.transaction(
      (batches: Iterable<BridgedBatch>): number => {
        let total = 0;
        for (const { files, versions } of batches) {
          let added = insertRecords(
            db,
            "insert or ignore into files (chat, eventId, files) values ($chat, $eventId, $files)",
            files
          );
          for (const v of versions) {
            if (!isDuplicate(v)) {
              added += insertVersion.run(boundOf(v)).changes;
            }
          }
          total += added;
        }
        return total;
      }
    );
    const appendChatRowsIn = (
      rows: BridgedChatRows,
      dedupeAcrossGenerations: boolean
    ) =>
      insertRecords(
        db,
        dedupeAcrossGenerations
          ? `with incoming (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
               as (values ($chat, $eventId, $onEventId, $sender, $fromMe, $key, $at, $removed, $seenAt))
             insert or ignore into reactions select * from incoming
              where not exists (select 1 from reactions r
                where r.at = incoming.at and r.sender is incoming.sender and r.fromMe = incoming.fromMe
                  and r.key = incoming.key and r.removed = incoming.removed)`
          : `insert or ignore into reactions (chat, eventId, onEventId, sender, fromMe, key, at, removed, seenAt)
             values ($chat, $eventId, $onEventId, $sender, $fromMe, $key, $at, $removed, $seenAt)`,
        rows.reactions
      ) +
      insertRecords(
        db,
        dedupeAcrossGenerations
          ? `with incoming (chat, eventId, stream, sender, fromMe, at, alt, file, removed, seenAt)
               as (values ($chat, $eventId, $stream, $sender, $fromMe, $at, $alt, $file, $removed, $seenAt))
             insert or ignore into stickers select * from incoming
              where not exists (select 1 from stickers s
                where s.at = incoming.at and s.sender is incoming.sender and s.fromMe = incoming.fromMe
                  and s.file = incoming.file and s.removed = incoming.removed)`
          : `insert or ignore into stickers (chat, eventId, stream, sender, fromMe, at, alt, file, removed, seenAt)
             values ($chat, $eventId, $stream, $sender, $fromMe, $at, $alt, $file, $removed, $seenAt)`,
        rows.stickers
      ) +
      insertDetails(db, "eventId", rows.details);
    const appendChatRows: BridgedArchive["appendChatRows"] = (rows) =>
      db.transaction(() => appendChatRowsIn(rows, false))();
    return run({
      appendChatRows,
      appendVersions,
      commitPass: (pass, lastStream, options) =>
        db.transaction(() => {
          const dedupe = options?.dedupeAcrossGenerations === true;
          let messages = 0;
          let details = pass.chat.details;
          if (!dedupe) {
            messages = appendVersions([pass]);
          } else {
            const skippedEvents = new Set<string>();
            const insertedEvents = new Set<string>();
            const atByEvent = new Map<string, string>();
            for (const v of pass.versions) {
              const key = `${v.chat}\0${v.eventId}`;
              atByEvent.set(key, v.at);
              if (isDuplicate(v)) {
                continue;
              }
              if (
                hasCrossGenMessage.get(
                  v.at,
                  v.fromMe,
                  v.text,
                  v.deleted,
                  v.sender,
                  v.chatName,
                  v.eventId
                )
              ) {
                skippedEvents.add(key);
                continue;
              }
              const added = insertVersion.run(boundOf(v)).changes;
              if (added > 0) {
                insertedEvents.add(key);
                messages += added;
              }
            }
            for (const f of pass.files) {
              const key = `${f.chat}\0${f.eventId}`;
              if (skippedEvents.has(key) && !insertedEvents.has(key)) {
                continue;
              }
              const at = atByEvent.get(key);
              if (at !== undefined && hasCrossGenFile.get(at, f.files)) {
                continue;
              }
              messages += insertFile.run(boundOf(f)).changes;
            }
            details = pass.chat.details.filter((d) => {
              if (d.chat === null) {
                return true;
              }
              const key = `${d.chat}\0${d.key}`;
              return !(skippedEvents.has(key) && !insertedEvents.has(key));
            });
          }
          const chatRows = appendChatRowsIn({ ...pass.chat, details }, dedupe);
          if (lastStream !== undefined) {
            db.run("delete from copied");
            db.run("insert into copied values (?)", [lastStream]);
          }
          return { chatRows, messages };
        })(),
      copiedStream: () =>
        db
          .query<{ n: number | null }, []>(
            "select max(stream) as n from copied"
          )
          .get()?.n ?? 0,
      maxMessageAt: () => {
        const at = db
          .query<{ at: string | null }, []>(
            "select max(at) as at from messages"
          )
          .get()?.at;
        const ms =
          at === null || at === undefined ? Number.NaN : Date.parse(at);
        return Number.isFinite(ms) ? ms : 0;
      },
    });
  } finally {
    db.close();
  }
}
