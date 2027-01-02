import type { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

import { clock } from "../../core/clock";
import { cloneFileAtomically } from "../../core/files";
import { pathInside } from "../../core/path-inside";
import type { StoreShape } from "../../core/sqlite";
import type { WhatsappArchive } from "../archive/archive-store";
import { withWhatsappArchive } from "../archive/archive-store";
import { fromAppleS, toAppleS } from "../shared/normalize";
import { copyWhatsappDetails } from "./whatsapp-details";
import { whatsappChatKeyOf } from "./whatsapp-lids";

// WhatsApp Desktop history copier: copies missing pre-link messages, calls, details, and media from ChatStorage.sqlite
// on an explicit history import request (`whatsapp-history.ts`). Live capture runs through the bridge (`whatsapp-bridge-copy.ts`).

const CALL = 59;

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

interface SliceContext {
  archive: WhatsappArchive;
  before: number;
  dir: string;
  phones: Map<string, string>;
  slice: number;
  source: string;
  whatsapp: Database;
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

/**
 * Copies one bounded history slice: missing messages (and media), calls, and details over `Z_PK` in
 * (`afterPk`, `throughPk`]. `lastPk` is where the next slice starts, none once this one reached `throughPk`.
 */
function copySlice(
  c: SliceContext,
  s: { afterPk: number; seenAt: string; throughPk: number }
) {
  const page = c.whatsapp
    .query<StoreRow, [number, number, number, number]>(
      `select m.Z_PK as pk, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type, m.ZISFROMME as fromMe,
              m.ZMESSAGEDATE as at, coalesce(m.ZTEXT, '') as text, coalesce(i.ZMEDIALOCALPATH, '') as media,
              s.ZCONTACTJID as chat, s.ZPARTNERNAME as chatName,
              coalesce(g.ZMEMBERJID, m.ZFROMJID) as sender, g.ZCONTACTNAME as senderName
         from ZWAMESSAGE m
         left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
         left join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
         left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
        where m.ZMESSAGEDATE > 0 and m.Z_PK > ?1 and m.Z_PK <= ?2 and m.ZMESSAGEDATE < ?4
        order by m.Z_PK limit ?3`
    )
    .all(s.afterPk, s.throughPk, c.slice, c.before);
  const isOpen = page.length === c.slice;
  const throughPk = isOpen ? (page.at(-1)?.pk ?? s.throughPk) : s.throughPk;
  const rows = missingHistory(c, page);
  for (const { media } of rows) {
    const from = join(c.source, "Message", media);
    const to = join(c.dir, "media", media);
    if (media && !existsSync(to) && existsSync(from)) {
      // Atomic APFS clone: temp sibling then rename so a crash never leaves a partial file.
      cloneFileAtomically(from, to);
    }
  }
  const { chatRows, messages } = c.archive.transaction(() => {
    const appended = c.archive.appendMessages(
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
        shared: 0,
        text: r.text,
        type: r.type,
      })),
      true
    );
    c.archive.appendCalls(
      c.whatsapp
        .query<
          { chat: string | null; details: Uint8Array; id: string },
          [number, number, number, number]
        >(
          `select coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, s.ZCONTACTJID as chat, i.ZMETADATA as details
           from ZWAMESSAGE m
           join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
           left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
          where m.ZMESSAGETYPE = ?1 and m.ZMESSAGEDATE > 0
            and i.ZMETADATA is not null and m.Z_PK > ?2 and m.Z_PK <= ?3 and m.ZMESSAGEDATE < ?4
          order by m.Z_PK`
        )
        .all(CALL, s.afterPk, throughPk, c.before)
        .map((call) => ({ ...call, seenAt: s.seenAt })),
      true
    );
    const details = copyWhatsappDetails(
      c.whatsapp,
      c.archive,
      { afterPk: s.afterPk, before: c.before, since: 0, throughPk },
      s.seenAt,
      new Map(rows.map((r) => [JSON.stringify([r.chat, r.id]), r.media]))
    );
    return { chatRows: details, messages: appended };
  });
  return {
    chatRows,
    lastPk: isOpen ? throughPk : undefined,
    messages,
  };
}

/** One requested slice. Freeze the last key on the first pass, independently of live capture. */
export function copyWhatsappHistorySlice(
  c: Omit<SliceContext, "archive" | "before">,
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
      { ...c, archive, before: toAppleS(range.before) },
      {
        afterPk: range.afterPk,
        seenAt: clock().toISOString(),
        throughPk: top,
      }
    );
    return { ...copied, top };
  });
}
