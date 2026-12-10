import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { clock, SECOND } from "../core/clock";
import { cloneFileAtomically, readJson, writeJson } from "../core/files";
import { openReadOnly } from "../core/sqlite";
import {
  ARCHIVE,
  archiveCheckpointPath,
  insertAll,
  messageDetailsOf,
  openArchive,
} from "./archived";
import { type Copied, fromAppleS, toAppleS } from "./contract";
import { BRIDGES } from "./matrix-homeserver";
import { readCallHistory } from "./whatsapp";
import { copyWhatsappDetails, fillWhatsappDetails } from "./whatsapp-details";
import { readWhatsappLidPhones, WHATSAPP } from "./whatsapp-lids";

// WhatsApp archive copier: copies new and changed messages, calls, details, and media from ChatStorage.sqlite.

const CALL = 59;
// WhatsApp lets senders delete for everyone for about 60 hours; edits and late media downloads fit in a week too.
const WINDOW_S = 7 * 86_400;

interface StoreRow {
  at: number;
  chat: string | null;
  chatName: string | null;
  fromMe: number;
  id: string;
  media: string;
  sender: string | null;
  senderName: string | null;
  text: string;
  type: number;
}

// One row per version a message was seen in: the original, each edit, and the "deleted" placeholder (type 14).
// A delete for everyone removes the original and adds a type-14 row with a new id but the original's time and sender.
// No unique key on `messages`: an edit reverted (A -> B -> A) is a new version too (#1928); `copyWhatsapp` skips a row
// only when it repeats its message's latest one.
/** The WhatsApp archive's tables, index and `deleted` view: what `openWhatsapp` makes. */
export const WHATSAPP_SCHEMA = `create table if not exists messages (
    id text not null, chat text, chatName text, sender text, senderName text, fromMe integer,
    at text not null, type integer not null, text text not null, media text not null, seenAt text not null);
  create index if not exists messages_by_id on messages (chat, id);
  create index if not exists messages_by_chat_at on messages (chat, at);
  ${messageDetailsOf("id")};
  drop view if exists deleted;
  create view deleted as
    select m.*, d.seenAt as deletedSeenAt from messages m
      join messages d on d.chat is m.chat and d.at = m.at and d.fromMe = m.fromMe and d.type = 14
     where m.type <> 14 and (m.text <> '' or m.media <> '');
  -- A call's details, one row per version seen: its length lands only once it ends.
  create table if not exists phone_calls (chat text, id text not null, details blob not null, seenAt text not null,
    unique (chat, id, details))`;

/** The WhatsApp archive in `dir`, its tables and its `deleted` view made: what `copyWhatsapp` and an export's import write. */
export const openWhatsapp = (dir: string) =>
  openArchive(dir, "whatsapp", WHATSAPP_SCHEMA);

interface WhatsappCheckpoint {
  completedAt: number;
}

/**
 * The catch-up window start (epoch ms) for a routine WhatsApp poll, or undefined when the archive has never completed
 * a native copy yet (export rows alone never mark native setup complete). Offline gaps longer than `WINDOW_S` resume
 * from the last completed native checkpoint with a `WINDOW_S` overlap.
 */
function nativeWindowStartMs(
  archive: Database,
  checkpointPath: string,
  now: number
) {
  const newestNativeAt = archive
    .query<{ at: string | null }, []>(
      "select max(at) as at from messages where id not like 'export:%'"
    )
    .get()?.at;
  if (!newestNativeAt) {
    return;
  }
  const stored = readJson<WhatsappCheckpoint>(checkpointPath)?.completedAt;
  const hasStored = typeof stored === "number" && Number.isFinite(stored);
  const anchor = hasStored ? stored : Date.parse(newestNativeAt);
  if (!Number.isFinite(anchor)) {
    return;
  }
  // Persist the pre-checkpoint baseline before inserts so a mid-poll media failure cannot advance past older rows.
  if (!hasStored) {
    writeJson(checkpointPath, { completedAt: anchor });
  }
  return Math.min(now, anchor) - WINDOW_S * SECOND;
}

/**
 * Copies new and changed messages (and their media) into the archive, with their details (`sources/whatsapp-details.ts`):
 * those of the rows it read, then, on a routine pass, a slice of the one-time fill of the older ones.
 */
export function copyWhatsapp(
  source = WHATSAPP,
  dir = ARCHIVE,
  now = clock().getTime(),
  isFull = false,
  checkpointPath = archiveCheckpointPath("whatsapp", dir),
  bridges = BRIDGES
): Copied {
  const archive = openWhatsapp(dir);
  const whatsapp = openReadOnly(join(source, "ChatStorage.sqlite"));
  try {
    const windowStartMs = isFull
      ? undefined
      : nativeWindowStartMs(archive, checkpointPath, now);
    // The first native run and an explicit full copy keep all history; routine passes resume from the last completed
    // native checkpoint with a 7-day overlap, plus any call whose native hangup landed inside that window.
    const since = windowStartMs === undefined ? 0 : toAppleS(windowStartMs);
    const callHistorySince = windowStartMs ?? now - WINDOW_S * SECOND;
    const recentCallIds = JSON.stringify([
      ...readCallHistory(source, {
        since: new Date(callHistorySince),
        through: new Date(now),
      }).keys(),
    ]);
    const rows = whatsapp
      .query<StoreRow, [number, string]>(
        `select coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type, m.ZISFROMME as fromMe,
                m.ZMESSAGEDATE as at, coalesce(m.ZTEXT, '') as text, coalesce(i.ZMEDIALOCALPATH, '') as media,
                s.ZCONTACTJID as chat, s.ZPARTNERNAME as chatName,
                coalesce(g.ZMEMBERJID, m.ZFROMJID) as sender, g.ZCONTACTNAME as senderName
           from ZWAMESSAGE m
           left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
           left join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
           left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
          where m.ZMESSAGEDATE > ?1 or (m.ZMESSAGETYPE = 59 and m.ZSTANZAID in (select value from json_each(?2)))`
      )
      .all(since, recentCallIds);
    const phones = readWhatsappLidPhones(
      bridges,
      existsSync(join(source, "ContactsV2.sqlite")) ? source : WHATSAPP
    );
    const seenAt = new Date(now).toISOString();
    // Every call WhatsApp still holds on the table's first copy (its chats keep them for years), later the catch-up window.
    const callsSince =
      windowStartMs !== undefined &&
      archive.query("select 1 from phone_calls limit 1").get()
        ? toAppleS(windowStartMs)
        : 0;
    // An older store fills gaps only: any archived identity already has the more authoritative version.
    insertAll(
      archive,
      `with incoming (chat, id, details, seenAt) as (values (?, ?, ?, ?))
       insert or ignore into phone_calls select * from incoming
       where not exists (select 1 from phone_calls c where c.chat is incoming.chat
         and c.id = incoming.id ${isFull ? "" : "and c.details = incoming.details"})`,
      whatsapp
        .query<
          { chat: string | null; details: Uint8Array; id: string },
          [number, number, string]
        >(
          `select coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, s.ZCONTACTJID as chat, i.ZMETADATA as details
             from ZWAMESSAGE m
             join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
             left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
            where m.ZMESSAGETYPE = ?1 and (m.ZMESSAGEDATE > ?2 or m.ZSTANZAID in (select value from json_each(?3))) and i.ZMETADATA is not null`
        )
        .all(CALL, callsSince, recentCallIds)
        .map((c) => [c.chat, c.id, c.details, seenAt])
    );
    // Two rows of the store under one message id and type would each differ from the other's latest: those keep the
    // old rule, a version once archived is never added again.
    const keyOf = (r: StoreRow) => JSON.stringify([r.chat, r.id, r.type]);
    const seen = new Set<string>();
    const shared = new Set(
      rows.map(keyOf).filter((k) => seen.has(k) || !seen.add(k))
    );
    const added = insertAll(
      archive,
      // Null-safe chats (`is`). A routine pass adds a version unless it repeats the latest of its message and type (a
      // file WhatsApp cleared from the phone is no new version), so A -> B -> A keeps the third (#1928); an older store
      // only fills gaps. `or ignore`: a row missing a required field is skipped, never failing the pass.
      `with incoming (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt, shared)
         as (values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?))
       insert or ignore into messages
       select id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt from incoming
       where not exists (select 1 from messages m where m.chat is incoming.chat and ${
         isFull
           ? "(m.id = incoming.id or (incoming.type = 14 and m.at = incoming.at and m.fromMe = incoming.fromMe and m.seenAt <> incoming.seenAt))"
           : `m.id = incoming.id and m.type = incoming.type and m.text = incoming.text
         and (m.media = incoming.media or (incoming.media = '' and not incoming.shared))
         and (incoming.shared or m.rowid = (select max(x.rowid) from messages x
           where x.chat is incoming.chat and x.id = incoming.id and x.type = incoming.type))`
       })`,
      rows.map((r) => [
        ...[
          r.id,
          r.chat,
          r.chatName,
          phones.get(r.sender ?? "") ?? r.sender,
          r.senderName,
          r.fromMe,
        ],
        fromAppleS(r.at).toISOString(),
        ...[r.type, r.text, r.media, seenAt, shared.has(keyOf(r)) ? 1 : 0],
      ])
    );
    for (const { media } of rows) {
      const from = join(source, "Message", media);
      const to = join(dir, "media", media);
      if (media && !existsSync(to) && existsSync(from)) {
        // Atomic APFS clone: temp sibling then rename so a crash never leaves a partial file.
        cloneFileAtomically(from, to);
      }
    }
    const chatRows =
      copyWhatsappDetails(whatsapp, archive, since, seenAt) +
      (isFull ? 0 : fillWhatsappDetails(whatsapp, archive, dir, seenAt));
    // Only a completed routine/initial native copy advances the checkpoint (never an explicit older-backup import).
    if (!isFull) {
      writeJson(checkpointPath, { completedAt: now });
    }
    return { chatRows, messages: added };
  } finally {
    whatsapp.close();
    archive.close();
  }
}
