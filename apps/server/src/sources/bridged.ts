import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync } from "node:fs";
import { clock, DAY, HOUR, SECOND } from "../core/clock";
import { log } from "../core/log";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent } from "../records/source";
import {
  ARCHIVE,
  archiveCheckpointPath,
  archiveDb,
  archivedMessageId,
  BRIDGED_CHAT_TABLES,
  backfilledTo,
  backfillRangeOf,
  EXPORT_ROW,
  incomingArchived,
  LATEST_VERSIONS,
  matrixArchive,
  messageDetailsOf,
  newestArchived,
  openArchive,
  type Row,
  readArchived,
  readArchivedMessageAt,
} from "./archived";

import { CALL_CONTEXT, earlierCallNotices, withCalls } from "./bridge-calls";
import {
  addChatRowOf,
  bridgedHandleOf,
  COPIED_TYPES,
  type DetailsContent,
  insertChatRows,
  type MatrixEvent,
  noChatRows,
  storedSenderOf,
  versionDetailsOf,
} from "./bridged-details";
import {
  type ChatOpenFacts,
  type Copied,
  type Descriptor,
  isWithin,
  sourceFile,
} from "./contract";
import {
  BRIDGES,
  chatPicturesOf,
  configOf,
  ghostOf,
  ghostPicturesOf,
  localpartOf,
  mediaOf,
  OWNER,
  readHomeserverRooms,
  SERVER,
  SYNAPSE,
  userOn,
  withBridgeDb,
} from "./matrix-homeserver";
import { isBridgeAdded, loginIdsOf } from "./matrix-login";
import { matrixSend } from "./matrix-send";
import type { CallNotice, Network } from "./networks";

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
  ${BRIDGED_CHAT_TABLES};
  ${messageDetailsOf("eventId")};
  create table if not exists copied (stream integer not null);
  create table if not exists cutover (at text not null)`
  );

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

/**
 * A bridge as its homeserver shows it: its bot, its ghosts' common start (`@<template before its {{.}}>`), and his side
 * (`mine`: his own account, and the ghosts of his logins, his messages from his phone), and `self`, his first login's
 * ghost, the sender his own account's messages are stored as (`storedSenderOf`).
 */
export function bridgeContextOf(bridge: string) {
  const { appservice } = configOf(bridge);
  const ghosts = loginIdsOf(bridge).map((id) =>
    ghostOf(bridge, localpartOf(id))
  );
  return {
    bot: userOn(`${appservice?.bot?.username}`),
    mine: new Set([OWNER, ...ghosts]),
    prefix: ghostOf(bridge, "").slice(0, -`:${SERVER}`.length),
    self: ghosts[0] ?? OWNER,
  };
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

/** How long a bridge's portals are read whole for its open links: a list page asks one per row. */
const PORTALS_FRESH_MS = 60_000;
const portalReads = new Map<
  string,
  { at: number; rooms: Map<string, NonNullable<ChatOpenFacts["portal"]>> }
>();

/**
 * A bridged room's portal (its own id on the network, the other person's id and that ghost's identifiers), the bridge's
 * portals read whole at most once a minute; none for a room it has no portal for, or a bridge not on this Mac.
 */
export function portalOf(
  bridge: string,
  room: string,
  now = Date.now(),
  bridges = BRIDGES
) {
  const kept = portalReads.get(bridge);
  if (kept && now - kept.at < PORTALS_FRESH_MS) {
    return kept.rooms.get(room);
  }
  const rooms = new Map(
    withBridgeDb(
      bridge,
      (db) => {
        try {
          return db
            .query<
              {
                id: string;
                identifiers: string | null;
                other: string | null;
                room: string;
              },
              []
            >(
              `select p.mxid as room, p.id as id, p.other_user_id as other, g.identifiers as identifiers from portal p
              left join ghost g on g.id = p.other_user_id and g.bridge_id = p.bridge_id where p.mxid is not null`
            )
            .all()
            .map(
              (p) =>
                [
                  p.room,
                  {
                    id: p.id,
                    identifiers: (
                      JSON.parse(p.identifiers ?? "[]") as unknown[]
                    ).filter((i): i is string => typeof i === "string"),
                    other: p.other,
                  },
                ] as const
            );
        } catch {
          // A bridge on another schema: its chats open at the app's root.
          return [];
        }
      },
      bridges
    ) ?? []
  );
  portalReads.set(bridge, { at: now, rooms });
  return rooms.get(room);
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
  e: MatrixEvent,
  ctx: {
    bot: string;
    isChat: (room: string) => boolean;
    find: (id: string) => MatrixEvent | null;
    mine: Set<string>;
    nameOf: (room: string) => string | null;
    prefix: string;
    seenAt: string;
    self: string;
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
  const sender = storedSenderOf(o.sender, ctx.self);
  const row = [
    ...[
      o.stream,
      o.id,
      o.room,
      ctx.nameOf(o.room),
      bridgedHandleOf(sender, ctx.prefix),
    ],
    ctx.senderName(o.room, sender),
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
    details: deleted
      ? undefined
      : versionDetailsOf(e, o, c as DetailsContent, ctx.seenAt),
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

/** How many events one pass reads (the live copy's, and a backfill slice's): a first copy catches up a few passes in. */
const SLICE = 5000;

/**
 * Copies the bridge's new events from the homeserver into the archive, by its event number (`copied`): a message is its
 * own version, an edit a new version of the original, the redaction of a message a deleted version of it (a redacted
 * edit changes nothing); a chat reaction or sticker, and its redaction, a row of its own table, never a message; a
 * version with details its `message_details` row (`sources/bridged-details.ts`). Then one slice of the one-time
 * backfill of those chat rows, for the events copied before they existed. An event that doesn't parse is skipped and
 * logged.
 */
export function copyBridged(
  bridge: string,
  dir = ARCHIVE,
  now = clock().getTime(),
  synapse = SYNAPSE
): Copied {
  if (!(existsSync(synapse) && isBridgeAdded(bridge))) {
    return { chatRows: 0, messages: 0 };
  }
  const { bot, mine, prefix, self } = bridgeContextOf(bridge);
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
    const eventsIn = hs.query<MatrixEvent, [number, number, string]>(
      `${EVENTS} where e.stream_ordering > ? and e.stream_ordering <= ? and e.type in ${COPIED_TYPES}
         and e.rejection_reason is null and not e.outlier
         and e.room_id in (select room_id from room_memberships where user_id = ? and membership = 'join')
       order by e.stream_ordering limit ${SLICE}`
    );
    const byId = hs.query<MatrixEvent, [string]>(
      `${EVENTS} where e.event_id = ?`
    );
    const senderName = hs.query<{ name: string | null }, [string, string]>(
      `select display_name as name from room_memberships where room_id = ? and user_id = ?
        order by event_stream_ordering desc limit 1`
    );
    const others = hs.query<{ n: number }, [string, string, string]>(
      "select count(*) as n from room_memberships where room_id = ? and user_id <> ? and user_id <> ?"
    );
    const ctx = {
      bot,
      find: (id: string) => byId.get(id),
      isChat: (room: string) => (others.get(room, bot, OWNER)?.n ?? 0) > 0,
      mine,
      nameOf: roomNamer(hs, bot, mine),
      prefix,
      seenAt: new Date(now).toISOString(),
      self,
      senderName: (room: string, user: string) =>
        senderName.get(room, user)?.name ?? null,
    };
    const rowsOf = (read: MatrixEvent[]) => {
      const rows: (string | number | null)[][] = [];
      const files: string[][] = [];
      const chat = noChatRows();
      for (const e of read) {
        try {
          if (addChatRowOf(e, ctx, chat)) {
            continue;
          }
          const v = archivedVersion(e, ctx);
          if (v) {
            rows.push(v.row);
            files.push(...v.files);
            if (v.details) {
              chat.details.push(v.details);
            }
          }
        } catch (error) {
          // Skipped for good: the cursor moves past it, so one event that never parses can't stop the copy.
          log("run.error", {
            error: `${e.id}: ${(error as Error).message}`,
            step: `archive.${bridge}.event`,
          });
        }
      }
      return { chat, files, rows };
    };
    const events = eventsIn.all(after, newest, bot);
    const live = rowsOf(events);
    const last = events.at(-1)?.stream;
    // One transaction: the versions, their chat rows and how far they were copied land together.
    const copied = archive.transaction(() => {
      const messages = insertVersions(archive, live.files, live.rows);
      const chatRows = insertChatRows(archive, live.chat);
      if (last) {
        archive.run("delete from copied");
        archive.run("insert into copied values (?)", [last]);
      }
      return { chatRows, messages };
    })();
    // The backfill writes chat rows only, on its own cursor, up to where the live copier stood when it started.
    const checkpoint = archiveCheckpointPath(`${bridge}-details`, dir);
    const range = backfillRangeOf(checkpoint, last ?? after);
    if (range) {
      const slice = eventsIn.all(range.after, range.through, bot);
      const { chat } = rowsOf(slice);
      copied.chatRows += archive.transaction(() =>
        insertChatRows(archive, chat)
      )();
      backfilledTo(
        checkpoint,
        slice.length === SLICE
          ? (slice.at(-1)?.stream ?? range.through)
          : range.through,
        range.through
      );
    }
    return copied;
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
export function versionOf(
  e: MatrixEvent,
  find: (id: string) => MatrixEvent | null
) {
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
  before?: Date,
  { archive = ARCHIVE, synapse = SYNAPSE } = {}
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
      {
        archive: db,
        before: to,
        more: collectNotice(bridge, callOf, notices, withFiles),
        sender: (s) => s,
      }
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

const NOTICE = "type like '%notice%'";
/** Upper bound on a call's length, so a poll never scans unbounded history. */
const MAX_CALL = 2 * DAY;

/** When the call a notice says ended: an end notice at its own time, a whole call (LINE) its length after. */
const callEndOf = (call: CallNotice | undefined, at: number) => {
  if (call?.ends) {
    return at;
  }
  return call?.seconds ? at + call.seconds * SECOND : undefined;
};

/**
 * Bridged calls ending inside `[since, through]` (a long call's start before `since` included), with their notices and a
 * day of context in those chats. The notices that end a call are scanned from `MAX_CALL` back; the latest-version and
 * cutover rules apply to them as to their context.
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
  const contextStart = since.getTime() - DAY;
  const sinceIso = since.toISOString();
  const throughIso = through.toISOString();
  let earliest = contextStart;
  const chats = new Set<string>();
  const versions: number[] = [];
  const db = openReadOnly(file);
  try {
    return db.transaction(() => {
      const candidates = db.query<
        { at: string; chat: string; text: string; version: number },
        [string, string]
      >(
        `select rowid as version, at, chat, text from messages where ${NOTICE} and at between ?1 and ?2`
      );
      const scanFrom = new Date(since.getTime() - MAX_CALL).toISOString();
      for (const row of candidates.iterate(scanFrom, throughIso)) {
        const start = Date.parse(row.at);
        const end = callEndOf(callOf(row.text), start);
        if (
          end !== undefined &&
          end >= since.getTime() &&
          end <= through.getTime()
        ) {
          earliest = Math.min(earliest, start);
          chats.add(row.chat);
          versions.push(row.version);
        }
      }
      if (!versions.length) {
        return [];
      }
      const notices = new Map<string, CallNotice>();
      const history = asReadOf(readHomeserverRooms(synapse));
      const read = (
        from: Date,
        to: Date | undefined,
        condition: string,
        bindings: string[]
      ) =>
        readArchived<Row & { type: string }>(
          bridge,
          `select id, chat, chatName, sender, fromMe, at, type, deleted,
             case when ${NOTICE} then text else '' end as text
           from (${LATEST_VERSIONS} ${condition} and ${history})`,
          from,
          {
            archive: db,
            before: to,
            bindings,
            more: collectNotice(bridge, callOf, notices, false),
            sender: (s) => s,
          }
        );
      const events = read(
        new Date(earliest),
        undefined,
        `and m.rowid in (select value from json_each(?2)
          union all select rowid from messages where chat in (select value from json_each(?3))
            and at between ?4 and ?5)`,
        [
          JSON.stringify(versions),
          JSON.stringify([...chats]),
          new Date(contextStart).toISOString(),
          throughIso,
        ]
      );
      if (!notices.size) {
        return [];
      }
      const earlier = earlierCallNotices(
        events,
        notices,
        (e) => e.at >= sinceIso && e.at <= throughIso,
        contextStart,
        (from, to, chatList) =>
          read(
            from,
            to,
            `and m.${NOTICE} and m.chat in (select value from json_each(?2)) and m.at <= ?3`,
            [JSON.stringify(chatList), throughIso]
          )
      );
      return withCalls([...earlier, ...events], notices);
    })();
  } finally {
    db.close();
  }
}

/** A bridged network as a source: its archive's copy, its reading and newest. */
export const bridgedSource = (network: Network): Descriptor => {
  const { appOpenUrl, chatLinkOf, chatOpenOf, label, name } = network;
  return {
    appOpenUrl,
    bridge: network,
    capturesOnItsOwn: true,
    chatDays: 7,
    chatLinkOf,
    ...(chatOpenOf
      ? {
          chatOpenOf: (c: ChatOpenFacts) =>
            chatOpenOf({ ...c, portal: portalOf(name, c.chat) }),
        }
      : {}),
    incoming: (from?: number) => incomingArchived(name, "eventId", from),
    integration: network.integration,
    kind: "chat",
    label,
    messageAt: (id) => readArchivedMessageAt(name, id),
    name,
    newest: () =>
      newestArchived(name, "select at from messages order by at desc limit 1"),
    pictures: () =>
      isBridgeAdded(name)
        ? [...ghostPicturesOf(name), ...chatPicturesOf(name)]
        : [],
    read: (since, before) => readBridged(network, since, before),
    ...("callOf" in network
      ? {
          readEnded: (since: Date, through: Date) =>
            readEndedBridgedCalls(network, since, through),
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
