import type { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import { clock, SECOND } from "../../core/clock";
import { cloneFileAtomically, readJson, writeJson } from "../../core/files";
import { pathInside } from "../../core/path-inside";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore, readStoreStamp } from "../../core/sqlite";
import type { WhatsappArchive } from "../archive/archive-store";
import { withWhatsappArchive } from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath, archiveDb } from "../archive/archived";
import { BRIDGES, bridgeStampOf } from "../matrix/matrix-homeserver";
import type { Copied } from "../shared/contract";
import { fromAppleS, toAppleS } from "../shared/normalize";
import { readCallHistory } from "./whatsapp";
import {
  copyWhatsappDetails,
  fillWhatsappDetails,
  hasOpenWhatsappDetailsFill,
} from "./whatsapp-details";
import { readWhatsappLidPhones, whatsappChatKeyOf } from "./whatsapp-lids";

// WhatsApp archive copier: copies new and changed messages, calls, details, and media from ChatStorage.sqlite.

const CALL = 59;
// WhatsApp lets senders delete for everyone for about 60 hours; edits and late media downloads fit in a week too.
const WINDOW_S = 7 * 86_400;
/** Native rows one slice reads and commits: a pass reads one fresh slice and one lap slice (F6). */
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

/**
 * A re-read of the overlap window (edits, late media, deletes for everyone, calls by id) over `Z_PK` after `afterPk`
 * through `endPk`, its inputs frozen when it started so its slices mean one window; continued every pass until it wraps.
 */
interface WhatsappLap {
  afterPk: number;
  callsSince: number;
  endPk: number;
  recentCallIds: string;
  seenAt: string;
  since: number;
  /** The stamp and instant it started at: kept, and `completedAt` advanced to it, when it wraps. */
  stamp: string;
  startedAt: number;
}

/**
 * The copier's checkpoint (`archive-whatsapp.json`): `completedAt` the last wrapped lap's start (none before the first
 * copy wrapped), `fresh` the last `Z_PK` copied as new, an open lap, and the stores' stamp once nothing was open.
 */
interface WhatsappCheckpoint {
  completedAt?: number;
  fresh?: number;
  lap?: WhatsappLap;
  stamp?: string;
}

/** The stores `copyWhatsapp` reads, stamped: their change opens a lap (the archive is its own, never in it). */
function whatsappCopyStampOf(source: string, bridges: string) {
  const chatStamp = readStoreStamp(join(source, "ChatStorage.sqlite"));
  if (!chatStamp) {
    return "";
  }
  return [
    chatStamp,
    readStoreStamp(join(source, "CallHistory.sqlite")),
    readStoreStamp(join(source, "ContactsV2.sqlite")),
    bridgeStampOf("whatsapp", bridges),
  ].join("\n");
}

export const WHATSAPP_COPY_SHAPE: StoreShape = {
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

/** One slice's inputs: rows by `Z_PK` after `afterPk` through `throughPk`, of the window `since` (and recent calls). */
interface Slice {
  afterPk: number;
  callsSince: number;
  recentCallIds: string;
  seenAt: string;
  /** Where the overlap window starts, for which of the slice's keys name two rows (`shared`). */
  shareSince: number;
  since: number;
  throughPk: number;
}

interface SliceContext {
  before?: number;
  archive: WhatsappArchive;
  dir: string;
  isFull: boolean;
  phones: Map<string, string>;
  slice: number;
  source: string;
  whatsapp: Database;
}

/**
 * Copies one slice: its messages (and media), its calls and details over the same `Z_PK` range. `lastPk` is where
 * the next slice starts, none once this one reached `throughPk`.
 */
function copySlice(c: SliceContext, s: Slice) {
  const page = c.whatsapp
    .query<StoreRow, [number, string, number, number, number, number]>(
      `select m.Z_PK as pk, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type, m.ZISFROMME as fromMe,
              m.ZMESSAGEDATE as at, coalesce(m.ZTEXT, '') as text, coalesce(i.ZMEDIALOCALPATH, '') as media,
              s.ZCONTACTJID as chat, s.ZPARTNERNAME as chatName,
              coalesce(g.ZMEMBERJID, m.ZFROMJID) as sender, g.ZCONTACTNAME as senderName
         from ZWAMESSAGE m
         left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
         left join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
         left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
        where (m.ZMESSAGEDATE > ?1 or (m.ZMESSAGETYPE = 59 and m.ZSTANZAID in (select value from json_each(?2))))
          and m.Z_PK > ?3 and m.Z_PK <= ?4 and m.ZMESSAGEDATE < ?6
        order by m.Z_PK limit ?5`
    )
    .all(
      s.since,
      s.recentCallIds,
      s.afterPk,
      s.throughPk,
      c.slice,
      c.before ?? Number.MAX_SAFE_INTEGER
    );
  const isOpen = page.length === c.slice;
  const throughPk = isOpen ? (page.at(-1)?.pk ?? s.throughPk) : s.throughPk;
  const rows = c.before === undefined ? page : missingHistory(c, page);
  // Two rows of the store under one (chat, id, type) across the window keep the old rule (a version once archived is
  // never added again): counted for this slice's keys over the whole window, so a slice boundary changes nothing.
  const shared = c.isFull
    ? new Set<string>()
    : new Set(
        c.whatsapp
          .query<
            { chat: string | null; id: string; type: number },
            [number, string, number, number, string]
          >(
            `select s.ZCONTACTJID as chat, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type
           from ZWAMESSAGE m
           left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
          where (m.ZMESSAGEDATE > ?1 or (m.ZMESSAGETYPE = 59 and m.ZSTANZAID in (select value from json_each(?2)))
              or (m.Z_PK > ?3 and m.Z_PK <= ?4))
            and coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) in (select value from json_each(?5))
          group by s.ZCONTACTJID, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK), m.ZMESSAGETYPE
         having count(*) > 1`
          )
          .all(
            s.shareSince,
            s.recentCallIds,
            s.afterPk,
            throughPk,
            JSON.stringify(rows.map((r) => r.id))
          )
          .map(keyOf)
      );
  for (const { media } of rows) {
    const from = join(c.source, "Message", media);
    const to = join(c.dir, "media", media);
    if (media && !existsSync(to) && existsSync(from)) {
      // Atomic APFS clone: temp sibling then rename so a crash never leaves a partial file.
      cloneFileAtomically(from, to);
    }
  }
  const messages = c.archive.appendMessages(
    rows.map((r) => ({
      at: fromAppleS(r.at).toISOString(),
      chat: r.chat,
      chatName: r.chatName,
      fromMe: r.fromMe,
      id: r.id,
      media: r.media,
      seenAt: s.seenAt,
      sender: c.phones.get(r.sender ?? "") ?? r.sender,
      senderName: r.senderName,
      shared: shared.has(keyOf(r)) ? 1 : 0,
      text: r.text,
      type: r.type,
    })),
    c.isFull
  );
  c.archive.appendCalls(
    c.whatsapp
      .query<
        { chat: string | null; details: Uint8Array; id: string },
        [number, number, string, number, number, number]
      >(
        `select coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, s.ZCONTACTJID as chat, i.ZMETADATA as details
           from ZWAMESSAGE m
           join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
           left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
          where m.ZMESSAGETYPE = ?1 and (m.ZMESSAGEDATE > ?2 or m.ZSTANZAID in (select value from json_each(?3)))
            and i.ZMETADATA is not null and m.Z_PK > ?4 and m.Z_PK <= ?5 and m.ZMESSAGEDATE < ?6
          order by m.Z_PK`
      )
      .all(
        CALL,
        s.callsSince,
        s.recentCallIds,
        s.afterPk,
        throughPk,
        c.before ?? Number.MAX_SAFE_INTEGER
      )
      .map((call) => ({ ...call, seenAt: s.seenAt })),
    c.isFull
  );
  const chatRows = copyWhatsappDetails(
    c.whatsapp,
    c.archive,
    { afterPk: s.afterPk, before: c.before, since: s.since, throughPk },
    s.seenAt,
    c.before === undefined
      ? undefined
      : new Map(rows.map((r) => [JSON.stringify([r.chat, r.id]), r.media]))
  );
  return {
    chatRows,
    lastPk: isOpen ? throughPk : undefined,
    messages,
  };
}

/** Resolve both directions once per slice. A Desktop spelling must never add a second version of a bridge stanza. */
function missingHistory(c: SliceContext, page: StoreRow[]) {
  const aliases = new Map<string, string[]>();
  for (const lid of c.phones.keys()) {
    const key = whatsappChatKeyOf(lid, c.phones);
    const group = aliases.get(key) ?? [key];
    group.push(lid);
    aliases.set(key, group);
  }
  const seen = new Set<string>();
  const root = join(c.source, "Message");
  return page.filter((r) => {
    const chat = r.chat === null ? null : whatsappChatKeyOf(r.chat, c.phones);
    const keys = chat === null ? [null] : (aliases.get(chat) ?? [chat]);
    const key = JSON.stringify([chat, r.id]);
    if (
      seen.has(key) ||
      keys.some((k) => c.archive.firstVersionStream(k, r.id) !== undefined)
    ) {
      return false;
    }
    seen.add(key);
    if (r.media) {
      const file = resolve(root, r.media);
      if (
        pathInside(root, file) !== r.media ||
        !existsSync(file) ||
        pathInside(realpathSync(root), realpathSync(file)) === null
      ) {
        r.media = "";
      }
    }
    return true;
  });
}

/** One requested slice. Freeze the last key on the first pass, independently of live capture. */
export function copyWhatsappHistorySlice(
  c: Omit<SliceContext, "archive" | "isFull" | "before">,
  range: { afterPk: number; before: number; top?: number }
) {
  const top =
    range.top ??
    c.whatsapp
      .query<{ pk: number }, []>(
        "select coalesce(max(Z_PK), 0) as pk from ZWAMESSAGE"
      )
      .get()?.pk ??
    0;
  return withWhatsappArchive(c.dir, (archive) => {
    const copied = copySlice(
      { ...c, archive, isFull: true, before: toAppleS(range.before) },
      {
        afterPk: range.afterPk,
        throughPk: top,
        since: 0,
        callsSince: 0,
        shareSince: 0,
        recentCallIds: "[]",
        seenAt: clock().toISOString(),
      }
    );
    return { ...copied, top };
  });
}

/** The CallHistory calls that ended in the last window before `now`: their call rows are re-read whatever their date. */
const recentCallIdsOf = (source: string, fromMs: number, now: number) =>
  JSON.stringify([
    ...readCallHistory(source, {
      since: new Date(fromMs),
      through: new Date(now),
    }).keys(),
  ]);

/**
 * Copies WhatsApp's messages (and media), calls and details into the archive, a bounded slice of each kind a pass:
 * new rows first (`Z_PK` past the checkpoint's, so a message lands in the first pass after it arrives, whatever
 * else is open), then one slice of the overlap lap (the last week again, plus calls that just ended), which a change of
 * the stores' stamp opens and every pass continues until it wraps. A routine pass also takes a slice of the details'
 * one-time fill. Unchanged stores with nothing open open nothing. An explicit older store (`isFull`) is read whole.
 */
export function copyWhatsapp(
  source: string,
  dir = ARCHIVE,
  now = clock().getTime(),
  isFull = false,
  checkpointPath = archiveCheckpointPath("whatsapp", dir),
  bridges = BRIDGES,
  slice = SLICE
): Copied {
  const checkpoint = readJson<WhatsappCheckpoint>(checkpointPath) ?? {};
  const stamp = whatsappCopyStampOf(source, bridges);
  if (
    !isFull &&
    stamp &&
    checkpoint.stamp === stamp &&
    !checkpoint.lap &&
    existsSync(archiveDb("whatsapp", dir)) &&
    !hasOpenWhatsappDetailsFill(dir)
  ) {
    return { chatRows: 0, messages: 0 };
  }
  const whatsapp = openNativeStore(
    join(source, "ChatStorage.sqlite"),
    "whatsapp",
    WHATSAPP_COPY_SHAPE
  );
  try {
    return withWhatsappArchive(dir, (archive) => {
      const c: SliceContext = {
        archive,
        dir,
        isFull,
        phones: readWhatsappLidPhones(bridges, source),
        slice,
        source,
        whatsapp,
      };
      const top =
        whatsapp
          .query<{ pk: number | null }, []>(
            "select max(Z_PK) as pk from ZWAMESSAGE"
          )
          .get()?.pk ?? 0;
      const seenAt = new Date(now).toISOString();
      if (isFull) {
        return copyWhole(c, top, seenAt);
      }
      return copyPass(c, {
        checkpoint,
        checkpointPath,
        now,
        seenAt,
        stamp,
        top,
      });
    });
  } finally {
    whatsapp.close();
  }
}

/** An explicit older store, read whole in slices, filling gaps only; no checkpoint moves. */
function copyWhole(c: SliceContext, top: number, seenAt: string): Copied {
  const copied = { chatRows: 0, messages: 0 };
  for (let afterPk: number | undefined = 0; afterPk !== undefined;) {
    const done = copySlice(c, {
      afterPk,
      callsSince: 0,
      recentCallIds: "[]",
      seenAt,
      shareSince: 0,
      since: 0,
      throughPk: top,
    });
    copied.chatRows += done.chatRows;
    copied.messages += done.messages;
    afterPk = done.lastPk;
  }
  return copied;
}

/**
 * The checkpoint after a pass committed: the first copy completes once its fresh slices reach the top, a lap when it
 * wraps (at its start); the stamp moves only once nothing is open, to a wrapped lap's own.
 */
function nextCheckpointOf(p: {
  completedAt: number | undefined;
  freshPk: number | undefined;
  lap: WhatsappLap | undefined;
  lapPk: number | undefined;
  now: number;
  stamp: string;
  stored: string | undefined;
  top: number;
}): WhatsappCheckpoint {
  const openLap =
    p.lap && p.lapPk !== undefined ? { ...p.lap, afterPk: p.lapPk } : undefined;
  let { completedAt } = p;
  if (p.lap && !openLap) {
    completedAt = p.lap.startedAt;
  } else if (completedAt === undefined && p.freshPk === undefined) {
    completedAt = p.now;
  }
  const isOpen = p.freshPk !== undefined || openLap !== undefined;
  const stamp = isOpen ? p.stored : (p.lap?.stamp ?? p.stamp) || p.stored;
  return {
    ...(completedAt === undefined ? {} : { completedAt }),
    fresh: p.freshPk ?? p.top,
    ...(openLap ? { lap: openLap } : {}),
    ...(stamp !== undefined && stamp !== "" ? { stamp } : {}),
  };
}

/**
 * When the last copy completed. An archive copied before checkpoints kept `fresh` resumes from its newest copied message,
 * all of it lapped; a first copy still under way (`fresh` kept, no `completedAt`) is not one of those. That derived
 * anchor is persisted before any insert, so a pass that fails after committing newer rows never moves it.
 */
function completedAtOf(
  c: SliceContext,
  checkpoint: WhatsappCheckpoint,
  checkpointPath: string
) {
  if (checkpoint.completedAt !== undefined || checkpoint.fresh !== undefined) {
    return checkpoint.completedAt;
  }
  const newest = c.archive.nativeSpan().last;
  if (newest === undefined || newest === "") {
    return undefined;
  }
  const completedAt = Date.parse(newest);
  writeJson(checkpointPath, { completedAt });
  return completedAt;
}

/** The overlap lap a changed stamp opens: the window again through `endPk`, its inputs frozen for its length. */
function newLapOf(
  c: SliceContext,
  l: {
    endPk: number;
    now: number;
    seenAt: string;
    since: number;
    stamp: string;
    windowFrom: number;
  }
): WhatsappLap {
  return {
    afterPk: 0,
    // Every call WhatsApp still holds on the table's first copy (its chats keep them for years), later the window.
    callsSince: c.archive.hasCalls() ? l.since : 0,
    endPk: l.endPk,
    recentCallIds: recentCallIdsOf(c.source, l.windowFrom, l.now),
    seenAt: l.seenAt,
    since: l.since,
    stamp: l.stamp,
    startedAt: l.now,
  };
}

/** One routine pass: a fresh slice, a lap slice, a details-fill slice; the checkpoint written after they commit. */
function copyPass(
  c: SliceContext,
  o: {
    checkpoint: WhatsappCheckpoint;
    checkpointPath: string;
    now: number;
    seenAt: string;
    stamp: string;
    top: number;
  }
): Copied {
  const completedAt = completedAtOf(c, o.checkpoint, o.checkpointPath);
  const freshFrom =
    o.checkpoint.fresh ?? (completedAt === undefined ? 0 : o.top);
  const windowFrom =
    completedAt === undefined
      ? undefined
      : Math.min(o.now, completedAt) - WINDOW_S * SECOND;
  const since = windowFrom === undefined ? 0 : toAppleS(windowFrom);
  const fresh = copySlice(c, {
    afterPk: freshFrom,
    callsSince: 0,
    recentCallIds: "[]",
    seenAt: o.seenAt,
    shareSince: since,
    since: 0,
    throughPk: o.top,
  });
  const lap =
    o.checkpoint.lap ??
    (windowFrom !== undefined && o.checkpoint.stamp !== o.stamp
      ? newLapOf(c, {
          endPk: freshFrom,
          now: o.now,
          seenAt: o.seenAt,
          since,
          stamp: o.stamp,
          windowFrom,
        })
      : undefined);
  const lapped = lap
    ? copySlice(c, {
        afterPk: lap.afterPk,
        callsSince: lap.callsSince,
        recentCallIds: lap.recentCallIds,
        seenAt: lap.seenAt,
        shareSince: lap.since,
        since: lap.since,
        throughPk: lap.endPk,
      })
    : undefined;
  const filled = fillWhatsappDetails(c.whatsapp, c.archive, c.dir, o.seenAt);
  const next = nextCheckpointOf({
    completedAt,
    freshPk: fresh.lastPk,
    lap,
    lapPk: lapped?.lastPk,
    now: o.now,
    stamp: o.stamp,
    stored: o.checkpoint.stamp,
    top: o.top,
  });
  writeJson(o.checkpointPath, next);
  return {
    chatRows: fresh.chatRows + (lapped?.chatRows ?? 0) + filled,
    messages: fresh.messages + (lapped?.messages ?? 0),
  };
}
