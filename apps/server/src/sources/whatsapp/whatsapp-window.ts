import type { Database } from "bun:sqlite";

import { byInstant } from "../../core/clock";
import type { Row } from "../archive/archived";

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

/** The row types no chat page or list shows. */
export const HIDDEN = "(6, 10, 14, 51, 66)";

// Type 6 is a group event (JSON, ids), 7 a link (its media is the preview), 8 a document (its text is the file name),
// 14 the "deleted" placeholder, 59 a call (its details in `phone_calls`, the latest copy). Channels and status posts
// (and a row with no chat) are not conversations.
// Messaging also leaves out WhatsApp's own local rows, which hold nothing anyone wrote (`HIDDEN`, counted beside the
// bridge's own copy on 23 Dec 2026): 10 (its text, if any, a JID, a contact's name or a message id), 51 (bursts under his own name the bridge never saw),
// 66 (an album's header: its pictures are messages of their own).
// Only the (chat, id) pairs `touched` names are ranked: a pair with no version in the range can't have its chosen
// version there. Of a pair's versions, the latest with a text or a file, else the latest, ranked in one window (a
// correlated subquery per row took 51 s over a row copied 13,059 times). A message is deleted by target stanza for bridge placeholders, by
// chat, time and direction for native ones (the archive's `deleted` view), joined here once from the placeholders of the chats touched.
function windowSqlOf(
  db: Database,
  touched: string,
  chosen: string,
  touchedSql?: string,
  hidden = "(6, 14)"
) {
  const hasCalls = hasPhoneCallsTable(db);
  return `with touched as materialized (${
    touchedSql ??
    `select distinct +chat as chat, +id as id from messages
    where type not in ${hidden} and chat not like '%@newsletter' and chat not like '%@broadcast' and ${touched}`
  }),
  gone as materialized (select distinct g.chat, g.at, g.fromMe
    from touched t cross join messages m on m.chat = t.chat and m.id = t.id
      cross join messages g on g.chat = m.chat and g.at = m.at and g.fromMe = m.fromMe
    where g.type = 14 and g.id not glob 'bridge-delete:*'),
  targeted as materialized (select distinct t.chat, t.id
    from touched t cross join messages g on g.chat = t.chat and g.id = 'bridge-delete:' || t.id
    where g.type = 14),
  ranked as (select m.*, row_number() over (
      partition by m.chat, m.id order by (m.text <> '' or m.media <> '') desc, m.rowid desc) as n
    from touched t cross join messages m on m.chat = t.chat and m.id = t.id
    where m.type not in ${hidden})${
      hasCalls
        ? `,
  calls as (select c.chat, c.id, c.details, row_number() over (partition by c.chat, c.id order by c.seenAt desc) as n
    from touched t cross join phone_calls c on c.chat = t.chat and c.id = t.id)`
        : ""
    }
  select m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type,
    iif(m.type = 8, '', m.text) as text, iif(m.type = 8, m.text, '') as name, iif(m.type = 7, '', m.media) as media,
    (g.at is not null or d.id is not null) as deleted, ${hasCalls ? "iif(m.type = 59, c.details)" : "null"} as call
  from ranked m
  left join gone g on g.chat = m.chat and g.at = m.at and g.fromMe = m.fromMe
  left join targeted d on d.chat = m.chat and d.id = m.id${
    hasCalls
      ? "\n  left join calls c on c.chat = m.chat and c.id = m.id and c.n = 1"
      : ""
  }
  where m.n = 1 and ${chosen}`;
}

/** The messages whose chosen version is at or after `?1`: the source's read, which `readArchived` bounds by `before`. */
export const whatsappReadSqlOf = (
  db: Database,
  scope?: { hasBefore: boolean; hasChats: boolean }
): string => {
  if (scope?.hasChats !== true) {
    const bound =
      scope?.hasBefore === true ? "at >= ?1 and at < ?2" : "at >= ?1";
    return windowSqlOf(db, bound, "m.at >= ?1");
  }
  const bound = scope.hasBefore
    ? "chat in (select value from json_each(?2)) and at >= ?1 and at < ?3"
    : "chat in (select value from json_each(?2)) and at >= ?1";
  return windowSqlOf(db, bound, "m.at >= ?1");
};

/** Exact stored chat/id pairs in `?1`, chosen with the same version and deletion rules as a page. */
export const whatsappMessagesSqlOf = (db: Database) =>
  windowSqlOf(
    db,
    "1",
    "1",
    `select distinct m.chat, m.id from json_each(?1) wanted cross join messages m
    on m.chat = json_extract(wanted.value, '$.chat') and m.id = json_extract(wanted.value, '$.id')
    where m.type not in ${HIDDEN} and m.chat not like '%@newsletter' and m.chat not like '%@broadcast'`,
    HIDDEN
  );

/** A page's cursor: a message's instant and id. */
interface PageCursor {
  at: string;
  id: string;
}

/** Which side of a cursor a page reads: `before` newest first, `after` oldest first; `isInclusive` takes the cursor's message too. */
export interface WhatsappPageSide {
  cursor?: PageCursor;
  direction: "before" | "after";
  isInclusive?: boolean;
}

/**
 * A page of the chat kept under the keys `?2` (JSON), `?5` messages from the cursor (`?3` its `at`, `?4` its id, an `at`
 * tie compared on `id`): only the pairs with a version between the cursor and the far bound `?1` are ranked.
 */
export const whatsappPageSqlOf = (db: Database, side: WhatsappPageSide) => {
  const isBefore = side.direction === "before";
  const far = isBefore ? "at >= ?1" : "at <= ?1";
  const op = isBefore ? "<" : ">";
  const tie = `${op}${side.isInclusive === true ? "=" : ""}`;
  return `${windowSqlOf(
    db,
    `chat = ?2 and ${far}${side.cursor ? ` and at ${op}= ?3` : ""}`,
    `m.${far}${side.cursor ? ` and (m.at ${op} ?3 or (m.at = ?3 and m.id ${tie} ?4))` : ""}`,
    undefined,
    HIDDEN
  )}
  order by ${isBefore ? "m.at desc, m.id desc" : "m.at, m.id"} limit ?5`;
};

/**
 * Up to `limit` messages of the chat kept under `keys` from a cursor (newest first `before`, oldest first `after`). Only
 * the rows up to a far bound are ranked: the `at` of the `limit`-th row from the cursor (versions and placeholders
 * inflate rows), doubled while ranking leaves fewer than `limit` messages, none once the chat has no more.
 */
export function readWhatsappPage(
  db: Database,
  keys: string[],
  limit: number,
  side: WhatsappPageSide = { direction: "before" }
): WhatsappRow[] {
  const isBefore = side.direction === "before";
  const probe = db.query<{ at: string }, [string, string | null, number]>(
    `select at from messages where chat = ?1${
      side.cursor ? ` and at ${isBefore ? "<=" : ">="} ?2` : ""
    } order by at ${isBefore ? "desc" : "asc"} limit 1 offset ?3`
  );
  const page = db.query<WhatsappRow, (string | number | null)[]>(
    whatsappPageSqlOf(db, side)
  );
  const farDefault = side.direction === "before" ? "" : "\uFFFF";
  const combined = keys.flatMap((key) => {
    for (let reach = limit; ; reach *= 2) {
      const far = probe.get(key, side.cursor?.at ?? null, reach - 1)?.at;
      const rows = page.all(
        far ?? farDefault,
        key,
        side.cursor?.at ?? null,
        side.cursor?.id ?? null,
        limit
      );
      if (rows.length >= limit || far === undefined) {
        return rows;
      }
    }
  });
  return combined
    .sort((a, b) => {
      const left = String(a.id);
      const right = String(b.id);
      const order =
        byInstant(a.at, b.at) || Number(left > right) - Number(left < right);
      return isBefore ? -order : order;
    })
    .slice(0, limit);
}
