import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import { DAY, SECOND } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { withReadOnlyDb } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import { BRIDGED_CHAT_TABLES } from "../archive/archive-store";
import type { Row } from "../archive/archived";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  EXPORT_ROW,
  LATEST_VERSIONS,
  latestVersionsOf,
  openArchiveReadOnly,
  readArchived,
  wordsSqlOf,
} from "../archive/archived";
import {
  mediaOf,
  readHomeserverRooms,
  SYNAPSE,
} from "../matrix/matrix-homeserver";
import type { CallNotice, Network } from "../shared/networks";
import { isWithin, sourceFile } from "../shared/normalize";
import { MAX_CALL } from "../shared/source-windows";
import { CALL_CONTEXT, earlierCallNotices, withCalls } from "./bridged-calls";
import { bridgedMimeOf } from "./bridged-details";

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
      files: withFiles ? bridgeFiles(r, bridge) : [],
    };
  };

/** Active reactions in the read window; their targets may be arbitrarily older than the reaction. */
function readBridgedReactions(
  db: Database,
  bridge: Network["name"],
  bounds: { before?: Date; chat?: string; since: Date }
): SourceEvent[] {
  const { before, chat, since } = bounds;
  const chatClause = chat === undefined ? "" : " and r.chat = ?3";
  const params: [string, string | null] | [string, string | null, string] =
    chat === undefined
      ? [since.toISOString(), before?.toISOString() ?? null]
      : [since.toISOString(), before?.toISOString() ?? null, chat];
  return db
    .query<
      {
        at: string;
        chat: string;
        chatName: string | null;
        fromMe: number;
        key: string;
        onId: number | null;
        onText: string | null;
        onSender: string | null;
        sender: string;
        eventId: string;
      },
      [string, string | null] | [string, string | null, string]
    >(
      `select r.eventId, r.chat, r.sender, r.fromMe, r.at, r.key, m.id as onId,
       case when m.deleted then null else ${wordsSqlOf("m.text", "f.files")} end as onText, case when m.fromMe then 'me' else m.sender end as onSender, m.chatName
     from reactions r
       left join reactions rem on rem.chat = r.chat and rem.eventId = r.eventId and rem.removed = 1
       left join messages m on m.chat = r.chat and m.eventId = r.onEventId
       left join messages newer on newer.chat = m.chat and newer.eventId = m.eventId and newer.rowid > m.rowid
       left join files f on f.chat = m.chat and f.eventId = m.eventId
       left join files later on later.chat = f.chat and later.eventId = f.eventId and later.rowid > f.rowid
     where r.at >= ?1 and (?2 is null or r.at < ?2) and r.removed = 0${chatClause}
       and rem.rowid is null and newer.rowid is null and later.rowid is null
     order by r.at, r.eventId`
    )
    .all(...params)
    .map((r) => ({
      at: r.at,
      chat: r.chat,
      ...(r.chatName !== null && r.chatName !== ""
        ? { chatName: r.chatName }
        : {}),
      fromMe: r.fromMe === 1,
      id: archivedMessageId(bridge, r.chat, r.eventId),
      isReaction: true,
      reaction: {
        key: r.key,
        onId:
          r.onId === null
            ? undefined
            : archivedMessageId(bridge, r.chat, r.onId),
        onSender: r.onSender ?? undefined,
        onText: r.onText ?? undefined,
      },
      sender: r.fromMe ? "me" : r.sender,
      source: bridge,
      text: "",
    }));
}

const bridgedVersionsOf = (
  chat: string | undefined,
  to: Date | undefined
): { bindings: string[]; sql: string } => {
  if (chat === undefined) {
    return to === undefined
      ? { bindings: [], sql: LATEST_VERSIONS }
      : { bindings: [to.toISOString()], sql: latestVersionsOf("at < ?2") };
  }
  if (to === undefined) {
    return { bindings: [chat], sql: latestVersionsOf("chat = ?2") };
  }
  return {
    bindings: [chat, to.toISOString()],
    sql: latestVersionsOf("chat = ?2 and at < ?3"),
  };
};

/** The network's messages since `since`, from its archive, oldest first (the latest versions `asReadOf` takes), its calls as phone calls. */
export function readBridged(
  { callOf, name: bridge }: Network,
  since: Date,
  before?: Date,
  {
    archive = ARCHIVE,
    chat,
    synapse = SYNAPSE,
  }: { archive?: string; chat?: string; synapse?: string } = {}
): SourceEvent[] {
  const notices = new Map<string, CallNotice>();
  const within = isWithin(since, before);
  const context = callOf ? CALL_CONTEXT : 0;
  const edge = since.getTime() - context;
  const history = asReadOf(readHomeserverRooms(synapse));
  const isNotice = "instr(lower(m.type), 'notice') > 0";
  const db = openArchiveReadOnly(bridge, archive);
  const read = (
    from: Date,
    to: Date | undefined,
    condition: string,
    withFiles: boolean
  ) => {
    const versions = bridgedVersionsOf(chat, to);
    return readArchived<Row & { files: string | null; type: string }>(
      bridge,
      `${versions.sql} and ${history} ${condition}`,
      from,
      {
        archive: db,
        before: to,
        bindings: versions.bindings,
        more: collectNotice(bridge, callOf, notices, withFiles),
        sender: (s) => s,
      }
    );
  };
  try {
    const messages = db.transaction(() => {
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
    const reactions = withReadOnlyDb(
      archiveDb(bridge, archive),
      (store) => readBridgedReactions(store, bridge, { before, chat, since }),
      [],
      BRIDGED_CHAT_TABLES
    );
    return [...messages, ...reactions].sort(
      (a, b) => Date.parse(a.at) - Date.parse(b.at)
    );
  } finally {
    db.close();
  }
}

const storedBridgeFilesSchema = z.array(
  z.object({
    fileName: z.string().optional(),
    id: z.string(),
    mimeType: z.string().optional(),
    path: z.string().optional(),
  })
);

function bridgeFiles(
  { files, type }: { files?: string | null; type: string },
  bridge: string
) {
  return parseJsonWith(
    files ?? "[]",
    storedBridgeFilesSchema,
    "bridged files"
  ).map((f) =>
    sourceFile({
      mime: bridgedMimeOf(type, f.mimeType),
      name: f.fileName,
      // An imported file has its copy's path; the bridge's are in the homeserver's media.
      path: f.path ?? mediaOf(f.id),
      ref: `${bridge}:${f.id}`,
    })
  );
}

const NOTICE = "type like '%notice%'";

/** When the call a notice says ended: an end notice at its own time, a whole call (LINE) its length after. */
const callEndOf = (call: CallNotice | undefined, at: number) => {
  if (call?.ends === true) {
    return at;
  }
  return call?.seconds !== undefined && call.seconds !== 0
    ? at + call.seconds * SECOND
    : undefined;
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
  const db = openArchiveReadOnly(bridge, archive);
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
