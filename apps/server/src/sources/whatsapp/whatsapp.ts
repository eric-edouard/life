import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { DAY, SECOND } from "../../core/clock";
import { hasFullDiskAccessFor } from "../../core/file-access";
import { digitsOf } from "../../core/phone-digits";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore, StoreShapeError } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import type { Row } from "../archive/archived";
import {
  ARCHIVE,
  archiveDb,
  newestArchived,
  openArchiveReadOnly,
  readArchived,
  readArchivedMessageAt,
} from "../archive/archived";
import { fieldsOf } from "../formats/protobuf";
import { BRIDGES } from "../matrix/matrix-homeserver";
import type { Newest } from "../shared/contract";
import {
  fromAppleS,
  idPartsOf,
  sourceFile,
  toAppleS,
} from "../shared/normalize";
import {
  readWhatsappLidPhones,
  senderOf,
  whatsappJidOf,
} from "./whatsapp-lids";
import {
  parseWhatsappReactionId,
  readWhatsappReactions,
  whatsappReactionIdOf,
} from "./whatsapp-reactions";
import type { WhatsappRow } from "./whatsapp-window";
import { hasPhoneCallsTable, whatsappReadSqlOf } from "./whatsapp-window";

// WhatsApp archive reader: messages, calls (protobuf + CallHistory timing), reactions, push names, and newest.

export const WHATSAPP_PUSH_NAME_SHAPE: StoreShape = {
  ZWAPROFILEPUSHNAME: ["ZJID", "ZPUSHNAME"],
};
export const WHATSAPP_CALL_HISTORY_SHAPE: StoreShape = {
  ZWACDCALLEVENT: ["ZCALLIDSTRING", "ZDATE", "ZDURATION"],
};

/** What WhatsApp sends a photo, video, voice note and GIF as: their type even when the file was never downloaded. */
export const SENT_AS: Record<number, string> = {
  1: "image/jpeg",
  2: "video/mp4",
  3: "audio/ogg",
  11: "video/mp4",
};

const CALL = 59;
const ANSWERED_ELSEWHERE = 4;

/**
 * A call's details as WhatsApp keeps them (a protobuf, checked against its call log on 5 Nov 2026): at 87.1, its
 * length in seconds (3; 0 when not picked up here) and whether it was a video call (1). Its state (2) is 4 when he
 * picked it up on another device (checked against the voice store on 5 Dec 2026): this Mac never learns its length.
 */
export function phoneCallOf(details: Uint8Array): {
  answeredElsewhere?: true;
  seconds?: number;
  video: boolean;
} {
  const outer = fieldsOf(details).get(87);
  const inner =
    outer instanceof Uint8Array ? fieldsOf(outer).get(1) : undefined;
  if (!(inner instanceof Uint8Array)) {
    return { video: false };
  }
  const call = fieldsOf(inner);
  const seconds = call.get(3);
  return {
    ...(call.get(2) === ANSWERED_ELSEWHERE && { answeredElsewhere: true }),
    seconds: typeof seconds === "number" ? seconds : 0,
    video: call.get(1) === 1,
  };
}

/** Whether a chat is a group: a group's id is `…@g.us`. */
export const isWhatsappGroup = (chat: string) => chat.endsWith("@g.us");
/**
 * The push name a sender set on WhatsApp (`ZWAPROFILEPUSHNAME`): what WhatsApp shows beside "~" for someone in no one's
 * contacts. A phone handle is looked up as its JID and the `@lid`s mapped to it, an `@lid` as itself. Read from the Mac app's
 * own store, read-only, one row; none when it holds none or can't be read.
 */
export function readWhatsappPushName(
  handle: string,
  source?: string,
  bridges = BRIDGES
): string | undefined {
  if (source === undefined) return undefined;
  const file = join(source, "ChatStorage.sqlite");
  if (!existsSync(file)) {
    return undefined;
  }
  // A `@lid` is only itself; a phone is its JID and every `@lid` mapped to it (`readWhatsappLidPhones`).
  const phone = `+${digitsOf(handle)}`;
  const ids = handle.endsWith("@lid")
    ? [handle]
    : [
        whatsappJidOf(phone),
        ...[...readWhatsappLidPhones(bridges, source)].flatMap(([lid, p]) =>
          p === phone ? [lid] : []
        ),
      ];
  try {
    using db = openNativeStore(
      file,
      "whatsapp-push-names",
      WHATSAPP_PUSH_NAME_SHAPE
    );
    return (
      db
        .query<{ name: string | null }, [string]>(
          "select ZPUSHNAME as name from ZWAPROFILEPUSHNAME where ZJID in (select value from json_each(?1)) and ZPUSHNAME <> '' limit 1"
        )
        .get(JSON.stringify(ids))?.name ?? undefined
    );
  } catch {
    // An older store without the push name table: no name.
  }
  return undefined;
}

const whatsappChatBindingsOf = (
  chats: readonly string[] | undefined,
  before: Date | undefined
): string[] => {
  if (chats === undefined) {
    return before === undefined ? [] : [before.toISOString()];
  }
  const encoded = JSON.stringify(chats);
  return before === undefined ? [encoded] : [encoded, before.toISOString()];
};

/** Messages since `since` as events, oldest first. The sender is `+<phone>` when known, else the WhatsApp id. */
function readWhatsappMessages(
  since: Date,
  before: Date | undefined,
  o: {
    archive: string;
    chats?: readonly string[];
    phones: Map<string, string>;
  }
): SourceEvent[] {
  return readArchived<WhatsappRow>(
    "whatsapp",
    (db) =>
      whatsappReadSqlOf(db, {
        hasBefore: before !== undefined,
        hasChats: o.chats !== undefined,
      }),
    since,
    {
      archive: o.archive,
      before,
      bindings: whatsappChatBindingsOf(o.chats, before),
      // The archive keeps a copy of each file under media/.
      more: (r) => ({
        ...(r.call && { phoneCall: phoneCallOf(r.call) }),
        files:
          r.media || r.name || SENT_AS[r.type] !== undefined
            ? [
                sourceFile({
                  mime: r.media ? Bun.file(r.media).type : SENT_AS[r.type],
                  name: r.name,
                  path: r.media && join(o.archive, "media", r.media),
                  ref: `whatsapp:${r.chat}/${r.id}`,
                }),
              ]
            : [],
      }),
      sender: senderOf(o.phones),
    }
  );
}

/** SQL selecting call ids that appear in exactly one non-null chat across type-59 messages and `phone_calls`. */
const uniqueCallChatsSql = (hasCalls: boolean, idsParam: string) =>
  hasCalls
    ? `select id, min(chat) as chat from (
         select chat, id from messages where type = 59 and id in (select value from json_each(${idsParam}))
         union all
         select chat, id from phone_calls where id in (select value from json_each(${idsParam}))
       ) group by id having min(chat) = max(chat) and count(chat) = count(*)`
    : `select id, min(chat) as chat from messages
       where type = 59 and id in (select value from json_each(${idsParam}))
       group by id having min(chat) = max(chat) and count(chat) = count(*)`;

/** Archived call ids that appear in exactly one non-null chat across all type-59 messages and `phone_calls` rows. */
function uniqueCallChatsOf(archive: string, ids: string[]) {
  const unique = new Map<string, string>();
  if (!ids.length) {
    return unique;
  }
  const file = archiveDb("whatsapp", archive);
  if (!existsSync(file)) {
    return unique;
  }
  const db = openArchiveReadOnly("whatsapp", archive);
  try {
    const query = uniqueCallChatsSql(hasPhoneCallsTable(db), "?1");
    for (const row of db
      .query<{ chat: string; id: string }, [string]>(query)
      .all(JSON.stringify(ids))) {
      unique.set(row.id, row.chat);
    }
  } finally {
    db.close();
  }
  return unique;
}

// ponytail: native receipts have no index by reaction time; cap target lookback until the store exposes one.
const REACTION_LOOKBACK = 30 * DAY;

/** Live call history adds timing evidence after the archive resolves the messages. */
export function readWhatsapp(
  since: Date,
  before?: Date,
  {
    archive = ARCHIVE,
    bridges = BRIDGES,
    chats,
    whatsapp,
  }: {
    archive?: string;
    bridges?: string;
    chats?: readonly string[];
    whatsapp?: string;
  } = {}
): SourceEvent[] {
  if (chats !== undefined && chats.length === 0) {
    return [];
  }
  const phones = readWhatsappLidPhones(bridges, whatsapp);
  const events = readWhatsappMessages(since, before, {
    archive,
    chats,
    phones,
  });
  const calls = Map.groupBy(
    events.flatMap((e) => {
      const id = idPartsOf("whatsapp", e.id)?.key;
      if (!(e.phoneCall && id !== undefined && id !== "")) {
        return [];
      }
      e.phoneCall.history = null;
      return [
        {
          call: e.phoneCall,
          chat: e.chat,
          id,
        },
      ];
    }),
    (entry) => entry.id
  );
  if (whatsapp !== undefined && calls.size > 0) {
    const ids = [...calls.keys()];
    const uniqueChats = uniqueCallChatsOf(archive, ids);
    for (const [id, history] of readCallHistory(whatsapp, ids)) {
      const entries = calls.get(id);
      if (
        entries?.length === 1 &&
        entries[0] &&
        uniqueChats.get(id) === entries[0].chat
      ) {
        entries[0].call.history = history;
      }
    }
  }
  const sender = senderOf(phones);
  const reactions: SourceEvent[] = readWhatsappReactions(
    whatsapp,
    {
      before,
      ...(chats === undefined ? {} : { chats }),
      since:
        whatsapp !== undefined
          ? new Date(since.getTime() - REACTION_LOOKBACK)
          : since,
    },
    { archive, bridges }
  ).flatMap((target) =>
    target.reactions
      .filter(
        (r) =>
          (whatsapp === undefined ||
            Date.parse(r.at) - Date.parse(target.at) <= REACTION_LOOKBACK) &&
          Date.parse(r.at) >= since.getTime() &&
          (!before || Date.parse(r.at) < before.getTime())
      )
      .map((r) => ({
        at: r.at,
        chat: target.chat,
        fromMe: r.fromMe,
        id: whatsappReactionIdOf(target.chat, target.onId, r),
        isReaction: true,
        reaction: {
          key: r.key,
          onId: `whatsapp:${target.chat}/${target.onId}`,
          onSender:
            target.onSender !== undefined && target.onSender !== ""
              ? sender(target.onSender)
              : undefined,
          onText: target.onText,
        },
        sender: r.fromMe ? "me" : sender(r.sender),
        source: "whatsapp",
        text: "",
      }))
  );
  return [...events, ...reactions].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at)
  );
}

/** One native record per call id. Check uniqueness across history, including duplicates outside an end window. */
export function readCallHistory(
  whatsapp: string,
  selection: string[] | { since: Date; through: Date }
) {
  const history = new Map<string, { at: string; seconds: number }>();
  const file = join(whatsapp, "CallHistory.sqlite");
  if (!(hasFullDiskAccessFor(file) && existsSync(file))) {
    return history;
  }
  let db: Database | undefined;
  try {
    db = openNativeStore(
      file,
      "whatsapp-call-history",
      WHATSAPP_CALL_HISTORY_SHAPE
    );
    // The exact shared end can precede the native end by less than a second (callSpanOf).
    // Each source clock is converted to millisecond precision before the final host check.
    const byId = Array.isArray(selection);
    const ids = byId
      ? "select value from json_each(?)"
      : // A call with no length here (missed, or picked up on another device) ends, as far as this Mac knows, as it rings.
        `select ZCALLIDSTRING from ZWACDCALLEVENT where ZDURATION >= 0
         and ZDATE + ZDURATION between ? and ?`;
    const bounds = byId
      ? [JSON.stringify(selection)]
      : [
          toAppleS(selection.since.getTime() - 1),
          toAppleS(selection.through.getTime() + SECOND + 1),
        ];
    for (const { id, date, seconds } of db
      .query<
        { id: string; date: number; seconds: number },
        (string | number)[]
      >(
        `select ZCALLIDSTRING id, ZDATE date, ZDURATION seconds from ZWACDCALLEVENT
         where ZCALLIDSTRING in (${ids}) group by ZCALLIDSTRING having count(*) = 1`
      )
      .all(...bounds)) {
      const at = fromAppleS(date);
      if (
        typeof id === "string" &&
        id &&
        Number.isFinite(date) &&
        Number.isFinite(at.getTime()) &&
        Number.isFinite(seconds) &&
        seconds >= 0
      ) {
        history.set(id, { at: at.toISOString(), seconds });
      }
    }
  } catch (error) {
    if (error instanceof StoreShapeError) {
      throw error;
    }
    // An unavailable native database leaves timing unverified.
  } finally {
    db?.close();
  }
  return history;
}

/** Native hangups identify calls in the archive. Only recent rows in those chats supply participant context. */
export function readEndedWhatsappCalls(
  since: Date,
  through: Date,
  archive = ARCHIVE,
  whatsapp?: string,
  bridges = BRIDGES
) {
  if (whatsapp === undefined) return [];
  const history = readCallHistory(whatsapp, { since, through });
  if (!history.size) {
    return [];
  }
  // phone_calls has versions and keys on (chat, id); a native id shared by two archived chats is ambiguous.
  // Read the call itself by that key regardless of age. Context carries identities only, never message bodies.
  const identity = "m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type";
  return readArchived<
    Row & {
      call: Uint8Array | null;
      id: string;
      type: number;
    }
  >(
    "whatsapp",
    (db) => {
      const hasCalls = hasPhoneCallsTable(db);
      return `with candidates as materialized (
         ${uniqueCallChatsSql(hasCalls, "?2")}
       ), rows as (
         select ${identity}, 1 as candidate
         from candidates c join messages m on m.rowid = (
           select x.rowid from messages x where x.chat = c.chat and x.id = c.id and x.type = 59
           order by x.seenAt desc, x.rowid desc limit 1)
         union all
         select ${identity}, 0 as candidate from (select distinct chat from candidates) c
         join messages m on m.chat = c.chat where m.type not in (6, 14) and m.at >= ?1 and m.at < ?3
           and not exists (select 1 from candidates call where call.chat = m.chat and call.id = m.id)
       )
       select distinct id, chat, chatName, sender, fromMe, at, type, '' as text, 0 as deleted,
         ${
           hasCalls
             ? "case when r.candidate = 1 then (select details from phone_calls d where d.chat = r.chat and d.id = r.id order by seenAt desc, rowid desc limit 1) end"
             : "null"
         } as call
       from rows r
       where chat not like '%@newsletter' and chat not like '%@broadcast'`;
    },
    new Date(since.getTime() - DAY),
    {
      archive,
      before: new Date(through.getTime() + 1),
      bindings: [
        JSON.stringify([...history.keys()]),
        new Date(through.getTime() + 1).toISOString(),
      ],
      more: (r) => ({
        files: [],
        ...(r.type === CALL && {
          phoneCall: {
            ...(r.call ? phoneCallOf(r.call) : { video: false }),
            history: history.get(r.id) ?? null,
          },
        }),
      }),
      sender: senderOf(readWhatsappLidPhones(bridges, whatsapp)),
    }
  );
}

/** The newest message the archive holds, and when it last copied one (the status snapshot). */
export const newestWhatsapp = (dir = ARCHIVE): Newest =>
  newestArchived("whatsapp", "select max(at) as at from messages", dir);

/** An archived message's versions, or an encoded reaction's instant through its archived target. */
export function readWhatsappMessageAt(id: string, archive = ARCHIVE) {
  const reaction = parseWhatsappReactionId(id);
  if (!reaction) {
    return readArchivedMessageAt("whatsapp", id, archive);
  }
  return readArchivedMessageAt(
    "whatsapp",
    `whatsapp:${reaction.chat}/${reaction.onId}`,
    archive
  )
    ? { first: reaction.at, last: reaction.at }
    : undefined;
}
