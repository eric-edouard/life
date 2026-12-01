import type { Database, SQLQueryBindings } from "bun:sqlite";
import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock, DAY, HOUR } from "../core/clock";
import { log } from "../core/log";
import { APP_DATA } from "../core/platform";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  EXPORT_ROW,
  incomingArchived,
  insertAll,
  LATEST_VERSIONS,
  matrixArchive,
  newestArchived,
  openArchive,
  type Row,
  readArchived,
  readArchivedMessageAt,
} from "./archived";

import { CALL_CONTEXT, earlierCallNotices, withCalls } from "./bridge-calls";
import { type Descriptor, isWithin, sourceFile } from "./contract";
import {
  BRIDGES,
  configOf,
  ghostOf,
  ghostPicturesOf,
  isBridgeAdded,
  isBridgeLinked,
  localpartOf,
  loginIdsOf,
  matrixSend,
  mediaOf,
  OWNER,
  readHomeserverRooms,
  SERVER,
  SYNAPSE,
  userOn,
  withBridgeDb,
} from "./matrix";
import type { CallNotice, Network } from "./networks";

// A network bridged on his local homeserver (LINE, Instagram, Messenger: docs/use/bridges.md), read from Life's own archive. The
// homeserver keeps every event, a deleted message's text included (`redaction_retention_period: null`): the buffer the
// archive copies from each pass, so a message deleted before a copy, or while Life is down, is still copied.

/**
 * A network's archive: the Matrix-shaped versions table, how far the homeserver's events were copied (`copied`), and
 * each time the bridge took over from an earlier copy (`cutover`, appended: the import of 30 Oct 2026, a switch from
 * Beeper): what the bridge backfilled from before a cutover is never read (`asReadOf`), the history there is the
 * earlier copy's. One copier at a time (`copierOf`): the bridge, or Beeper from the newest message the bridge copied on
 * (`copyBeeper`), so each time is read from one of them.
 */
export const openBridged = (name: string, dir: string) =>
  openArchive(
    dir,
    name,
    `${matrixArchive("")};
  create table if not exists copied (stream integer not null);
  create table if not exists cutover (at text not null)`
  );

interface Event {
  id: string;
  json: string;
  room: string;
  sender: string;
  stream: number;
  ts: number;
  type: string;
}

const EVENTS = `select e.stream_ordering as stream, e.event_id as id, e.room_id as room, e.type, e.sender,
    e.origin_server_ts as ts, j.json
  from events e join event_json j on j.event_id = e.event_id`;

interface Content {
  body?: string;
  filename?: string;
  info?: { mimetype?: string };
  "m.new_content"?: { body?: string };
  "m.relates_to"?: { event_id?: string; rel_type?: string };
  msgtype?: string;
  name?: string;
  redacts?: string;
  url?: string;
}

/** His side on this bridge: his own account, and the ghosts of his logins (his messages from his phone). */
function hisIds(bridge: string) {
  return new Set([
    OWNER,
    ...loginIdsOf(bridge).map((id) => ghostOf(bridge, localpartOf(id))),
  ]);
}

/**
 * The bridge's chats by the network's own id for them (Instagram's `igid`): each one's room and, for a one-to-one,
 * the other person's id as the bridge writes it. None when the bridge was never added on this Mac.
 */
export function portalsOf(bridge: string, bridges = BRIDGES) {
  return new Map(
    withBridgeDb(
      bridge,
      (db) =>
        db
          .query<{ igid: string; other: string | null; room: string }, []>(
            `select json_extract(metadata, '$.igid') as igid, mxid as room, other_user_id as other from portal
            where mxid is not null and json_extract(metadata, '$.igid') is not null`
          )
          .all()
          .map(
            (p) => [String(p.igid), { other: p.other, room: p.room }] as const
          ),
      bridges
    ) ?? []
  );
}

/** A room's name: its own (`m.room.name`), else its other joined members' names, his and the bot's left out. */
function roomNamer(
  hs: ReturnType<typeof openReadOnly>,
  bot: string,
  mine: Set<string>
) {
  const names = new Map<string, string | null>();
  return (room: string) => {
    if (!names.has(room)) {
      const named = hs
        .query<{ json: string }, [string]>(
          `select j.json from current_state_events c join event_json j on j.event_id = c.event_id
            where c.room_id = ? and c.type = 'm.room.name'`
        )
        .get(room);
      const members = hs
        .query<{ name: string | null; user: string }, [string]>(
          "select user_id as user, display_name as name from room_memberships where room_id = ? and membership = 'join'"
        )
        .all(room)
        .filter((m) => m.user !== bot && !mine.has(m.user) && m.name);
      names.set(
        room,
        (named && (JSON.parse(named.json).content as Content).name) ||
          members.map((m) => m.name).join(", ") ||
          null
      );
    }
    return names.get(room) ?? null;
  };
}

/** One event as the archive's rows: its version of a message, and its file; none for what changes no message. */
function archivedVersion(
  e: Event,
  ctx: {
    bot: string;
    isChat: (room: string) => boolean;
    find: (id: string) => Event | null;
    mine: Set<string>;
    nameOf: (room: string) => string | null;
    prefix: string;
    seenAt: string;
    senderName: (room: string, user: string) => string | null;
  }
) {
  const version = versionOf(e, ctx.find);
  // The bridge's own room with him (its commands, its notices) is no conversation.
  if (
    !version ||
    version.original.sender === ctx.bot ||
    !ctx.isChat(version.original.room)
  ) {
    return;
  }
  const { original: o, content: c, deleted } = version;
  const handle = o.sender.startsWith(ctx.prefix)
    ? (o.sender.slice(ctx.prefix.length).split(":")[0] ?? o.sender)
    : o.sender;
  const row = [
    ...[o.stream, o.id, o.room, ctx.nameOf(o.room), handle],
    ctx.senderName(o.room, o.sender),
    ctx.mine.has(o.sender) ? 1 : 0,
    new Date(o.ts).toISOString(),
    c.msgtype ?? "m.text",
    deleted ? "" : (c["m.new_content"]?.body ?? c.body ?? ""),
    ...[deleted ? 1 : 0, ctx.seenAt],
  ];
  const file = {
    fileName: c.filename ?? c.body,
    id: c.url,
    mimeType: c.info?.mimetype,
  };
  return {
    files: !deleted && c.url ? [[o.room, o.id, JSON.stringify([file])]] : [],
    row,
  };
}

/** Adds message versions and their files to a network's archive (a version already there is skipped): how many were new. */
export function insertVersions(
  archive: Database,
  files: SQLQueryBindings[][],
  messages: SQLQueryBindings[][]
) {
  return (
    insertAll(
      archive,
      "insert or ignore into files (chat, eventId, files) values (?, ?, ?)",
      files
    ) +
    insertAll(
      archive,
      `insert or ignore into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      messages
    )
  );
}

/**
 * Copies the bridge's new message events from the homeserver into the archive, by its event number (`copied`): a
 * message is its own version, an edit a new version of the original, the redaction of a message a deleted version of
 * it (a redacted edit or reaction changes nothing). Returns how many versions were new. An event that doesn't parse is
 * skipped and logged.
 */
export function copyBridged(
  bridge: string,
  dir = ARCHIVE,
  now = clock().getTime(),
  synapse = SYNAPSE
): number {
  if (!existsSync(synapse)) {
    return 0;
  }
  const { appservice } = configOf(bridge);
  const bot = userOn(`${appservice?.bot?.username}`);
  // The ghosts' common start: `@<template before its {{.}}>`.
  const prefix = ghostOf(bridge, "").slice(0, -`:${SERVER}`.length);
  const mine = hisIds(bridge);
  const archive = openBridged(bridge, dir);
  const hs = openReadOnly(synapse);
  try {
    const after =
      archive
        .query<{ n: number | null }, []>("select max(stream) as n from copied")
        .get()?.n ?? 0;
    const newest =
      hs
        .query<{ n: number | null }, []>(
          "select max(stream_ordering) as n from events"
        )
        .get()?.n ?? 0;
    if (after > newest) {
      throw new Error(
        `${bridge}: copied past the homeserver's newest event (${after} > ${newest}): was its database made again?`
      );
    }
    // ponytail: 5000 events a pass (a first backfill catches up a few passes in); paging by event number keeps it cheap.
    const events = hs
      .query<Event, [number, string]>(
        `${EVENTS} where e.stream_ordering > ? and e.type in ('m.room.message', 'm.room.redaction')
           and e.rejection_reason is null and not e.outlier
           and e.room_id in (select room_id from room_memberships where user_id = ? and membership = 'join')
         order by e.stream_ordering limit 5000`
      )
      .all(after, bot);
    const byId = hs.query<Event, [string]>(`${EVENTS} where e.event_id = ?`);
    const nameOf = roomNamer(hs, bot, mine);
    const senderName = hs.query<{ name: string | null }, [string, string]>(
      `select display_name as name from room_memberships where room_id = ? and user_id = ?
        order by event_stream_ordering desc limit 1`
    );
    const seenAt = new Date(now).toISOString();
    const rows: (string | number | null)[][] = [];
    const files: string[][] = [];
    const others = hs.query<{ n: number }, [string, string, string]>(
      "select count(*) as n from room_memberships where room_id = ? and user_id <> ? and user_id <> ?"
    );
    const ctx = {
      bot,
      find: (id: string) => byId.get(id),
      isChat: (room: string) => (others.get(room, bot, OWNER)?.n ?? 0) > 0,
      mine,
      nameOf,
      prefix,
      seenAt,
      senderName: (room: string, user: string) =>
        senderName.get(room, user)?.name ?? null,
    };
    for (const e of events) {
      try {
        const v = archivedVersion(e, ctx);
        if (v) {
          rows.push(v.row);
          files.push(...v.files);
        }
      } catch (error) {
        // Skipped for good: the cursor moves past it, so one event that never parses can't stop the copy.
        log("run.error", {
          error: `${e.id}: ${(error as Error).message}`,
          step: `archive.${bridge}.event`,
        });
      }
    }
    const last = events.at(-1)?.stream;
    // One transaction: the versions, how far they were copied and a switch's cutover land together.
    const added = archive.transaction(() => {
      cutOverFromBeeper(archive, readHomeserverRooms(synapse));
      const n = insertVersions(archive, files, rows);
      if (last) {
        archive.run("delete from copied");
        archive.run("insert into copied values (?)", [last]);
      }
      return n;
    })();
    return added;
  } finally {
    hs.close();
    archive.close();
  }
}

/**
 * The bridge's first pass after Beeper copied (the newest message held, an export row aside, is not in a homeserver
 * room) appends a cutover just after Beeper's newest message: from it on the bridge's rows are read, and what the bridge
 * backfills from before it is Beeper's (`asReadOf`). Nothing is changed: a row is only appended, and a pass before the
 * bridge copies anything adds the same cutover once.
 */
function cutOverFromBeeper(archive: Database, rooms: string[]) {
  const json = JSON.stringify(rooms);
  const newest = archive
    .query<{ own: number }, [string]>(
      `select m.chat in (select value from json_each(?)) as own from messages m
        where not (${EXPORT_ROW}) order by m.rowid desc limit 1`
    )
    .get(json);
  if (!newest || newest.own) {
    return;
  }
  const last = archive
    .query<{ at: string }, [string]>(
      `select max(m.at) as at from messages m
        where not (${EXPORT_ROW}) and m.chat not in (select value from json_each(?))`
    )
    .get(json)?.at as string;
  const at = new Date(Date.parse(last) + 1).toISOString();
  archive.run(
    "insert into cutover select ? where not exists (select 1 from cutover where at >= ?)",
    [at, at]
  );
}

/**
 * What one event makes of a message: its original event, the content of this version, and whether it deletes it. A
 * message is itself; an edit (`m.replace`) a version of its original; a redaction deletes the message it removes, and
 * only a message (never an edit or a reaction). None for anything else.
 */
export function versionOf(e: Event, find: (id: string) => Event | null) {
  const content =
    (JSON.parse(e.json) as { content?: Content; redacts?: string }).content ??
    {};
  if (e.type === "m.room.redaction") {
    const target = find(
      (JSON.parse(e.json) as { redacts?: string }).redacts ??
        content.redacts ??
        ""
    );
    const was =
      target &&
      ((JSON.parse(target.json) as { content?: Content }).content ?? {});
    return target?.type === "m.room.message" &&
      was &&
      was["m.relates_to"]?.rel_type !== "m.replace"
      ? { content: was, deleted: true, original: target }
      : undefined;
  }
  const edit = content["m.relates_to"];
  if (edit?.rel_type === "m.replace") {
    const original = find(edit.event_id ?? "");
    return original ? { content, deleted: false, original } : undefined;
  }
  return { content, deleted: false, original: e };
}

/**
 * A version the readers take (alias `m`), given the homeserver's rooms: not what the bridge backfilled from before a
 * cutover (a version of its own room written after it, about a time before it: that time is the earlier copy's,
 * Beeper's or the import's), but an export row, whose import chose it (`EXPORT_ROW`). Only the homeserver's own rooms
 * are hidden: what Beeper copied after a cutover's time is still Beeper's only copy.
 */
export const asReadOf = (rooms: readonly string[]) =>
  `(${EXPORT_ROW} or not (m.chat in (select value from json_each('${JSON.stringify(rooms).replaceAll("'", "''")}'))
      and exists (select 1 from cutover c where m.at < c.at and m.seenAt >= c.at)))`;

const collectNotice =
  (
    bridge: Network["name"],
    callOf: Network["callOf"],
    notices: Map<string, CallNotice>,
    withFiles: boolean
  ) =>
  (r: Row & { files?: string | null; type: string }) => {
    const call = r.type.toLowerCase().includes("notice")
      ? callOf?.(r.text)
      : undefined;
    if (call) {
      notices.set(archivedMessageId(bridge, r.chat, r.id), call);
    }
    return {
      files: withFiles ? bridgeFiles(r.files ?? null, bridge) : [],
    };
  };

/** The network's messages since `since`, from its archive, oldest first (the latest versions `asReadOf` takes), its calls as phone calls. */
export function readBridged(
  { callOf, name: bridge }: Network,
  since: Date,
  archive = ARCHIVE,
  before?: Date,
  synapse = SYNAPSE
): SourceEvent[] {
  const notices = new Map<string, CallNotice>();
  const within = isWithin(since, before);
  const context = callOf ? CALL_CONTEXT : 0;
  const edge = since.getTime() - context;
  const history = asReadOf(readHomeserverRooms(synapse));
  const isNotice = "instr(lower(m.type), 'notice') > 0";
  const db = openReadOnly(archiveDb(bridge, archive));
  const read = (
    from: Date,
    to: Date | undefined,
    condition: string,
    withFiles: boolean
  ) =>
    readArchived<Row & { files: string | null; type: string }>(
      bridge,
      `${LATEST_VERSIONS} and ${history} ${condition}`,
      from,
      db,
      (s) => s,
      collectNotice(bridge, callOf, notices, withFiles),
      to
    );
  try {
    return db.transaction(() => {
      const bounds = `m.at >= '${since.toISOString()}' ${before ? `and m.at < '${before.toISOString()}'` : ""}`;
      const events = read(
        new Date(edge),
        before && new Date(before.getTime() + context),
        callOf ? `and (${isNotice} or (${bounds}))` : "",
        true
      );
      if (!notices.size) {
        return events.filter(within);
      }
      const earlier = earlierCallNotices(
        events,
        notices,
        within,
        edge,
        (from, to, chats) =>
          read(
            from,
            to,
            `and ${isNotice} and m.chat in (select value from json_each('${JSON.stringify(chats).replaceAll("'", "''")}'))`,
            false
          )
      );
      return withCalls([...earlier, ...events], notices).filter(within);
    })();
  } finally {
    db.close();
  }
}

function bridgeFiles(files: string | null, bridge: string) {
  return (
    JSON.parse(files ?? "[]") as {
      fileName?: string;
      id: string;
      mimeType?: string;
      path?: string;
    }[]
  ).map((f) =>
    sourceFile({
      mime: f.mimeType,
      name: f.fileName,
      // An imported file has its copy's path; the bridge's are in the homeserver's media.
      path: f.path ?? mediaOf(f.id),
      ref: `${bridge}:${f.id}`,
    })
  );
}

/**
 * Bridged calls ending inside `[since, through]` (including long calls whose start predates `since`),
 * paired with their start notices and recent participant context in those chats.
 */
export function readEndedBridgedCalls(
  { callOf, name: bridge }: Network,
  since: Date,
  through: Date,
  archive = ARCHIVE,
  synapse = SYNAPSE
): SourceEvent[] {
  if (!callOf) {
    return [];
  }
  const file = archiveDb(bridge, archive);
  if (!existsSync(file)) {
    return [];
  }
  const chats = new Set<string>();
  const sinceIso = since.toISOString();
  const throughIso = through.toISOString();
  const db = openReadOnly(file);
  try {
    return db.transaction(() => {
      const candidates = db.query<
        { chat: string; text: string },
        [string, string]
      >(
        `select distinct chat, text from messages
         where type like '%notice%' and at between ?1 and ?2`
      );
      for (const row of candidates.iterate(sinceIso, throughIso)) {
        if (callOf(row.text)?.ends) {
          chats.add(row.chat);
        }
      }
      if (!chats.size) {
        return [];
      }
      const notices = new Map<string, CallNotice>();
      const history = asReadOf(readHomeserverRooms(synapse));
      const scanStart = since.getTime() - DAY;
      const readWindow = (
        from: Date,
        to: Date | undefined,
        chatList: readonly string[],
        noticesOnly: boolean
      ) => {
        const rows = `${LATEST_VERSIONS}
          and m.chat in (select value from json_each(?2))
          ${noticesOnly ? "and m.type like '%notice%'" : ""}
          and m.at <= ?3
          and ${history}`;
        return readArchived<Row & { type: string }>(
          bridge,
          `select id, chat, chatName, sender, fromMe, at, type, deleted,
             case when type like '%notice%' then text else '' end as text from (${rows})`,
          from,
          db,
          (s) => s,
          collectNotice(bridge, callOf, notices, false),
          to,
          [JSON.stringify(chatList), throughIso]
        );
      };
      const events = readWindow(
        new Date(scanStart),
        undefined,
        [...chats],
        false
      );
      if (!notices.size) {
        return [];
      }
      const earlier = earlierCallNotices(
        events,
        notices,
        (e) => e.at >= sinceIso && e.at <= throughIso,
        scanStart,
        (from, to, chatList) => readWindow(from, to, chatList, true)
      );
      return withCalls([...earlier, ...events], notices);
    })();
  } finally {
    db.close();
  }
}

/** Beeper Desktop's folder: its store (`index.db`) and its cached media, both only read. */
const BEEPER = join(APP_DATA, "BeeperTexts");

/**
 * Beeper's chats of a network: its account ids are `local-<network>_<id>` (a bridge on the Mac), `<network>.<id>` or
 * `<network>`. Unknown (undefined) while Beeper is closed: it takes its store's `-shm` with it, and macOS's SQLite
 * opens no such store read-only.
 */
function beeperChats(network: string, beeper: string) {
  const path = join(beeper, "index.db");
  if (!existsSync(path)) {
    return [];
  }
  const account = new RegExp(`^(local-${network}(_|$)|${network}(\\.|$))`);
  const db = openReadOnly(path);
  try {
    return db
      .query<{ account: string; chat: string }, []>(
        "select threadID as chat, accountID as account from threads"
      )
      .all()
      .filter((t) => account.test(t.account))
      .map((t) => t.chat);
  } catch (e) {
    if ((e as { code?: string }).code === "SQLITE_CANTOPEN") {
      return;
    }
    throw e;
  } finally {
    db.close();
  }
}

/**
 * Who copies a network into its archive: its bridge once he has linked it (it holds a login); else Beeper Desktop, when
 * it holds an account of the network (LINE allows one session: he moved it from Beeper to Life's own bridge, 18 Nov
 * 2026, and linking ends Beeper's), so no gap opens before he links; else the bridge when one is added; else no one.
 * `beeper-closed` while Beeper's store can't say: only Beeper could be copying it, so the archive opens it.
 */
export function copierOf(network: string, beeper = BEEPER) {
  if (isBridgeLinked(network)) {
    return "bridge" as const;
  }
  const chats = beeperChats(network, beeper);
  if (!chats) {
    return "beeper-closed" as const;
  }
  if (chats.length > 0) {
    return "beeper" as const;
  }
  return isBridgeAdded(network) ? ("bridge" as const) : undefined;
}

// Beeper caches mxc://<host>/<id> at media/<host>/<id>, localmxc://<bridge>/<id> at media/localhost<bridge>/<id>.
const BEEPER_MXC = /^(local)?mxc:\/\/([^?]+)/;

interface Attachment {
  fileName?: string;
  id: string;
  isVoiceNote?: boolean;
  mimeType?: string;
  srcURL?: string;
}

/** An attachment Beeper cached, cloned into the archive's media once: its path there, if Beeper has fetched it. */
function keepMedia(
  a: Attachment,
  network: string,
  dir: string,
  beeper: string
) {
  const m = (a.srcURL ?? a.id).match(BEEPER_MXC);
  if (!m) {
    return;
  }
  const rel = `${m[1] ? "localhost" : ""}${m[2]}`;
  const from = join(beeper, "media", rel);
  const to = join(dir, "media", network, rel);
  if (!existsSync(from)) {
    return;
  }
  if (!existsSync(to)) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to, constants.COPYFILE_FICLONE);
  }
  return to;
}

// A network's messages in Beeper's store, but reactions and hidden events. A DM has no title: it is named by the
// other people in it. `files` is the attachments' JSON.
const BEEPER_SQL = `select m.id, m.eventID as eventId, m.roomID as chat,
    coalesce(json_extract(t.thread, '$.title'),
      (select group_concat(q.full_name, ', ') from participants q where q.room_id = t.threadID and not coalesce(q.is_self, 0))) as chatName,
    m.senderContactID as sender, p.full_name as senderName, m.isSentByMe as fromMe, m.timestamp as ts, m.type,
    coalesce(json_extract(m.message, '$.text'), '') as text, m.isDeleted as deleted,
    nullif(json_extract(m.message, '$.attachments'), '[]') as files
  from mx_room_messages m
  join threads t on t.threadID = m.roomID
  left join participants p on p.room_id = m.roomID and p.id = m.senderContactID
 where m.type not in ('HIDDEN', 'REACTION') and m.roomID in (select value from json_each(?)) and m.timestamp > ?`;

/**
 * Copies a network's new and changed messages from Beeper Desktop's store into the network's archive, as the 30 Oct
 * import wrote Beeper's history there: each version kept (Beeper blanks a deleted message), its cached files cloned.
 * Only what comes after the bridge's copy (the newest message in one of the homeserver's rooms) and after the newest cutover
 * (`openBridged`), so no time is copied twice. Beeper's whole table each pass: it backfills old chats at any time.
 * Returns how many versions were new.
 */
export function copyBeeper(
  network: string,
  dir = ARCHIVE,
  beeper = BEEPER,
  now = clock().getTime(),
  synapse = SYNAPSE
): number {
  const chats = beeperChats(network, beeper);
  if (!chats) {
    throw new Error("Beeper is closed: its store can't be read");
  }
  if (chats.length === 0) {
    return 0;
  }
  const archive = openBridged(network, dir);
  const store = openReadOnly(join(beeper, "index.db"));
  try {
    const after = archive
      .query<{ at: string | null }, [string]>(
        `select max(at) as at from (select max(at) as at from cutover
           union all select max(at) from messages where chat in (select value from json_each(?)))`
      )
      .get(JSON.stringify(readHomeserverRooms(synapse)))?.at;
    // ponytail: every Beeper message after the boundary, every pass (1,100 LINE rows, Nov 2026), as the old Beeper copy
    // did; a window of the last days (an unsend is possible for 24 h) if it grows slow, at the cost of a late backfill.
    const rows = store
      .query<
        Row & {
          eventId: string;
          files: string | null;
          senderName: string | null;
          ts: number;
          type: string;
        },
        [string, number]
      >(BEEPER_SQL)
      .all(JSON.stringify(chats), after ? Date.parse(after) : 0);
    const seenAt = new Date(now).toISOString();
    return insertVersions(
      archive,
      rows.flatMap((r) =>
        r.files
          ? [
              [
                r.chat,
                r.eventId,
                JSON.stringify(
                  (JSON.parse(r.files) as Attachment[]).map((a) => ({
                    fileName: a.fileName,
                    id: a.id,
                    mimeType: a.isVoiceNote ? "audio/mp4" : a.mimeType,
                    path: keepMedia(a, network, dir, beeper),
                  }))
                ),
              ],
            ]
          : []
      ),
      rows.map((r) => [
        ...[r.id, r.eventId, r.chat, r.chatName, r.sender, r.senderName],
        ...[
          r.fromMe,
          new Date(r.ts).toISOString(),
          r.type,
          r.text,
          r.deleted,
          seenAt,
        ],
      ])
    );
  } finally {
    store.close();
    archive.close();
  }
}

/** A bridged network as a source: its archive's copy (by `copierOf`), its reading and newest. */
export const bridgedSource = (network: Network): Descriptor => {
  const { chatLinkOf, label, name } = network;
  return {
    capturesOnItsOwn: true,
    chatDays: 7,
    chatLinkOf,
    incoming: (from?: number) => incomingArchived(name, "eventId", from),
    kind: "chat",
    label,
    messageAt: (id) => readArchivedMessageAt(name, id),
    name,
    newest: () =>
      newestArchived(name, "select at from messages order by at desc limit 1"),
    pictures: () => (isBridgeAdded(name) ? ghostPicturesOf(name) : []),
    read: (since, before) => readBridged(network, since, undefined, before),
    ...("callOf" in network && name !== "line"
      ? {
          readEnded: (since: Date, through: Date) =>
            readEndedBridgedCalls(network, since, through),
        }
      : {}),
    // A chat the bridge copied is its room; one Beeper or an export copied is not the bridge's.
    send: matrixSend(name, {
      roomsOf: () => {
        const rooms = new Set(readHomeserverRooms());
        return (chat) => (rooms.has(chat) ? chat : undefined);
      },
    }),
    silentAfter: 72 * HOUR,
    store: {
      // Beeper's store gets new messages only while Beeper runs; the bridges' one job keeps a bridge running.
      get app() {
        return copierOf(name)?.startsWith("beeper")
          ? "Beeper Desktop"
          : undefined;
      },
      copies: "messages",
      copy: () =>
        copierOf(name) === "bridge" ? copyBridged(name) : copyBeeper(name),
      deleted: {},
    },
  };
};
