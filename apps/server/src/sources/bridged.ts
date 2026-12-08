import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync } from "node:fs";
import { clock, DAY, HOUR, SECOND } from "../core/clock";
import { log } from "../core/log";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  EXPORT_ROW,
  incomingArchived,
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
import {
  type CallNotice,
  lineCallOf,
  NETWORKS,
  type Network,
} from "./networks";

// A network bridged on his local homeserver (LINE, Instagram, Messenger: docs/use/bridges.md), read from Life's own archive. The
// homeserver keeps every event, a deleted message's text included (`redaction_retention_period: null`): the buffer the
// archive copies from each pass, so a message deleted before a copy, or while Life is down, is still copied.

/**
 * A network's archive: the Matrix-shaped versions table, how far the homeserver's events were copied (`copied`), and
 * each historical cutover instant (`cutover`): what the bridge backfilled from before a cutover is never read
 * (`asReadOf`), so earlier imported history is not duplicated.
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

/**
 * Adds message versions and their files to a network's archive: how many were new.
 * Deduplicates against a message's current state (not all earlier versions), so an `A -> B -> A` edit revert appends a
 * new row and becomes `max(rowid)`, while repeat inserts of the same current state or deletion remain idempotent.
 */
export function insertVersions(
  archive: Database,
  files: SQLQueryBindings[][],
  messages: SQLQueryBindings[][]
) {
  const insertFile = archive.prepare(
    "insert or ignore into files (chat, eventId, files) values (?, ?, ?)"
  );
  const latestVisible = archive.prepare<
    { deleted: number; text: string },
    [SQLQueryBindings, SQLQueryBindings]
  >(
    `select text, deleted from messages
      where chat = ? and eventId = ? and (text <> '' or not deleted)
      order by rowid desc limit 1`
  );
  const hasDeleted = archive.prepare<
    { x: number },
    [SQLQueryBindings, SQLQueryBindings]
  >(
    "select 1 as x from messages where chat = ? and eventId = ? and deleted = 1 limit 1"
  );
  const insertMessage = archive.prepare(
    `insert or ignore into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const isDuplicate = (row: SQLQueryBindings[]) => {
    const [eventId = "", chat = ""] = [row[1], row[2]];
    const text = String(row[9] ?? "");
    const deleted = Number(row[10] ?? 0);
    if (deleted === 1 && text === "") {
      return Boolean(hasDeleted.get(chat, eventId));
    }
    const current = latestVisible.get(chat, eventId);
    return current?.text === text && current.deleted === deleted;
  };
  return archive.transaction(() => {
    let added = 0;
    for (const values of files) {
      added += insertFile.run(...values).changes;
    }
    for (const row of messages) {
      if (!isDuplicate(row)) {
        added += insertMessage.run(...row).changes;
      }
    }
    return added;
  })();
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
  if (!(existsSync(synapse) && isBridgeAdded(bridge))) {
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
    // One transaction: the versions and how far they were copied land together.
    const added = archive.transaction(() => {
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
 * cutover (a version of its own room written after it, about a time before it: that time belongs to an earlier import),
 * except an export row, whose import chose it (`EXPORT_ROW`).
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

const LINE_NOTICE = "type like '%notice%'";
/** Upper bound on a LINE call's length so desk polls never scan unbounded history. */
const MAX_LINE_CALL = 2 * DAY;

/** LINE stores the start and length together. Scan bounded notice bodies for hangups, then read identities in those chats. */
export function readEndedLineCalls(since: Date, through: Date) {
  const contextStart = since.getTime() - DAY;
  const scanFrom = new Date(since.getTime() - MAX_LINE_CALL).toISOString();
  let earliest = contextStart;
  const db = openReadOnly(archiveDb("line"));
  const chats = new Set<string>();
  const versions: number[] = [];
  try {
    const notices = db.query<
      { at: string; chat: string; text: string; version: number },
      [string, string]
    >(
      `select m.rowid as version, m.at, m.chat, m.text from messages m where ${LINE_NOTICE} and m.at between ?1 and ?2`
    );
    for (const row of notices.iterate(scanFrom, through.toISOString())) {
      const call = lineCallOf(row.text);
      if (!call?.seconds) {
        continue;
      }
      const start = Date.parse(row.at);
      const end = start + call.seconds * SECOND;
      if (end >= since.getTime() && end <= through.getTime()) {
        earliest = Math.min(earliest, start);
        chats.add(row.chat);
        versions.push(row.version);
      }
    }
  } finally {
    db.close();
  }
  if (!versions.length) {
    return [];
  }
  // Latest-version and cutover rules apply to the call itself as well as to its usual eight days of sender context.
  const rows = `${LATEST_VERSIONS}
    and m.rowid in (select value from json_each(?2)
      union all select rowid from messages where chat in (select value from json_each(?3))
        and at between ?4 and ?5)
    and ${asReadOf(readHomeserverRooms())}`;
  return readArchived(
    "line",
    `select id, chat, chatName, sender, fromMe, at, deleted,
       case when ${LINE_NOTICE} then text else '' end as text from (${rows})`,
    new Date(earliest),
    ARCHIVE,
    (sender) => sender,
    (r) => ({ files: [], phoneCall: lineCallOf(r.text) }),
    undefined,
    [
      JSON.stringify(versions),
      JSON.stringify([...chats]),
      new Date(contextStart).toISOString(),
      through.toISOString(),
    ]
  );
}

/** A bridged network as a source: its archive's copy, its reading and newest. */
export const bridgedSource = (network: Network): Descriptor => {
  const { chatLinkOf, label, name } = network;
  return {
    bridge: network,
    capturesOnItsOwn: true,
    chatDays: 7,
    chatLinkOf,
    incoming: (from?: number) => incomingArchived(name, "eventId", from),
    integration: network.integration,
    kind: "chat",
    label,
    messageAt: (id) => readArchivedMessageAt(name, id),
    name,
    newest: () =>
      newestArchived(name, "select at from messages order by at desc limit 1"),
    pictures: () => (isBridgeAdded(name) ? ghostPicturesOf(name) : []),
    read: (since, before) => readBridged(network, since, undefined, before),
    ...("callOf" in network
      ? {
          readEnded: (since: Date, through: Date) =>
            name === "line"
              ? readEndedLineCalls(since, through)
              : readEndedBridgedCalls(network, since, through),
        }
      : {}),
    // A chat the bridge copied is its room; one an earlier import or export copied is not the bridge's.
    send: matrixSend(name, {
      roomsOf: () => {
        const rooms = new Set(readHomeserverRooms());
        return (chat) => (rooms.has(chat) ? chat : undefined);
      },
    }),
    silentAfter: 72 * HOUR,
    store: {
      copies: "messages",
      copy: () => copyBridged(name),
      deleted: {},
    },
  };
};

/** Every bridged network as a source, in NETWORKS order: all but the one read by its own app (WhatsApp). */
export const bridgedSources = NETWORKS.filter(
  (n: Network) => !n.readByItsApp
).map(bridgedSource);
