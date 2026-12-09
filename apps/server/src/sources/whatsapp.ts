import type { Database } from "bun:sqlite";
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { clock, DAY, SECOND } from "../core/clock";
import { keptOver, readJson, writeJson } from "../core/files";
import { HOME } from "../core/platform";
import { fieldsOf } from "../core/protobuf";
import { openReadOnly, readOnlyKept, readStoreStamp } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  archiveCheckpointPath,
  archiveDb,
  insertAll,
  messageDetailsOf,
  newestArchived,
  openArchive,
  type Row,
  readArchived,
} from "./archived";
import { PHONE_WRITTEN } from "./contacts";
import { type Copied, type Picture, sourceFile } from "./contract";
import { fromAppleS, toAppleS } from "./imessage";
import {
  BRIDGES,
  bridgeDbFile,
  ghostOf,
  ghostPicturesOf,
  localpartOf,
  withBridgeDb,
} from "./matrix-homeserver";
import { isBridgeAdded } from "./matrix-login";
import { copyWhatsappDetails, fillWhatsappDetails } from "./whatsapp-details";
import {
  hasPhoneCallsTable,
  type WhatsappRow,
  whatsappReadSqlOf,
} from "./whatsapp-window";

// The Mac app's own store, opened read-only by its copy into the archive.
export const WHATSAPP = join(
  HOME,
  "Library/Group Containers/group.net.whatsapp.WhatsApp.shared"
);

// WhatsApp from Life's own archive.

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

/** The phone behind each `<lid>@lid` WhatsApp's address book knows (`ContactsV2.sqlite`), as `+<digits>`: none without it. */
const addressBookOf = (dir: string) => join(dir, "ContactsV2.sqlite");
function readAddressBookLidPhones(dir: string) {
  const db = readOnlyKept(addressBookOf(dir));
  return new Map(
    db
      ?.query<{ lid: string; phone: string }, []>(
        "select ZLID as lid, ZPHONENUMBER as phone from ZWAADDRESSBOOKCONTACT where ZLID <> '' and ZPHONENUMBER <> ''"
      )
      .all()
      .map((r) => [r.lid, `+${r.phone.replace(/\D/g, "")}`] as const)
  );
}

/** The phone behind each WhatsApp `<n>@lid` its bridge knows (`whatsmeow_lid_map`), as `+<digits>`: none while the bridge isn't on this Mac. */
const readBridgeLidPhones = (bridges: string) =>
  withBridgeDb(
    "whatsapp",
    (db) =>
      new Map(
        db
          .query<{ lid: string; pn: string }, []>(
            "select lid, pn from whatsmeow_lid_map"
          )
          .all()
          .map((r) => [`${r.lid}@lid`, `+${r.pn}`] as const)
      ),
    bridges
  ) ?? new Map<string, string>();

/**
 * Every key the archive may read a chat under: a 1:1 chat by its phone (`<digits>@s.whatsapp.net`, how a new chat is
 * opened) is also each `@lid` the bridge or the address book maps to that phone, since WhatsApp files a new chat under
 * its `@lid` (#2514). Any other chat is its own key.
 */
export function whatsappChatKeysOf(
  chat: string,
  bridges = BRIDGES,
  whatsapp = WHATSAPP
) {
  const phone = phoneOf(chat);
  if (!phone) {
    return [chat];
  }
  const lids = [...readWhatsappLidPhones(bridges, whatsapp)].flatMap(
    ([lid, p]) => (p === phone ? [lid] : [])
  );
  return [...new Set([chat, ...lids])];
}

const keptLidPhones = keptOver(
  (bridges: string, whatsapp: string) =>
    `${readStoreStamp(addressBookOf(whatsapp))}/${readStoreStamp(bridgeDbFile("whatsapp", bridges))}`,
  (bridges: string, whatsapp: string) =>
    new Map([
      ...readAddressBookLidPhones(whatsapp),
      ...readBridgeLidPhones(bridges),
    ])
);

/**
 * The phone each `@lid` is, from WhatsApp's address book and the bridge (the bridge's word wins): the one map every
 * reader, the copy and `who.ts` take, so a `@lid` is one phone's everywhere (whatsapp-lid-one-phone). Kept until either
 * store moves (`readStoreStamp`); shared, never mutated.
 */
export const readWhatsappLidPhones = (bridges = BRIDGES, whatsapp = WHATSAPP) =>
  keptLidPhones(bridges, whatsapp);

/** The chat a key is read under, the reverse of `whatsappChatKeysOf` over the same `lids`: a `@lid`'s phone JID when its phone is known, else itself. */
export const whatsappChatKeyOf = (key: string, lids: Map<string, string>) => {
  const phone = key.endsWith("@lid") ? lids.get(key) : undefined;
  return phone ? whatsappJidOf(phone) : key;
};

/** A phone's WhatsApp id: `<digits>@s.whatsapp.net`. */
const whatsappJidOf = (phone: string) =>
  `${phone.replace(/\D/g, "")}@s.whatsapp.net`;

/** Whether a chat is a group: a group's id is `…@g.us`. */
export const isWhatsappGroup = (chat: string) => chat.endsWith("@g.us");
/**
 * The phone a `<number>@s.whatsapp.net` id holds (a 1:1 chat's key too); none in a group's id or a `@lid`.
 * ponytail: a `@lid` 1:1 chat has no handle in its key (nor has a bridge's), so its older facts keep their author.
 */
export const phoneOf = (jid: string) =>
  jid.endsWith("@s.whatsapp.net") ? `+${jid.split("@")[0]}` : undefined;

/**
 * The push name a sender set on WhatsApp (`ZWAPROFILEPUSHNAME`): what WhatsApp shows beside "~" for someone in no one's
 * contacts. A phone handle is looked up as its JID and the `@lid`s mapped to it, an `@lid` as itself. Read from the Mac app's
 * own store, read-only, one row; none when it holds none or can't be read.
 */
export function readWhatsappPushName(
  handle: string,
  source = WHATSAPP,
  bridges = BRIDGES
) {
  const file = join(source, "ChatStorage.sqlite");
  if (!existsSync(file)) {
    return;
  }
  // A `@lid` is only itself; a phone is its JID and every `@lid` mapped to it (`readWhatsappLidPhones`).
  const phone = `+${handle.replace(/\D/g, "")}`;
  const ids = handle.endsWith("@lid")
    ? [handle]
    : [
        whatsappJidOf(phone),
        ...[...readWhatsappLidPhones(bridges, source)].flatMap(([lid, p]) =>
          p === phone ? [lid] : []
        ),
      ];
  const db = openReadOnly(file);
  try {
    return (
      db
        .query<{ name: string | null }, [string]>(
          "select ZPUSHNAME as name from ZWAPROFILEPUSHNAME where ZJID in (select value from json_each(?1)) and ZPUSHNAME <> '' limit 1"
        )
        .get(JSON.stringify(ids))?.name ?? undefined
    );
  } catch {
    // An older store without the push name table: no name.
  } finally {
    db.close();
  }
}

/** WhatsApp's own link to a 1:1 chat with a phone, `https://wa.me/<digits>`; none for anything else (a `@lid` holds no phone). */
export const whatsappLinkOf = (handle: string) => {
  const digits = handle.replace(/\D/g, "");
  return PHONE_WRITTEN.test(handle) && digits.length >= 7
    ? `https://wa.me/${digits}`
    : undefined;
};

const PHONE_JID = /@s\.whatsapp\.net$/;
const PERSON_JID = /^\d+@(s\.whatsapp\.net|lid)$/;
/** The id the bridge opens a 1:1 chat by: the chat's own id when it is a person's (a phone's or a `@lid`), none for a group. */
export const whatsappHandleOf = (chat: string) =>
  PERSON_JID.test(chat) ? chat : undefined;

/**
 * A chat's portal in the WhatsApp bridge: its id and room, by the chat's id, a `<phone>@s.whatsapp.net` one through the
 * bridge's own map of phones to WhatsApp's `@lid` ids. None when the bridge never saw the chat.
 */
const portalOf = (db: Database, chat: string) => {
  const portals = db
    .query<{ id: string; room: string }, [string, string]>(
      `select id, mxid as room from portal where mxid is not null
        and id = coalesce((select lid || '@lid' from whatsmeow_lid_map where pn = ?), ?) limit 2`
    )
    .all(chat.replace(PHONE_JID, ""), chat);
  return portals.length === 1 ? portals[0] : undefined;
};

/** A chat's room in the WhatsApp bridge (his send path); none when the bridge isn't on this Mac or never saw the chat. */
export const whatsappRoomOf = (chat: string, bridges = BRIDGES) =>
  withBridgeDb("whatsapp", (db) => portalOf(db, chat)?.room, bridges);

/**
 * The Matrix event of a message id of Life's, `whatsapp:<chat>/<stanza>`: the bridge's one message in that chat's portal
 * whose own id ends `:<stanza>` (it is `<chat>:<sender>:<stanza>`, mautrix-whatsapp's `waid`). None for a `pk:` id (a
 * message with no stanza id), another chat's, or a stanza the bridge holds not once.
 */
export function whatsappEventOf(chat: string, id: string, bridges = BRIDGES) {
  const prefix = `whatsapp:${chat}/`;
  const stanza = id.startsWith(prefix) ? id.slice(prefix.length) : "";
  if (!stanza || stanza.startsWith("pk:")) {
    return;
  }
  return withBridgeDb(
    "whatsapp",
    (db) => {
      const portal = portalOf(db, chat);
      const rows = db
        .query<{ mxid: string }, [string, number, string]>(
          "select mxid from message where room_id = ? and substr(id, -?) = ? limit 2"
        )
        .all(portal?.id ?? "", stanza.length + 1, `:${stanza}`);
      return portal && rows.length === 1 ? rows[0]?.mxid : undefined;
    },
    bridges
  );
}

/** Life's id for a message the bridge sent as Matrix event `event`, as the Mac app's copy will give it; the event when the bridge doesn't say. */
export const whatsappIdOf = (
  chat: string,
  event: string,
  bridges = BRIDGES
) => {
  const id = withBridgeDb(
    "whatsapp",
    (db) =>
      db
        .query<{ id: string }, [string]>(
          "select id from message where mxid = ?"
        )
        .get(event)?.id,
    bridges
  );
  return id ? `whatsapp:${chat}/${id.split(":").at(-1)}` : event;
};

/** The Matrix user a sender is on the WhatsApp bridge, by its user id (`waid.MakeUserID`): a phone's digits, or `lid-<n>`; none for another. */
export function whatsappGhostOf(sender: string) {
  const id = sender.startsWith("+")
    ? sender.slice(1)
    : sender.endsWith("@lid") && `lid-${sender.slice(0, -4)}`;
  return id ? ghostOf("whatsapp", localpartOf(id)) : undefined;
}

/** A sender as Life reads it from a WhatsApp id (`phones` from `readWhatsappLidPhones`): its phone when known, else the id. */
export const senderOf = (phones: Map<string, string>) => (jid: string) =>
  phones.get(jid) ?? phoneOf(jid) ?? jid;

/**
 * The pictures WhatsApp shows: people's as the bridge keeps them, each by Life's sender (a ghost's id, a phone's digits
 * or `lid-<n>`, `whatsappGhostOf`, read back as its WhatsApp id), none while the bridge isn't added; and each group's
 * own (`readWhatsappChatPictures`).
 */
export function readWhatsappPictures(
  whatsapp = WHATSAPP,
  bridges = BRIDGES
): Picture[] {
  const groups = readWhatsappChatPictures(whatsapp);
  if (!isBridgeAdded("whatsapp")) {
    return groups;
  }
  const sender = senderOf(readWhatsappLidPhones(bridges, whatsapp));
  return [
    ...ghostPicturesOf("whatsapp", (id) => [
      sender(id.startsWith("lid-") ? `${id.slice(4)}@lid` : whatsappJidOf(id)),
    ]),
    ...groups,
  ];
}

/**
 * Each group's own picture (a chat picture) as the Mac app keeps it: `ZWAPROFILEPICTUREITEM`'s file for an `@g.us`
 * id (a path under the app's container), by that id, the group's chat key. None without the app's store.
 */
export function readWhatsappChatPictures(whatsapp = WHATSAPP): Picture[] {
  const file = join(whatsapp, "ChatStorage.sqlite");
  if (!existsSync(file)) {
    return [];
  }
  const db = openReadOnly(file);
  try {
    return db
      .query<{ chat: string; path: string }, []>(
        "select ZJID as chat, ZPATH as path from ZWAPROFILEPICTUREITEM where ZJID like '%@g.us' and ZPATH is not null order by Z_PK"
      )
      .all()
      .flatMap((r) => {
        const picture = join(whatsapp, r.path);
        return existsSync(picture)
          ? [{ bytes: readFileSync(picture), chat: r.chat, handles: [] }]
          : [];
      });
  } finally {
    db.close();
  }
}

/** Messages since `since` as events, oldest first. The sender is `+<phone>` when known, else the WhatsApp id. */
function readWhatsappMessages(
  since: Date,
  before: Date | undefined,
  archive: string,
  phones: Map<string, string>
): SourceEvent[] {
  return readArchived<WhatsappRow>("whatsapp", whatsappReadSqlOf, since, {
    archive,
    before,
    // The archive keeps a copy of each file under media/.
    more: (r) => ({
      ...(r.call && { phoneCall: phoneCallOf(r.call) }),
      files:
        r.media || r.name || SENT_AS[r.type]
          ? [
              sourceFile({
                mime: r.media ? Bun.file(r.media).type : SENT_AS[r.type],
                name: r.name,
                path: r.media && join(archive, "media", r.media),
                ref: `whatsapp:${r.chat}/${r.id}`,
              }),
            ]
          : [],
    }),
    sender: senderOf(phones),
  });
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
  const db = openReadOnly(file);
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

/** Live call history adds timing evidence after the archive resolves the messages. */
export function readWhatsapp(
  since: Date,
  before?: Date,
  { archive = ARCHIVE, bridges = BRIDGES, whatsapp = WHATSAPP } = {}
): SourceEvent[] {
  const events = readWhatsappMessages(
    since,
    before,
    archive,
    readWhatsappLidPhones(bridges, whatsapp)
  );
  const calls = Map.groupBy(
    events.flatMap((e) => {
      if (!e.phoneCall) {
        return [];
      }
      e.phoneCall.history = null;
      return [
        {
          call: e.phoneCall,
          chat: e.chat,
          id: e.id.slice(`whatsapp:${e.chat}/`.length),
        },
      ];
    }),
    (entry) => entry.id
  );
  if (calls.size) {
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
  return events;
}

/** One native record per call id. Check uniqueness across history, including duplicates outside an end window. */
function readCallHistory(
  whatsapp: string,
  selection: string[] | { since: Date; through: Date }
) {
  const history = new Map<string, { at: string; seconds: number }>();
  const file = join(whatsapp, "CallHistory.sqlite");
  if (!existsSync(file)) {
    return history;
  }
  let db: Database | undefined;
  try {
    db = openReadOnly(file);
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
  } catch {
    // An unavailable or changed native database leaves timing unverified.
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
  whatsapp = WHATSAPP,
  bridges = BRIDGES
) {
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
         join messages m on m.chat = c.chat where m.type not in (6, 14) and m.at >= ?1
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
      bindings: [JSON.stringify([...history.keys()])],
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
export const newestWhatsapp = () =>
  newestArchived(
    "whatsapp",
    "select at from messages order by at desc limit 1"
  );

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
        mkdirSync(dirname(to), { recursive: true });
        // An APFS clone: no extra disk until WhatsApp deletes its copy.
        copyFileSync(from, to, constants.COPYFILE_FICLONE);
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
