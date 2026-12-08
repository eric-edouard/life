import type { Database } from "bun:sqlite";
import type { Row } from "./archived";

/** A WhatsApp archive row as `whatsappReadSqlOf` and `readWhatsappPage` give it. */
export type WhatsappRow = Row & {
  call: Uint8Array | null;
  media: string;
  name: string;
  type: number;
};

/** Whether the archive has learned calls yet (Life just updated: not until the archive opens it again). */
export const hasPhoneCallsTable = (db: Database) =>
  Boolean(
    db.query("select 1 from sqlite_master where name = 'phone_calls'").get()
  );

// Type 6 is a group event (JSON, ids), 7 a link (its media is the preview), 8 a document (its text is the file name),
// 14 the "deleted" placeholder, 59 a call (its details in `phone_calls`, the latest copy). Channels and status posts
// (and a row with no chat) are not conversations.
// Only the (chat, id) pairs `touched` names are ranked: a pair with no version in the range can't have its chosen
// version there. Of a pair's versions, the latest with a text or a file, else the latest, ranked in one window (a
// correlated subquery per row took 51 s over a row copied 13,059 times). A message is deleted when a placeholder shares
// its chat, time and author (the archive's `deleted` view, joined here from the placeholders once).
function windowSqlOf(db: Database, touched: string, chosen: string) {
  const hasCalls = hasPhoneCallsTable(db);
  return `with gone as materialized (select distinct chat, at, fromMe from messages where type = 14),
  touched as materialized (select distinct chat, id from messages
    where type not in (6, 14) and chat not like '%@newsletter' and chat not like '%@broadcast' and ${touched}),
  ranked as (select m.*, row_number() over (
      partition by m.chat, m.id order by (m.text <> '' or m.media <> '') desc, m.rowid desc) as n
    from touched t join messages m on m.chat = t.chat and m.id = t.id
    where m.type not in (6, 14))${
      hasCalls
        ? `,
  calls as (select c.chat, c.id, c.details, row_number() over (partition by c.chat, c.id order by c.seenAt desc) as n
    from touched t join phone_calls c on c.chat = t.chat and c.id = t.id)`
        : ""
    }
  select m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type,
    iif(m.type = 8, '', m.text) as text, iif(m.type = 8, m.text, '') as name, iif(m.type = 7, '', m.media) as media,
    g.at is not null as deleted, ${hasCalls ? "iif(m.type = 59, c.details)" : "null"} as call
  from ranked m
  left join gone g on g.chat = m.chat and g.at = m.at and g.fromMe = m.fromMe${
    hasCalls
      ? "\n  left join calls c on c.chat = m.chat and c.id = m.id and c.n = 1"
      : ""
  }
  where m.n = 1 and ${chosen}`;
}

/** The messages whose chosen version is at or after `?1`: the source's read, which `readArchived` bounds by `before`. */
export const whatsappReadSqlOf = (db: Database) =>
  windowSqlOf(db, "at >= ?1", "m.at >= ?1");

/** A page's cursor: the oldest message of the page before. */
interface PageCursor {
  at: string;
  id: string;
}

/**
 * A page of the chat kept under the keys `?2` (JSON), newest first, `?5` messages: only the pairs with a version at or
 * after the lower bound `?1` (and, before a cursor, at or before its `at`, `?3`) are ranked; a chosen version tied on the
 * cursor's `at` is compared on `id` (`?4`).
 */
export const whatsappPageSqlOf = (db: Database, isBefore: boolean) =>
  `${windowSqlOf(
    db,
    `chat in (select value from json_each(?2)) and at >= ?1${isBefore ? " and at <= ?3" : ""}`,
    `m.at >= ?1${isBefore ? " and (m.at < ?3 or (m.at = ?3 and m.id < ?4))" : ""}`
  )}
  order by m.at desc, m.id desc limit ?5`;

/**
 * Up to `limit` messages of the chat kept under `keys`, newest first, before `before` (an `at` tie compared on `id`).
 * Only the rows above a lower bound are ranked: the `at` of the `3 × limit`-th row before the cursor (versions and
 * placeholders inflate rows), doubled while ranking leaves fewer than `limit` messages, none once the chat has no more.
 */
export function readWhatsappPage(
  db: Database,
  keys: string[],
  limit: number,
  before?: PageCursor
): WhatsappRow[] {
  const probe = db.query<{ at: string }, [string, string | null, number]>(
    `select at from messages where chat in (select value from json_each(?1))${before ? " and at <= ?2" : ""}
     order by at desc limit 1 offset ?3`
  );
  const page = db.query<WhatsappRow, (string | number | null)[]>(
    whatsappPageSqlOf(db, Boolean(before))
  );
  const json = JSON.stringify(keys);
  for (let reach = 3 * limit; ; reach *= 2) {
    const lo = probe.get(json, before?.at ?? null, reach - 1)?.at;
    const rows = page.all(
      lo ?? "",
      json,
      before?.at ?? null,
      before?.id ?? null,
      limit
    );
    if (rows.length >= limit || lo === undefined) {
      return rows;
    }
  }
}
