import type { Database } from "bun:sqlite";

import { z } from "zod";

import { digest } from "../../core/hash";
import type {
  ChangeCursor,
  ChatCursor,
  ChatFile,
  ChatMessage,
  ChatSummary,
} from "../../wire/chat-message";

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
): T =>
  json !== null && json !== undefined && json !== ""
    ? schema.parse(JSON.parse(json))
    : fallback;

/** How many rows of one table a `changed` call reads past its cursor: the next call reads on from there. */
export const CHANGED_SLICE = 5000;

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

/** A file's kind on the chat page, from its type and what the network says it is (a GIF); any audio in a chat is a voice note (glossary). */
export function chatFileKindOf(
  mime: string,
  is: { gif?: boolean; sticker?: boolean; voice?: boolean } = {}
): ChatFile["kind"] {
  if (is.sticker === true) {
    return "sticker";
  }
  if (is.gif === true || mime === "image/gif") {
    return "gif";
  }
  if (is.voice === true || mime.startsWith("audio/")) {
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
