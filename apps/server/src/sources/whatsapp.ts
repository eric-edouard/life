import type { Database } from "bun:sqlite";
import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock } from "../core/clock";
import { HOME } from "../core/platform";
import { fieldsOf } from "../core/protobuf";
import { openReadOnly } from "../core/sqlite";
import { EXPORT_CITATION, type SourceEvent } from "../records/source";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  insertAll,
  newestArchived,
  openArchive,
  phoneMap,
  type Row,
  readArchived,
} from "./archived";
import { PHONE_WRITTEN } from "./contacts";
import { sourceFile } from "./contract";
import { fromAppleS, toAppleS } from "./imessage";
import {
  BRIDGES,
  ghostOf,
  ghostPicturesOf,
  isBridgeAdded,
  localpartOf,
  withBridgeDb,
} from "./matrix";

import { whatsappCopiesDir, whatsappWrittenLine } from "./whatsapp-copy";

// The Mac app's own store, opened read-only by its copy into the archive.
export const WHATSAPP = join(
  HOME,
  "Library/Group Containers/group.net.whatsapp.WhatsApp.shared"
);

// WhatsApp from Life's own archive.

// Type 6 is a group event (JSON, ids), 7 a link (its media is the preview), 8 a document (its text is the file name),
// 14 the "deleted" placeholder, 59 a call (its details in `phone_calls`, the latest copy). Channels and status posts are not conversations.
// The placeholder can have a new stanza ID. Attribute it to a single live identity, preferring its ID or blanked version.
// A rounded export time cannot identify the deleted stanza. Both archive reads use these same targets.
const deletedMessages = (since = false) => `with placeholders as materialized (
    select rowid as placeholder, chat, id, at, fromMe, sender, senderName, seenAt from messages
    where type = 14 ${since ? "and at >= ?1" : ""}
  ), candidates as (
    select d.placeholder, d.seenAt, m.chat, m.id,
      max(case when m.id = d.id then 2
        when m.seenAt = d.seenAt and m.type = 0 and m.text = '' and m.media = '' then 1 else 0 end) as evidence
    -- Visit each affected chat once. SQLite can index the placeholders by time, chat and side.
    from (select distinct chat from placeholders) affected
    cross join messages m on m.chat is affected.chat
    cross join placeholders d on d.chat is m.chat and d.at = m.at and d.fromMe = m.fromMe
      and (m.id = d.id or (m.sender is d.sender or m.sender is null or d.sender is null)
        and (m.senderName is d.senderName or m.senderName is null or d.senderName is null))
    where m.type <> 14 and m.id not glob 'export:*'
    group by d.placeholder, m.chat, m.id
  ), ranked as (
    select *, rank() over (partition by placeholder order by evidence desc) as choice from candidates
  ) select chat, id, seenAt from ranked where choice = 1 group by placeholder having count(*) = 1`;

// Of a message's versions, the latest with a text or a file, else the latest. A store the archive has not opened since
// it learned calls (Life just updated) has no `phone_calls` yet: its calls read with no details until it does.
const sqlOf = (
  db: Database
) => `with gone as materialized (${deletedMessages(true)})
  select m.id, m.chat, m.chatName, m.sender, m.senderName, m.fromMe, m.at, m.type,
    iif(m.type = 8, '', m.text) as text, iif(m.type = 8, m.text, '') as name, iif(m.type = 7, '', m.media) as media,
    exists (select 1 from gone g where g.chat is m.chat and g.id = m.id) as deleted,
    ${
      db.query("select 1 from sqlite_master where name = 'phone_calls'").get()
        ? `iif(m.type = 59, (select c.details from phone_calls c where c.chat is m.chat and c.id = m.id
      order by c.seenAt desc limit 1))`
        : "null"
    } as call
  from messages m
  where m.at >= ?1 and m.type not in (6, 14)
    and m.chat not like '%@newsletter' and m.chat not like '%@broadcast'
    and m.rowid = (select x.rowid from messages x
      where x.chat is m.chat and x.id = m.id and x.type not in (6, 14)
      order by x.text <> '' or x.media <> '' desc, x.seenAt desc, x.rowid desc limit 1)`;

/** What WhatsApp sends a photo, video, voice note and GIF as: their type even when the file was never downloaded. */
const SENT_AS: Record<number, string> = {
  1: "image/jpeg",
  2: "video/mp4",
  3: "audio/ogg",
  11: "video/mp4",
};

const CALL = 59;
const bytesOf = (f: number | Uint8Array | undefined) =>
  f instanceof Uint8Array ? f : new Uint8Array();

/**
 * A call's details as WhatsApp keeps them (a protobuf, checked against its call log on 5 Nov 2026): at 87.1, its
 * length in seconds (3; 0 when not picked up) and whether it was a video call (1).
 */
export function phoneCallOf(details: Uint8Array) {
  const call = fieldsOf(
    bytesOf(fieldsOf(bytesOf(fieldsOf(details).get(87))).get(1))
  );
  const seconds = call.get(3);
  return {
    seconds: typeof seconds === "number" ? seconds : 0,
    video: call.get(1) === 1,
  };
}

/** WhatsApp senders are `<lid>@lid` now; the address book knows the phone behind each. */
const phonesOfLids = (dir: string) =>
  phoneMap(
    join(dir, "ContactsV2.sqlite"),
    "select ZLID as key, ZPHONENUMBER as phone from ZWAADDRESSBOOKCONTACT where ZLID <> '' and ZPHONENUMBER <> ''"
  );

/** The phone behind each WhatsApp `<n>@lid` its bridge knows (`whatsmeow_lid_map`), as `+<digits>`: none while the bridge isn't on this Mac. */
export const readLidPhones = (bridges = BRIDGES) =>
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

/** Whether a chat is a group: a group's id is `…@g.us`. */
export const isWhatsappGroup = (chat: string) => chat.endsWith("@g.us");
/**
 * The phone a `<number>@s.whatsapp.net` id holds (a 1:1 chat's key too); none in a group's id or a `@lid`.
 * ponytail: a `@lid` 1:1 chat has no handle in its key (nor has a bridge's), so its older facts keep their author.
 */
export const phoneOf = (jid: string) =>
  jid.endsWith("@s.whatsapp.net") ? `+${jid.split("@")[0]}` : undefined;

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

/** A sender as Life reads it from a WhatsApp id (`phones` from `phonesOfLids`): its phone when known, else the id. */
const senderOf = (phones: Map<string, string>) => (jid: string) =>
  phones.get(jid) ?? phoneOf(jid) ?? jid;

/**
 * The pictures WhatsApp people show, as the bridge keeps them, each by Life's sender: a ghost's id (a phone's digits
 * or `lid-<n>`, `whatsappGhostOf`) read back as its WhatsApp id. None while the bridge isn't added.
 */
export function readWhatsappPictures(whatsapp = WHATSAPP) {
  if (!isBridgeAdded("whatsapp")) {
    return [];
  }
  const sender = senderOf(phonesOfLids(whatsapp));
  return ghostPicturesOf("whatsapp", (id) => [
    sender(
      id.startsWith("lid-") ? `${id.slice(4)}@lid` : `${id}@s.whatsapp.net`
    ),
  ]);
}

/** The phone behind a phone JID or a number written on an export. Group JIDs and display names carry no phone. */
export function whatsappPhoneDigits(name?: string | null) {
  const phone = name && (phoneOf(name) ?? name);
  return phone && PHONE_WRITTEN.test(phone)
    ? phone.replace(/\D/g, "")
    : undefined;
}

type WhatsappAuthor = Pick<Row, "sender"> & {
  fromMe: boolean | number;
  senderName: string | null;
};

/** Compare an export author with the live row. An opaque handle gives no evidence either way. */
export function whatsappSenderMatch(line: WhatsappAuthor, row: WhatsappAuthor) {
  if (line.fromMe) {
    return true;
  }
  const name = line.senderName?.trim().toLowerCase();
  const phone = whatsappPhoneDigits(line.sender);
  const other = whatsappPhoneDigits(row.sender);
  if (phone && other) {
    return phone === other;
  }
  if (row.senderName && name) {
    return name === row.senderName.trim().toLowerCase();
  }
  return row.sender && name === row.sender.trim().toLowerCase()
    ? true
    : undefined;
}

export const whatsappSecondOf = (ms: number) => Math.floor(ms / 1000);
export const WHATSAPP_OMISSION =
  /^(?:<media omitted>|(?:image|video|audio|sticker|document|gif|contact card|media) omitted)$/i;

type WhatsappRow = Row & {
  call: Uint8Array | null;
  media: string;
  name: string;
  senderName: string | null;
  type: number;
};

type Occurrence = Pick<Row, "at" | "chat" | "fromMe" | "sender" | "text"> & {
  id: string;
  rowid: number;
  senderName: string | null;
};

/** One speaker's numbered repetitions consume later stanzas in source order. Different tied seconds cannot identify a spare stanza. */
function* lateStanzasOf(
  olds: Occurrence[],
  remaining: Set<Occurrence>,
  second: string | undefined
) {
  const first = olds[0] as Occurrence;
  const later = [...remaining].filter(
    (r) =>
      r.rowid > first.rowid &&
      (!second || r.at.startsWith(second)) &&
      (whatsappSenderMatch(first, r) ?? !!whatsappHandleOf(r.chat))
  );
  // A stanza can only cover lines already archived when it arrived. Within that set, the source orders repetitions.
  let written = 0;
  const batches = Map.groupBy(later, (stanza) => {
    while (
      written < olds.length &&
      (olds[written] as Occurrence).rowid < stanza.rowid
    ) {
      written += 1;
    }
    return written;
  });
  let next = 0;
  for (const [count, stanzas] of batches) {
    const slots = count - next;
    if (
      !second &&
      stanzas.length > slots &&
      new Set(stanzas.map((r) => r.at.slice(0, 19))).size > 1
    ) {
      next = count;
      continue;
    }
    for (const stanza of stanzas
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, slots)) {
      yield [olds[next] as Occurrence, stanza] as const;
      next += 1;
    }
  }
}

/** An export and a later live stanza can describe one occurrence. Decide over complete minutes, using first versions. */
export function readWhatsappLinks(
  db: Database,
  since: Date,
  before: Date | undefined,
  lineOf: (
    copy: string,
    index: number
  ) => { minuteOnly: boolean; text: string; senderName: string } | undefined
) {
  const links = new Map<string, string>();
  // The archive's unique index can rule this out without reading message bodies.
  if (
    !db
      .query(
        "select 1 from messages where id glob 'export:*' and chat not glob 'export:*' limit 1"
      )
      .get()
  ) {
    return links;
  }
  const start = Temporal.Instant.fromEpochMilliseconds(since.getTime())
    .round({ roundingMode: "floor", smallestUnit: "minute" })
    .toString({ fractionalSecondDigits: 3 });
  const end =
    before &&
    Temporal.Instant.fromEpochMilliseconds(before.getTime())
      .round({ roundingMode: "ceil", smallestUnit: "minute" })
      .toString({ fractionalSecondDigits: 3 });
  const rows = db
    .query<Occurrence, [string, string | null]>(`
    select rowid, chat, id, at, fromMe, sender, senderName, text from messages m
    where m.at >= ?1 and (?2 is null or m.at < ?2) and m.type = 0 and m.text <> '' and m.chat is not null
      and (chat, substr(at, 1, 16), fromMe, text) in (
        select chat, substr(at, 1, 16), fromMe, text from messages
        where id glob 'export:*' and type = 0 and at >= ?1 and (?2 is null or at < ?2))
      and m.rowid = (select min(v.rowid) from messages v where v.chat = m.chat and v.id = m.id and v.type not in (6, 14))
    order by m.rowid`)
    .all(start, end ?? null);

  for (const group of Map.groupBy(rows, (r) =>
    JSON.stringify([r.chat, r.fromMe, r.text, r.at.slice(0, 16)])
  ).values()) {
    const live = group.filter((r) => !r.id.startsWith("export:"));
    if (!live.length || WHATSAPP_OMISSION.test(live[0]?.text ?? "")) {
      continue;
    }
    const exports = group.filter((r) => r.id.startsWith("export:"));
    const remaining = new Set(live);
    const precision = (e: Occurrence) => {
      if (e.at.endsWith(":00.000Z")) {
        const [id, , number] = e.id.slice(7).split("/");
        const line = id ? lineOf(id, Number(number) - 1) : undefined;
        if (
          line?.minuteOnly &&
          line.text === e.text &&
          line.senderName === e.senderName
        ) {
          return;
        }
      }
      return e.at.slice(0, 19);
    };
    const bySecond = Map.groupBy(exports, precision);
    // Give written seconds their own stanzas before a rounded line can claim one.
    for (const second of [
      ...Array.from(bySecond.keys()).filter((s) => s !== undefined),
      undefined,
    ]) {
      const authors = Map.groupBy(bySecond.get(second) ?? [], (e) =>
        e.fromMe ? "me" : JSON.stringify([e.senderName, e.sender])
      );
      for (const olds of authors.values()) {
        for (const [old, stanza] of lateStanzasOf(olds, remaining, second)) {
          links.set(
            archivedMessageId("whatsapp", old.chat, old.id),
            archivedMessageId("whatsapp", stanza.chat, stanza.id)
          );
          remaining.delete(stanza);
        }
      }
    }
  }
  return links;
}

/** Messages since `since` as events, oldest first. The sender is `+<phone>` when known, else the WhatsApp id. */
export function readWhatsapp(
  since: Date,
  archive = ARCHIVE,
  whatsapp = WHATSAPP,
  before?: Date,
  copies = whatsappCopiesDir()
): SourceEvent[] {
  const db = openReadOnly(archiveDb("whatsapp", archive));
  try {
    return db.transaction(() => {
      const links = readWhatsappLinks(
        db,
        since,
        before,
        whatsappWrittenLine(copies)
      );
      const citations = new Map([...links].map(([old, live]) => [live, old]));
      return readArchived<WhatsappRow>(
        "whatsapp",
        sqlOf,
        since,
        db,
        senderOf(phonesOfLids(whatsapp)),
        (r) => ({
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
        before
      )
        .filter((e) => !links.has(e.id))
        .map((e) => {
          const citation = citations.get(e.id);
          return citation ? { ...e, [EXPORT_CITATION]: citation } : e;
        });
    })();
  } finally {
    db.close();
  }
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
/** The WhatsApp archive in `dir`, its tables and its `deleted` view made: what `copyWhatsapp` and an export's import write. */
export const openWhatsapp = (dir: string) =>
  openArchive(
    dir,
    "whatsapp",
    `create table if not exists messages (
    id text not null, chat text, chatName text, sender text, senderName text, fromMe integer,
    at text not null, type integer not null, text text not null, media text not null, seenAt text not null,
    unique (chat, id, type, text, media));
  drop view if exists deleted;
  create view deleted as
    with gone as (${deletedMessages()})
    select m.*, d.seenAt as deletedSeenAt from messages m
      join gone d on d.chat is m.chat and d.id = m.id
     where m.type <> 14 and (m.text <> '' or m.media <> '');
  -- A call's details, one row per version seen: its length lands only once it ends.
  create table if not exists phone_calls (chat text, id text not null, details blob not null, seenAt text not null,
    unique (chat, id, details))`
  );

/** Copies new and changed messages (and their media) into the archive. Returns how many versions were new. */
export function copyWhatsapp(
  source = WHATSAPP,
  dir = ARCHIVE,
  now = clock().getTime(),
  isFull = false
): number {
  const archive = openWhatsapp(dir);
  const whatsapp = openReadOnly(join(source, "ChatStorage.sqlite"));
  try {
    const empty = !archive.query("select 1 from messages limit 1").get();
    // The first run and an explicit full copy keep all history; routine passes only need the last week.
    const since = isFull || empty ? 0 : toAppleS(now) - WINDOW_S;
    const rows = whatsapp
      .query<StoreRow, [number]>(
        `select coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, m.ZMESSAGETYPE as type, m.ZISFROMME as fromMe,
                m.ZMESSAGEDATE as at, coalesce(m.ZTEXT, '') as text, coalesce(i.ZMEDIALOCALPATH, '') as media,
                s.ZCONTACTJID as chat, s.ZPARTNERNAME as chatName,
                coalesce(g.ZMEMBERJID, m.ZFROMJID) as sender, g.ZCONTACTNAME as senderName
           from ZWAMESSAGE m
           left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
           left join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
           left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
          where m.ZMESSAGEDATE > ?`
      )
      .all(since);
    const phones = phonesOfLids(
      existsSync(join(source, "ContactsV2.sqlite")) ? source : WHATSAPP
    );
    const seenAt = new Date(now).toISOString();
    // Every call WhatsApp still holds on the table's first copy (its chats keep them for years), later the window.
    const callsSince =
      !isFull && archive.query("select 1 from phone_calls limit 1").get()
        ? toAppleS(now) - WINDOW_S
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
          [number, number]
        >(
          `select coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, s.ZCONTACTJID as chat, i.ZMETADATA as details
             from ZWAMESSAGE m
             join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
             left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
            where m.ZMESSAGETYPE = ? and m.ZMESSAGEDATE > ? and i.ZMETADATA is not null`
        )
        .all(CALL, callsSince)
        .map((c) => [c.chat, c.id, c.details, seenAt])
    );
    const added = insertAll(
      archive,
      // Match the existing unique keys with null-safe chats: SQLite's unique constraint allows repeated nulls.
      `with incoming (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
         as (values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?))
       insert or ignore into messages select * from incoming
       where not exists (select 1 from messages m where m.chat is incoming.chat
         and ${isFull ? "(m.id = incoming.id or (incoming.type = 14 and m.at = incoming.at and m.fromMe = incoming.fromMe and m.seenAt <> incoming.seenAt))" : "m.id = incoming.id and m.type = incoming.type and m.text = incoming.text and m.media = incoming.media"})`,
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
        ...[r.type, r.text, r.media, seenAt],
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
    return added;
  } finally {
    whatsapp.close();
    archive.close();
  }
}
