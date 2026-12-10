import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { clock, SECOND } from "../core/clock";
import { cloneFileAtomically, readJson, writeJson } from "../core/files";
import {
  openNativeStore,
  readStoreStamp,
  type StoreShape,
} from "../core/sqlite";
import {
  appendWhatsappCalls,
  appendWhatsappMessages,
  openWhatsapp,
} from "./archive-store";
import { ARCHIVE, archiveCheckpointPath, archiveDb } from "./archived";
import { type Copied, fromAppleS, toAppleS } from "./contract";
import { BRIDGES, bridgeDbFile } from "./matrix-homeserver";
import { readCallHistory } from "./whatsapp";
import {
  copyWhatsappDetails,
  fillWhatsappDetails,
  hasOpenWhatsappDetailsFill,
} from "./whatsapp-details";
import { readWhatsappLidPhones, WHATSAPP } from "./whatsapp-lids";

// WhatsApp archive copier: copies new and changed messages, calls, details, and media from ChatStorage.sqlite.

const CALL = 59;
// WhatsApp lets senders delete for everyone for about 60 hours; edits and late media downloads fit in a week too.
const WINDOW_S = 7 * 86_400;
/** How many native rows one bounded slice reads and commits at a time. */
const SLICE = 2000;

interface StoreRow {
  at: number;
  chat: string | null;
  chatName: string | null;
  fromMe: number;
  id: string;
  media: string;
  pk: number;
  sender: string | null;
  senderName: string | null;
  text: string;
  type: number;
}

interface WhatsappCheckpoint {
  completedAt: number;
}

/** Composite stamp of every external store `copyWhatsapp` reads, plus the archive itself. */
function whatsappCopyStampOf(source: string, bridges: string, dir: string) {
  const chatStamp = readStoreStamp(join(source, "ChatStorage.sqlite"));
  if (!chatStamp) {
    return "";
  }
  const contactsDir = existsSync(join(source, "ContactsV2.sqlite"))
    ? source
    : WHATSAPP;
  return [
    chatStamp,
    readStoreStamp(join(source, "CallHistory.sqlite")),
    readStoreStamp(join(contactsDir, "ContactsV2.sqlite")),
    readStoreStamp(bridgeDbFile("whatsapp", bridges)),
    readStoreStamp(archiveDb("whatsapp", dir)),
  ].join("\n");
}

// `<source>\0<dir>\0<bridges>\0<checkpointPath>` -> last fully completed routine copy's composite store stamp.
const copiedWhatsappStamp = new Map<string, string>();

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
const WHATSAPP_COPY_SHAPE: StoreShape = {
  ZWACHATSESSION: ["Z_PK", "ZCONTACTJID", "ZPARTNERNAME"],
  ZWAGROUPMEMBER: ["Z_PK", "ZMEMBERJID", "ZCONTACTNAME"],
  ZWAMEDIAITEM: ["Z_PK", "ZMEDIALOCALPATH", "ZMETADATA"],
  ZWAMESSAGE: [
    "Z_PK",
    "ZSTANZAID",
    "ZMESSAGETYPE",
    "ZISFROMME",
    "ZMESSAGEDATE",
    "ZTEXT",
    "ZMEDIAITEM",
    "ZCHATSESSION",
    "ZGROUPMEMBER",
    "ZFROMJID",
  ],
};

const keyOf = (r: Pick<StoreRow, "chat" | "id" | "type">) =>
  JSON.stringify([r.chat, r.id, r.type]);

function copyWhatsappCallSlices(
  whatsapp: Database,
  archive: Database,
  callsSince: number,
  recentCallIds: string,
  seenAt: string,
  isFull: boolean,
  slice: number
) {
  const callQuery = whatsapp.query<
    { chat: string | null; details: Uint8Array; id: string; pk: number },
    [number, number, string, number, number]
  >(
    `select m.Z_PK as pk, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, s.ZCONTACTJID as chat, i.ZMETADATA as details
       from ZWAMESSAGE m
       join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
       left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
      where m.ZMESSAGETYPE = ?1 and (m.ZMESSAGEDATE > ?2 or m.ZSTANZAID in (select value from json_each(?3)))
        and i.ZMETADATA is not null and m.Z_PK > ?4
      order by m.Z_PK limit ?5`
  );
  for (let afterPk = 0; ; ) {
    const calls = callQuery.all(
      CALL,
      callsSince,
      recentCallIds,
      afterPk,
      slice
    );
    if (calls.length === 0) {
      return;
    }
    appendWhatsappCalls(
      archive,
      calls.map((c) => [c.chat, c.id, c.details, seenAt]),
      isFull
    );
    afterPk = calls.at(-1)?.pk ?? afterPk;
    if (calls.length < slice) {
      return;
    }
  }
}

function copyWhatsappMessageSlices(
  whatsapp: Database,
  archive: Database,
  {
    dir,
    isFull,
    phones,
    recentCallIds,
    seenAt,
    since,
    slice,
    source,
  }: {
    dir: string;
    isFull: boolean;
    phones: Map<string, string>;
    recentCallIds: string;
    seenAt: string;
    since: number;
    slice: number;
    source: string;
  }
) {
  // Two rows of the store under one (chat, id, type) across the window keep the old rule (a version once archived is
  // never added again). Computed up front via SQL GROUP BY so shared-key detection is identical across slice boundaries.
  const shared = new Set(
    whatsapp
      .query<
        { chat: string | null; id: string; type: number },
        [number, string]
      >(
        `select s.ZCONTACTJID as chat, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type
           from ZWAMESSAGE m
           left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
          where m.ZMESSAGEDATE > ?1 or (m.ZMESSAGETYPE = 59 and m.ZSTANZAID in (select value from json_each(?2)))
          group by s.ZCONTACTJID, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK), m.ZMESSAGETYPE
         having count(*) > 1`
      )
      .all(since, recentCallIds)
      .map(keyOf)
  );
  const pageQuery = whatsapp.query<StoreRow, [number, string, number, number]>(
    `select m.Z_PK as pk, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type, m.ZISFROMME as fromMe,
            m.ZMESSAGEDATE as at, coalesce(m.ZTEXT, '') as text, coalesce(i.ZMEDIALOCALPATH, '') as media,
            s.ZCONTACTJID as chat, s.ZPARTNERNAME as chatName,
            coalesce(g.ZMEMBERJID, m.ZFROMJID) as sender, g.ZCONTACTNAME as senderName
       from ZWAMESSAGE m
       left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
       left join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
       left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
      where (m.ZMESSAGEDATE > ?1 or (m.ZMESSAGETYPE = 59 and m.ZSTANZAID in (select value from json_each(?2))))
        and m.Z_PK > ?3
      order by m.Z_PK limit ?4`
  );
  let added = 0;
  for (let afterPk = 0; ; ) {
    const rows = pageQuery.all(since, recentCallIds, afterPk, slice);
    if (rows.length === 0) {
      return added;
    }
    added += appendWhatsappMessages(
      archive,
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
      ]),
      isFull
    );
    for (const { media } of rows) {
      const from = join(source, "Message", media);
      const to = join(dir, "media", media);
      if (media && !existsSync(to) && existsSync(from)) {
        // Atomic APFS clone: temp sibling then rename so a crash never leaves a partial file.
        cloneFileAtomically(from, to);
      }
    }
    afterPk = rows.at(-1)?.pk ?? afterPk;
    if (rows.length < slice) {
      return added;
    }
  }
}

export function copyWhatsapp(
  source = WHATSAPP,
  dir = ARCHIVE,
  now = clock().getTime(),
  isFull = false,
  checkpointPath = archiveCheckpointPath("whatsapp", dir),
  bridges = BRIDGES,
  slice = SLICE
): Copied {
  const stampKey = `${source}\0${dir}\0${bridges}\0${checkpointPath}`;
  if (
    !isFull &&
    existsSync(archiveDb("whatsapp", dir)) &&
    existsSync(checkpointPath) &&
    !hasOpenWhatsappDetailsFill(dir)
  ) {
    const stamp = whatsappCopyStampOf(source, bridges, dir);
    if (stamp && copiedWhatsappStamp.get(stampKey) === stamp) {
      return { chatRows: 0, messages: 0 };
    }
  }
  // Clear before copying so a media-clone error or any mid-pass throw never skips the retry pass.
  copiedWhatsappStamp.delete(stampKey);
  const archive = openWhatsapp(dir);
  const whatsapp = openNativeStore(
    join(source, "ChatStorage.sqlite"),
    "whatsapp",
    WHATSAPP_COPY_SHAPE
  );
  let chatRows = 0;
  let added = 0;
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
    copyWhatsappCallSlices(
      whatsapp,
      archive,
      callsSince,
      recentCallIds,
      seenAt,
      isFull,
      slice
    );
    added = copyWhatsappMessageSlices(whatsapp, archive, {
      dir,
      isFull,
      phones,
      recentCallIds,
      seenAt,
      since,
      slice,
      source,
    });
    chatRows =
      copyWhatsappDetails(whatsapp, archive, since, seenAt) +
      (isFull ? 0 : fillWhatsappDetails(whatsapp, archive, dir, seenAt));
    // Only a completed routine/initial native copy advances the checkpoint (never an explicit older-backup import).
    if (!isFull) {
      writeJson(checkpointPath, { completedAt: now });
    }
  } finally {
    whatsapp.close();
    archive.close();
  }
  if (!(isFull || hasOpenWhatsappDetailsFill(dir))) {
    const stamp = whatsappCopyStampOf(source, bridges, dir);
    if (stamp) {
      copiedWhatsappStamp.set(stampKey, stamp);
    }
  }
  return { chatRows, messages: added };
}
