import type { Database } from "bun:sqlite";

import type { FilePart } from "../../core/chat-file-token";
import { clock, DAY } from "../../core/clock";
import { withReadOnlyDb } from "../../core/sqlite";
import type {
  ChangeCursor,
  ChatSummary,
  ReactionToHim,
  ReadThrough,
} from "../../wire/chat-message";
import { NO_NETWORK_MARKS } from "../../wire/chat-message";
import type { MessagingReads } from "../shared/chat-contract";
import type { PageSide } from "../shared/chat-reads";
import {
  CHANGED_SLICE,
  changedMessagesOf,
  chatListOf,
  fingerprintOf,
  pageOf,
  readTablesEnd,
} from "../shared/chat-reads";
import {
  DB,
  fromAppleNs,
  IMESSAGE_READ_SHAPE,
  isImessageGroup,
  messageIdOf,
  readImessage,
  readImessageTapbacks,
  tapbackTargetOf,
  toAppleNs,
} from "./imessage";
import {
  imessageChatFileOf,
  COLUMNS,
  guidOf,
  isSet,
  imessageMessageOf,
  parseStoredImessageFiles,
  reactionsOf,
  type Row,
  versionsOf,
} from "./imessage-chat-format";

export { imessageEditCheck, imessageEditCountOf } from "./imessage-chat-format";

const IMESSAGE_NATIVE = { shape: IMESSAGE_READ_SHAPE, store: "imessage" };
const withImessageDb = <T>(path: string, read: (db: Database) => T, none: T) =>
  withReadOnlyDb(path, read, none, undefined, IMESSAGE_NATIVE);

// iMessage and SMS chats as Messaging reads them (glossary "messaging reads"), live from the Messages database,
// read-only. A chat is its `chat_identifier`, as `read` keys it: one handle's iMessage and SMS `chat` rows are one chat,
// read over the union of their rows. A tapback is a chat reaction here, never a chat message.
// Messages changes rows in place (receipts, edits, unsends): `inPlace` says so.

const IN_PLACE_MS = 7 * DAY;

/** The physical chat rows sharing one Messaging chat key (SMS and iMessage may each have one). */
const chatRowsIn = (db: Database, chat: string) =>
  db
    .query<{ row: number }, [string]>(
      "select ROWID as row from chat where chat_identifier = ?"
    )
    .all(chat)
    .map((r) => r.row);

const OF_CHAT_ROW = `from chat_message_join j join message m on m.ROWID = j.message_id
  left join handle h on h.ROWID = m.handle_id
  where j.chat_id = ?1 and m.item_type = 0 and m.associated_message_type = 0`;

const MISSING_JOIN_DATES = [
  "j.message_date is null",
  "j.message_date = 0",
] as const;

const sideWindowOf = (col: string, side: PageSide, hasDate: boolean): string =>
  hasDate
    ? `and ${col} ${side.direction === "before" ? "<" : ">"}= ?2 and (${col} ${side.direction === "before" ? "<" : ">"} ?2 or m.guid ${side.direction === "before" ? "<" : ">"}${side.isInclusive ? "=" : ""} ?3)`
    : "";

const missingJoinDatesIn = (db: Database, row: number): readonly string[] =>
  MISSING_JOIN_DATES.filter((pred) =>
    Boolean(
      db
        .query<{ ok: number }, [number]>(
          `select 1 as ok from chat_message_join j where j.chat_id = ?1 and ${pred} limit 1`
        )
        .get(row)
    )
  );

const readSideRows = (
  db: Database,
  rows: number[],
  side: PageSide,
  date: number | bigint | undefined
): Row[] => {
  const dir = side.direction === "before" ? "desc" : "asc";
  const bound = date ?? null;
  const cursorGuid = side.cursor ? guidOf(side.cursor.id) : null;
  const dated = db.query<Row, (string | number | bigint | null)[]>(
    `select ${COLUMNS.replace("m.date,", "j.message_date as date,")} ${OF_CHAT_ROW}
      and j.message_date is not null and j.message_date <> 0 ${sideWindowOf("j.message_date", side, date !== undefined)}
      order by j.message_date ${dir}, m.guid ${dir} limit ?4`
  );
  const readMissing = (row: number, pred: string): Row[] =>
    db
      .query<Row, (string | number | bigint | null)[]>(
        `select ${COLUMNS} ${OF_CHAT_ROW} and ${pred} ${sideWindowOf("m.date", side, date !== undefined)}
          order by m.date ${dir}, m.guid ${dir} limit ?4`
      )
      .all(row, bound, cursorGuid, side.limit);
  return rows.flatMap((row) => [
    ...dated.all(row, bound, cursorGuid, side.limit),
    ...missingJoinDatesIn(db, row).flatMap((pred) => readMissing(row, pred)),
  ]);
};

const activeImessageChats = (
  db: Database,
  since: Date,
  before: Date | undefined
): string[] => {
  const sinceNs = toAppleNs(since);
  const beforeNs = before ? toAppleNs(before) : null;
  const from = `select c.chat_identifier as chat from chat_message_join j join chat c on c.ROWID = j.chat_id
    join message m on m.ROWID = j.message_id`;
  const kind = "and m.item_type = 0 and m.associated_message_type = 0";
  const branches = [
    `${from} where j.message_date is not null and j.message_date <> 0 and j.message_date >= ?1 and (?2 is null or j.message_date < ?2) ${kind} group by c.chat_identifier`,
    ...MISSING_JOIN_DATES.map(
      (pred) =>
        `${from} where ${pred} and m.date >= ?1 and (?2 is null or m.date < ?2) ${kind} group by c.chat_identifier`
    ),
  ];
  return branches.flatMap((sql) =>
    db
      .query<{ chat: string }, [bigint, bigint | null]>(sql)
      .all(sinceNs, beforeNs)
      .map((r) => r.chat)
  );
};

/** One side over every physical row, bounded on the join's indexed date, including a nanosecond tie and null/zero join dates. */
function readSide(db: Database, chat: string, side: PageSide) {
  const isBefore = side.direction === "before";
  const stored = side.cursor
    ? db
        .query<{ date: number | bigint }, [string, string]>(
          `select coalesce(nullif(j.message_date, 0), m.date) as date from message m join chat_message_join j on j.message_id = m.ROWID
      join chat c on c.ROWID = j.chat_id where m.guid = ? and c.chat_identifier = ? limit 1`
        )
        .get(guidOf(side.cursor.id), chat)?.date
    : undefined;
  const date = side.cursor
    ? (stored ?? toAppleNs(new Date(side.cursor.at)))
    : undefined;
  const compare = (a: Row, b: Row): number => {
    const order =
      Number(a.date > b.date) - Number(a.date < b.date) ||
      Number(a.guid > b.guid) - Number(a.guid < b.guid);
    return isBefore ? -order : order;
  };
  const rows = [
    ...new Map(
      readSideRows(db, chatRowsIn(db, chat), side, date)
        .sort(compare)
        .map((r) => [r.guid, r])
    ).values(),
  ].slice(0, side.limit);
  const reactions = reactionsOf(
    db,
    rows.map((r) => r.guid)
  );
  return rows.map((r) =>
    imessageMessageOf(chat, r, reactions.get(r.guid) ?? [])
  );
}

/** The latest qualifying row from each indexed physical chat, then the newest of their union. */
function newestIn(
  db: Database,
  chat: string,
  condition: string,
  bound?: number | bigint
) {
  const queries = [
    db.query<
      { date: number | bigint; guid: string },
      [number, number | bigint | null]
    >(
      `select m.guid, j.message_date as date ${OF_CHAT_ROW} and ${condition}
        and j.message_date is not null and j.message_date <> 0 and j.message_date <= ?2
        order by j.message_date desc, m.guid desc limit 1`
    ),
    ...MISSING_JOIN_DATES.map((pred) =>
      db.query<
        { date: number | bigint; guid: string },
        [number, number | bigint | null]
      >(
        `select m.guid, m.date as date ${OF_CHAT_ROW} and ${condition}
          and ${pred} and m.date <= ?2 order by m.date desc, m.guid desc limit 1`
      )
    ),
  ];
  const cap = bound ?? 9_223_372_036_854_775_807n;
  return chatRowsIn(db, chat)
    .flatMap((row) => queries.flatMap((query) => query.get(row, cap) ?? []))
    .sort(
      (a, b) =>
        Number(a.date < b.date) - Number(a.date > b.date) ||
        Number(b.guid > a.guid) - Number(b.guid < a.guid)
    )[0];
}

/**
 * The reactions to him that came after `at` and still stand, newest first (`ChatSummary.reactionsToHim`).
 * ponytail: by the join's indexed date alone; a row without one is an old import, never newer than the last message.
 */
function readReactionsToHim(
  db: Database,
  chat: string,
  at: string
): ReactionToHim[] {
  const query = db.query<
    { date: number | bigint; guid: string; on: string },
    [number, bigint]
  >(
    `select m.guid, j.message_date as date, m.associated_message_guid as "on"
      from chat_message_join j join message m on m.ROWID = j.message_id
      where j.chat_id = ?1 and j.message_date > ?2 and m.is_from_me = 0
        and m.associated_message_type between 2000 and 2999 and m.associated_message_guid is not null`
  );
  const since = toAppleNs(new Date(at));
  const added = chatRowsIn(db, chat).flatMap((row) => query.all(row, since));
  const targets = [...new Set(added.map((r) => tapbackTargetOf(r.on)))];
  if (targets.length === 0) {
    return [];
  }
  const dates = new Map(added.map((r) => [r.guid, r.date]));
  const standing = readImessageTapbacks(db, targets);
  return db
    .query<{ guid: string }, [string]>(
      "select guid from message where guid in (select value from json_each(?)) and is_from_me = 1"
    )
    .all(JSON.stringify(targets))
    .flatMap(({ guid: on }) =>
      (standing.get(on) ?? []).flatMap(({ guid, key, sender }) => {
        const date = dates.get(guid);
        return date === undefined
          ? []
          : [
              {
                at: fromAppleNs(date).toISOString(),
                key,
                on: messageIdOf(on),
                sender,
                senderName: null,
              },
            ];
      })
    )
    .sort((a, b) => b.at.localeCompare(a.at));
}

function readPage(
  path: string,
  chat: string,
  at: Parameters<MessagingReads["page"]>[1],
  limit: number
) {
  return withImessageDb(
    path,
    (db) =>
      pageOf(
        at,
        limit,
        (side) => readSide(db, chat, side),
        (id) => {
          const row = db
            .query<{ date: number | bigint }, [string]>(
              "select date from message where guid = ?"
            )
            .get(guidOf(id));
          return row
            ? { at: fromAppleNs(row.date).toISOString(), id }
            : undefined;
        }
      ),
    []
  );
}

function readChatList(
  path: string,
  since: Date,
  before: Date | undefined,
  { chats: named = [], only }: { chats?: string[]; only?: true } = {}
) {
  return withImessageDb(
    path,
    (db) => {
      const chats = new Set([
        ...(only ? [] : activeImessageChats(db, since, before)),
        ...named,
      ]);
      const summaryOf = (chat: string): ChatSummary[] => {
        const [last] = readSide(db, chat, {
          direction: "before",
          isInclusive: false,
          limit: 1,
        });
        if (!last) {
          return [];
        }
        const incoming = newestIn(db, chat, "m.is_from_me = 0");
        const name = db
          .query<{ name: string | null }, [string]>(
            "select max(display_name) as name from chat where chat_identifier = ? and display_name <> ''"
          )
          .get(chat)?.name;
        const members = db
          .query<{ id: string }, [string]>(
            `select distinct h.id from chat c join chat_handle_join x on x.chat_id = c.ROWID
              join handle h on h.ROWID = x.handle_id where c.chat_identifier = ?`
          )
          .all(chat)
          .map((r) => r.id);
        return [
          {
            chat,
            isGroup: isImessageGroup(chat),
            last,
            lastIncoming: incoming
              ? {
                  at: fromAppleNs(incoming.date).toISOString(),
                  id: messageIdOf(incoming.guid),
                }
              : null,
            members: members.length ? members : [chat],
            name: name ?? null,
            reactionsToHim: readReactionsToHim(db, chat, last.at),
          },
        ];
      };
      return chatListOf(chats, summaryOf);
    },
    []
  );
}

/** Read through over the union of each chat's rows: his unread and read point, theirs (1:1), archived when every row is. */
function readThroughOf(path: string, chats: string[]) {
  const none: ReadThrough = {
    delivered: null,
    mine: null,
    network: NO_NETWORK_MARKS,
    theirs: null,
    unread: null,
  };
  return withImessageDb(
    path,
    (db) => {
      const through = new Map<string, ReadThrough>();
      const newestOf = (
        chat: string,
        condition: string,
        bound?: number | bigint
      ) => {
        const row = newestIn(db, chat, condition, bound);
        return (
          row && {
            at: fromAppleNs(row.date).toISOString(),
            id: messageIdOf(row.guid),
          }
        );
      };
      for (const chat of chats) {
        const c = db
          .query<
            {
              archived: number | null;
              lastRead: number | bigint | null;
              rows: number;
            },
            [string]
          >(
            `select count(*) as rows, min(is_archived) as archived, max(last_read_message_timestamp) as lastRead
              from chat where chat_identifier = ?`
          )
          .get(chat);
        if (c === null || c.rows === 0) {
          through.set(chat, none);
          continue;
        }
        const count = db.query<{ n: number }, [number]>(
          `select count(*) as n from chat_message_join j cross join message m on m.ROWID = j.message_id
            where j.chat_id = ?1 and m.is_read = 0 and m.is_from_me = 0 and m.item_type = 0
              and m.associated_message_type = 0`
        );
        const unread = chatRowsIn(db, chat).reduce(
          (n, row) => n + (count.get(row)?.n ?? 0),
          0
        );
        const isOneToOne = !isImessageGroup(chat);
        const delivered = isOneToOne
          ? newestOf(
              chat,
              "m.is_from_me = 1 and (m.date_delivered > 0 or m.is_delivered = 1)"
            )?.id
          : undefined;
        const mine =
          c.lastRead !== null && isSet(c.lastRead)
            ? newestOf(chat, "1", c.lastRead)
            : undefined;
        const theirs = isOneToOne
          ? newestOf(chat, "m.is_from_me = 1 and m.date_read > 0")?.id
          : undefined;
        through.set(chat, {
          delivered: delivered ?? null,
          mine: mine ?? null,
          network: { ...NO_NETWORK_MARKS, archived: c.archived === 1 },
          theirs: theirs ?? null,
          unread,
        });
      }
      return through;
    },
    new Map(chats.map((chat) => [chat, none]))
  );
}

/** One fingerprint per chat with messages in the last 7 days: its receipts, unread count, edits and unsends, read live. */
function readInPlace(path: string, now: number) {
  return withImessageDb(
    path,
    (db) =>
      new Map(
        db
          .query<
            { chat: string } & Record<string, number | bigint | null>,
            [bigint]
          >(
            `select c.chat_identifier as chat, max(m.date_read) as readAt, max(m.date_delivered) as deliveredAt,
                sum(m.is_from_me = 0 and m.is_read = 0) as unread, max(m.date_edited) as editedAt,
                sum(m.date_retracted > 0) as retracted
              from chat_message_join j join chat c on c.ROWID = j.chat_id join message m on m.ROWID = j.message_id
              where j.message_date >= ?1 group by c.chat_identifier`
          )
          .all(toAppleNs(new Date(now - IN_PLACE_MS)))
          .map(({ chat, ...parts }) => [
            chat,
            fingerprintOf(
              Object.values(parts).map((v) => (v === null ? null : String(v)))
            ),
          ])
      ),
    new Map()
  );
}

function readChanged(path: string, from: ChangeCursor) {
  return withImessageDb<ReturnType<MessagingReads["changed"]>>(
    path,
    (db) => {
      const rows = db
        .query<
          {
            chat: string;
            guid: string;
            on: string | null;
            row: number;
            type: number;
          },
          [number]
        >(
          `select m.ROWID as row, m.guid, m.associated_message_guid as "on", m.associated_message_type as type,
              c.chat_identifier as chat
            from message m join chat_message_join j on j.message_id = m.ROWID join chat c on c.ROWID = j.chat_id
            where m.ROWID > ? and m.item_type = 0 order by m.ROWID limit ${CHANGED_SLICE}`
        )
        .all(from.message ?? 0);
      return {
        chats: [...new Set(rows.map((r) => r.chat))],
        // A tapback moves the message it is on.
        messages: changedMessagesOf(
          new Map(
            rows.map((r) => [
              messageIdOf(
                r.type !== 0 && r.on !== null && r.on !== ""
                  ? tapbackTargetOf(r.on)
                  : r.guid
              ),
              r.chat,
            ])
          )
        ),
        to: { ...from, message: rows.at(-1)?.row ?? from.message ?? 0 },
      };
    },
    { chats: [], messages: [], to: from }
  );
}

function readMessageRow(db: Database, id: string) {
  return db
    .query<Row, [string]>(
      `select ${COLUMNS} from message m left join handle h on h.ROWID = m.handle_id where m.guid = ?`
    )
    .get(guidOf(id));
}

/** iMessage's messaging reads, live from the Messages database at `path`, read-only. */
export function imessageMessaging({
  names,
  path = DB,
  now = () => clock().getTime(),
}: {
  names?: Map<string, string>;
  now?: () => number;
  path?: string;
} = {}): MessagingReads {
  return {
    changed: (from) => readChanged(path, from),
    changeStores: [path],
    chatList: (...args) => readChatList(path, ...args),
    chatOfMessage: (id) =>
      withImessageDb(
        path,
        (db) =>
          db
            .query<{ chat: string }, [string]>(
              `select c.chat_identifier as chat
                from message m join chat_message_join j on j.message_id = m.ROWID
                join chat c on c.ROWID = j.chat_id
                where m.guid = ? limit 1`
            )
            .get(guidOf(id))?.chat,
        undefined
      ),
    end: () => withImessageDb(path, (db) => readTablesEnd(db, ["message"]), {}),
    fileOf: (_chat, id, part: FilePart) =>
      withImessageDb(
        path,
        (db) => {
          const row = readMessageRow(db, id);
          const files = parseStoredImessageFiles(row?.files).map(
            imessageChatFileOf
          );
          if (part === "sticker") {
            return files.find((f) => f.kind === "sticker");
          }
          return typeof part === "object"
            ? files.filter((f) => f.kind !== "sticker")[part.file]
            : undefined;
        },
        undefined
      ),
    inPlace: () => readInPlace(path, now()),
    inPlaceFiles: [path, `${path}-wal`],
    messagesById: (wanted) =>
      withImessageDb(
        path,
        (db) => {
          const rows = db
            .query<Row & { chat: string }, [string]>(
              `select ${COLUMNS}, c.chat_identifier as chat from json_each(?) wanted
          cross join message m on m.guid = json_extract(wanted.value, '$.id')
          join chat_message_join j on j.message_id = m.ROWID join chat c on c.ROWID = j.chat_id
          left join handle h on h.ROWID = m.handle_id
          where c.chat_identifier = json_extract(wanted.value, '$.chat')
            and m.item_type = 0 and m.associated_message_type = 0`
            )
            .all(
              JSON.stringify(
                wanted.map((r) => ({ chat: r.chat, id: guidOf(r.id) }))
              )
            );
          const reactions = reactionsOf(
            db,
            rows.map((r) => r.guid)
          );
          return rows.map((r) =>
            imessageMessageOf(r.chat, r, reactions.get(r.guid) ?? [])
          );
        },
        []
      ),
    page: (chat, at, limit) => readPage(path, chat, at, limit),
    readChatKeyOf: () => (key) => key,
    readEvents: (chat, since, before) =>
      withImessageDb(
        path,
        () =>
          readImessage(since, before, {
            chat,
            ...(names === undefined && path === DB
              ? {}
              : { names: names ?? new Map() }),
            path,
          }),
        []
      ),
    readThrough: (chats) => readThroughOf(path, chats),
    versions: (_chat, id) =>
      withImessageDb(
        path,
        (db) => {
          const row = readMessageRow(db, id);
          return row ? versionsOf(row) : [];
        },
        []
      ),
  };
}
