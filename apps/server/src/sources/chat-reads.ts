import type { Database } from "bun:sqlite";
import { z } from "zod";
import { digest } from "../core/hash";
import {
  assertSqliteShape,
  readOnlyKept,
  type StoreShape,
} from "../core/sqlite";
import type {
  ChangeCursor,
  ChatCursor,
  ChatFile,
  ChatMessage,
  ChatSummary,
} from "../records/chat-message";

// What every chat reader (`bridged-chats.ts`, `whatsapp-chats.ts`, `imessage-chats.ts`) shares: paging one chat by its
// `(at, id)` keyset in either direction or around a message, a message's versions, a file's kind, a fingerprint, a
// store read whole in one read-only transaction, the rows past a change cursor, the list's order.

/** A chat archive's stored link preview, before its image becomes a file token. */
export const StoredChatPreview = z.object({
  description: z.string().nullable(),
  image: z.string().nullable(),
  title: z.string().nullable(),
  url: z.string().nullable(),
});

/** A stored chat JSON field, checked against its shape; an absent field takes its caller's empty value. */
export const parseChatJson = <T>(
  json: string | null | undefined,
  schema: z.ZodType<T>,
  fallback: NoInfer<T>
): T => (json ? schema.parse(JSON.parse(json)) : fallback);

/** How many rows of one table a `changed` call reads past its cursor: the next call reads on from there. */
export const CHANGED_SLICE = 5000;

const madeEmpty = new WeakMap<Database, Set<string>>();

/**
 * `read` over the SQLite file at `file` (kept open, `readOnlyKept`), read-only and in one transaction (one consistent
 * read, ended before it returns: no read is left open to pin the WAL); `none` when absent. With `schema` (`create table
 * if not exists …` statements), each of its tables the file lacks (a stale export-only archive, a removed bridge's)
 * reads as empty: an empty temp table of its shape, made once per connection, before the transaction. A real table
 * made later opens the file again (`readOnlyKept`), so it is read.
 */
export function withReadOnlyDb<T>(
  file: string,
  read: (db: Database) => T,
  none: T,
  schema?: string,
  native?: { shape: StoreShape; store: string }
): T {
  const db = readOnlyKept(file);
  if (!db) {
    return none;
  }
  if (native) {
    assertSqliteShape(db, native.store, native.shape);
  }
  if (schema) {
    const made = madeEmpty.get(db) ?? new Set();
    if (!made.has(schema)) {
      withMissingTablesEmpty(db, schema);
      madeEmpty.set(db, made.add(schema));
    }
  }
  return db.transaction(() => read(db))();
}

const CREATE_TABLE = /create table if not exists (\w+)/;

function withMissingTablesEmpty(db: Database, schema: string) {
  const isTable = db.query<unknown, [string]>(
    "select 1 from sqlite_master where type = 'table' and name = ?"
  );
  for (const statement of schema.split(";")) {
    const name = CREATE_TABLE.exec(statement)?.[1];
    if (name && !isTable.get(name)) {
      db.run(statement.replace("create table", "create temp table"));
    }
  }
}

/** The next rows of `table` past `from`'s, `columns` beside their rowid; `to` moves on to the last one read. */
export function readRowsPast<R>(
  db: Database,
  table: string,
  columns: string,
  from: ChangeCursor,
  to: ChangeCursor
): R[] {
  const rows = db
    .query<R & { row: number }, [number]>(
      `select rowid as row, ${columns} from ${table} where rowid > ? order by rowid limit ${CHANGED_SLICE}`
    )
    .all(from[table] ?? 0);
  to[table] = rows.at(-1)?.row ?? from[table] ?? 0;
  return rows;
}

/** Where `tables` end now: each one's last rowid (0 when empty), the cursor past every row they hold. */
export const readTablesEnd = (db: Database, tables: readonly string[]) =>
  Object.fromEntries(
    tables.map((t) => [
      t,
      db
        .query<{ end: number | null }, []>(`select max(rowid) as end from ${t}`)
        .get()?.end ?? 0,
    ])
  ) as ChangeCursor;

/** `changed`'s messages from each read id to its chat. */
export const changedMessagesOf = (byId: ReadonlyMap<string, string>) =>
  [...byId].map(([id, chat]) => ({ chat, id }));

/** The chats with a message (in any of `tables`) in `[since, before)`. */
export const readChatsActive = (
  db: Database,
  tables: string[],
  since: Date,
  before: Date | undefined
) =>
  db
    .query<{ chat: string }, [string, string | null]>(
      tables
        .map(
          (t) =>
            `select chat from ${t} where chat is not null and at >= ?1 and (?2 is null or at < ?2) group by chat`
        )
        .join(" union ")
    )
    .all(since.toISOString(), before?.toISOString() ?? null)
    .map((r) => r.chat);

/** The chat list: each chat's summary, newest last message first. */
export const chatListOf = (
  chats: Iterable<string>,
  summaryOf: (chat: string) => ChatSummary[]
) =>
  [...chats]
    .flatMap(summaryOf)
    .sort((a, b) => b.last.at.localeCompare(a.last.at));

/** One side of a chat's keyset: `before` newest first, `after` oldest first; `isInclusive` takes the cursor's row too. */
export interface PageSide {
  cursor?: ChatCursor;
  direction: "before" | "after";
  isInclusive: boolean;
  limit: number;
}

/**
 * A chat's page from its reader's one keyset read (`readSide`), newest first: before or after a cursor, the newest
 * without one, or centred on `around` (half before it, it included, half after), found by `cursorOf`.
 */
export function pageOf(
  at: { after?: ChatCursor; around?: string; before?: ChatCursor },
  limit: number,
  readSide: (side: PageSide) => ChatMessage[],
  cursorOf: (id: string) => ChatCursor | undefined
): ChatMessage[] {
  if (at.around !== undefined) {
    const cursor = cursorOf(at.around);
    if (!cursor) {
      return [];
    }
    const older = readSide({
      cursor,
      direction: "before",
      isInclusive: true,
      limit: Math.ceil(limit / 2),
    });
    const newer = readSide({
      cursor,
      direction: "after",
      isInclusive: false,
      limit: Math.floor(limit / 2),
    });
    return [...newer.toReversed(), ...older];
  }
  if (at.after) {
    return readSide({
      cursor: at.after,
      direction: "after",
      isInclusive: false,
      limit,
    }).toReversed();
  }
  return readSide({
    cursor: at.before,
    direction: "before",
    isInclusive: false,
    limit,
  });
}

/**
 * Two ordered streams of one side (messages and, bridged, stickers) as one, `limit` rows: newest first `before`,
 * oldest first `after`, an `at` tie ordered by `keyOf` (a bridged stream compared as a number, never as text).
 */
export function mergedSide<T extends { at: string }>(
  streams: T[][],
  direction: PageSide["direction"],
  keyOf: (row: T) => number | string,
  limit: number
) {
  const sign = direction === "before" ? -1 : 1;
  return streams
    .flat()
    .sort((a, b) => {
      if (a.at !== b.at) {
        return sign * (a.at < b.at ? -1 : 1);
      }
      const [x, y] = [keyOf(a), keyOf(b)];
      if (x === y) {
        return 0;
      }
      return sign * (x < y ? -1 : 1);
    })
    .slice(0, limit);
}

/** A message's text versions, oldest first: empty ones (a deletion's) left out, consecutive repeats collapsed (A→B→A is 3). */
export function textVersionsOf<T extends { text: string }>(rows: T[]) {
  return rows.filter(
    (r, i, all) => r.text !== "" && r.text !== all[i - 1]?.text
  );
}

/** A file's kind on the chat page, from its type and what the network says it is (a GIF, a voice note). */
export function chatFileKindOf(
  mime: string,
  is: { gif?: boolean; sticker?: boolean; voice?: boolean } = {}
): ChatFile["kind"] {
  if (is.sticker) {
    return "sticker";
  }
  if (is.gif || mime === "image/gif") {
    return "gif";
  }
  if (is.voice) {
    return "voice";
  }
  if (mime.startsWith("image/")) {
    return "photo";
  }
  return mime.startsWith("video/") ? "video" : "file";
}

/** A message's kind from its files' (the first decides), else a link or text. */
export const kindOfFiles = (
  files: ChatFile[],
  hasLink: boolean
): ChatMessage["kind"] => files[0]?.kind ?? (hasLink ? "link" : "text");

/** A fingerprint of what `inPlace` reads of one chat: any change in the parts moves it. */
export const fingerprintOf = (parts: unknown) =>
  digest("sha256", JSON.stringify(parts), 16);

/**
 * The parts of a read id `<source>:<chat>/<id>` (`archivedMessageId`): its chat key and the id in it. A chat key holds no
 * `/` (a room, a JID, an export's `export:<hex>`); an id may (a WhatsApp export row's `export:<hex>/<ms>/<n>`). But
 * GitHub's chat `owner/name#12` holds one and its ids are numbers: its ids split at the last `/`.
 */
export const idPartsOf = (source: string, id: string) => {
  const at =
    source === "github"
      ? id.lastIndexOf("/")
      : id.indexOf("/", source.length + 1);
  return id.startsWith(`${source}:`) && at > source.length + 1
    ? { chat: id.slice(source.length + 1, at), key: id.slice(at + 1) }
    : undefined;
};
