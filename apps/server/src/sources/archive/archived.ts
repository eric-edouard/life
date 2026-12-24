import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { MACHINE_DIR } from "../../core/platform";
import { openReadOnly, withReadOnlyDb } from "../../core/sqlite";
import type { SourceEvent, SourceFile } from "../../records/source";
import type {
  Holding,
  HoldingNoun,
  MessageAt,
  Newest,
  NewRow,
} from "../shared/contract";
import { NETWORKS } from "../shared/networks";
import {
  INCOMING_LIMIT,
  idPartsOf,
  PHONE_MARKS,
  stripDirectionMarks,
} from "../shared/normalize";

// Life's archive (apps/server/src/host/processes/archive.ts), read back read-only (its DDL and writes are `archive-store.ts`'s): WhatsApp and the bridges'
// chats, a message deleted for everyone with the text the archive kept, an edited one by its latest text; each version
// of a note as what it changed.

export const ARCHIVE = join(MACHINE_DIR, "archive");

/**
 * Touched (empty) when an archive copy of a chat or mail store wrote something new: the trigger for what reads new
 * messages (`onFileChange`). Never a copy that threw part-way, iMessage or Apple Mail (not archived): their readers' own
 * timers cover them.
 */
export const MESSAGES_ARRIVED = join(ARCHIVE, "messages.stamp");

/**
 * Touched (empty) when an archive copy wrote chat rows beside messages (chat reactions, stickers, message details) and
 * no message: a chat moved, but nothing new reaches units, so no unit build wakes.
 */
export const CHATS_CHANGED = join(ARCHIVE, "chats.stamp");

/**
 * Copy asks: `<source>.stamp` rewritten here asks the archive process to copy that one store now (`runArchiveLoop`).
 * Content-free, one file per source; only the archive copies.
 */
export const COPY_NOW_DIR = join(ARCHIVE, "copy-now");

/** One archive store's database (an archived source's name). */
export const archiveDb = (name: string, dir = ARCHIVE) =>
  join(dir, `${name}.sqlite`);

/** One archive copier's catch-up checkpoint file in `LIFE_STATE_DIR` (never inside the archive directory). */
export const archiveCheckpointPath = (name: string, dir = ARCHIVE) =>
  dir === ARCHIVE
    ? join(LIFE_STATE_DIR, `archive-${name}.json`)
    : join(
        LIFE_STATE_DIR,
        "archive-checkpoints",
        `${name}-${digest("sha256", dir, 16)}.json`
      );

/** What a store's table counts, for `holding`: a table's name is not always the word for what it holds. */
const NOUNS: Record<string, HoldingNoun> = {
  calls: "calls",
  events: "events",
  messages: "messages",
  versions: "notes",
};

/** What an archive holds: how many rows in `table` and the first, without reading message bodies. */
export function readArchivedHolding(
  name: string,
  table: string,
  dir = ARCHIVE
): Holding {
  const db = openReadOnly(archiveDb(name, dir));
  try {
    const r = db
      .query<{ at: string | null; count: number }, []>(
        `select min(at) as at, count(*) as count from "${table.replaceAll('"', '""')}"`
      )
      .get();
    return {
      count: r?.count ?? 0,
      earliest: r?.at ?? null,
      noun: NOUNS[table] ?? "items",
    };
  } finally {
    db.close();
  }
}

/**
 * A store's newest items: `sql` gives rows newest first, each its `at` and, for a store with parts, a `label`.
 */
export function newestArchived(
  name: SourceEvent["source"],
  sql: string,
  dir = ARCHIVE
): Newest {
  const db = openReadOnly(archiveDb(name, dir));
  try {
    const rows = db.query<{ at: string; label?: string }, []>(sql).all();
    return {
      at: rows[0]?.at ?? null,
      parts: rows.flatMap((r) =>
        r.label ? [{ at: r.at, label: r.label }] : []
      ),
    };
  } finally {
    db.close();
  }
}

/** A bridge's own tag after a name ("(WA)"), and an account id in parentheses ("(123@s.whatsapp.net)"): never shown. */
const NAME_NOISE = new RegExp(
  `\\s*\\((?:${["WA", "Signal", ...NETWORKS.map((n) => n.label)].join("|")}|[^()\\s]+@[^()\\s]+)\\)`,
  "g"
);
/** WhatsApp's own tag ("(WA)") and a WhatsApp account id in parentheses; never another network's tag or an email. */
const WA_NAME_NOISE = /\s*\((?:WA|\d+@(?:s\.whatsapp\.net|lid|g\.us))\)/g;
const DOWNLOAD_COPY = /\s*\(\d+\)$/;

/** ITU codes of one digit (1, 7) and of two; every other country code has three. */
const TWO_DIGIT_CODES =
  /^(?:2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;
const ONE_DIGIT_CODE = /^[17]/;
const PHONE = /^\+(\d{8,15})$/;

/** How many digits a number's country code takes (`TWO_DIGIT_CODES`). */
const codeLengthOf = (digits: string) => {
  if (ONE_DIGIT_CODE.test(digits)) {
    return 1;
  }
  return TWO_DIGIT_CODES.test(digits) ? 2 : 3;
};

/** Whether `name` is a bare international phone number (with or without grouping spaces/dashes). Pure. */
export const isPhoneNumber = (name: string): boolean =>
  PHONE.test(name.replace(PHONE_MARKS, ""));

/**
 * A bare phone number grouped to read ("+66800000000" gives "+66 80 000 0000"); any other name as it is.
 * ponytail: country code by ITU length and the rest as (n-7) 3 4, not each country's own grouping; a phone library
 * when a number reads wrong.
 */
export const shownPhoneOf = (name: string) => {
  const digits = PHONE.exec(name.replace(PHONE_MARKS, ""))?.[1];
  if (!digits) {
    return name;
  }
  const code = codeLengthOf(digits);
  const rest = digits.slice(code);
  const head = rest.length - 7;
  return [
    `+${digits.slice(0, code)}`,
    ...(head > 0 ? [rest.slice(0, head)] : []),
    rest.slice(Math.max(head, 0), -4),
    rest.slice(-4),
  ].join(" ");
};

/** A chat's name as stored, without direction marks; none when that leaves nothing. */
export const chatNameOf = (name: string | null | undefined) =>
  name ? stripDirectionMarks(name).trim() || null : null;

/**
 * A chat's name as he reads it (`chatNameOf`), without a bridge's tag or an account id, a bare "+" number grouped;
 * none when that leaves nothing. Only for chat names: a title or a subject keeps its own words.
 */
export const shownChatNameOf = (name: string | null | undefined) => {
  const clean = chatNameOf(name)?.replace(NAME_NOISE, "").trim();
  return clean ? shownPhoneOf(clean) : null;
};

/**
 * A WhatsApp chat's name for matching an export: direction marks, "(WA)" and a WhatsApp account id in parentheses
 * stripped, a download's trailing " (1)" stripped only from a phone number, a bare "+" number grouped, lowercased;
 * none when that leaves nothing. Other networks' tags stay so "Ana (LINE)" never matches "Ana".
 */
export const whatsappExportNameOf = (name: string | null | undefined) => {
  const clean = chatNameOf(name)?.replace(WA_NAME_NOISE, "").trim();
  if (clean === undefined || clean === "") {
    return null;
  }
  const bare = clean.replace(DOWNLOAD_COPY, "");
  const picked = bare !== clean && isPhoneNumber(bare) ? bare : clean;
  return shownPhoneOf(picked).toLowerCase();
};

interface ProvenTitleHit {
  at: string;
  name: string;
  rowid: number;
}

const isNewerTitleHit = (
  a: ProvenTitleHit,
  b: ProvenTitleHit | undefined
): boolean =>
  b === undefined || a.at > b.at || (a.at === b.at && a.rowid > b.rowid);

/**
 * Lazy newest-first lookup for one chat key via `(chat, at)` without a temp B-tree: stops at the first non-hidden
 * row with a displayable `chatName` (`at < before` and `seenAt < before`).
 */
const readKeyTitleBefore = (
  db: Database,
  chat: string,
  o: {
    beforeIso: string;
    extra: string;
    isHiddenId: (id: string) => boolean;
    source: SourceEvent["source"];
  }
): ProvenTitleHit | undefined => {
  const query = db.query<
    { at: string; id: number | string; name: string; rowid: number },
    [string, string]
  >(
    `select m.rowid, m.at, m.id, m.chatName as name from messages m
      where m.chat = ?1
        and m.at < ?2 and m.seenAt < ?2
        and m.chatName is not null and m.chatName != ''${o.extra}
      order by m.at desc, m.rowid desc`
  );
  try {
    for (const r of query.iterate(chat, o.beforeIso)) {
      const shown = shownChatNameOf(r.name);
      if (
        shown !== null &&
        !o.isHiddenId(archivedMessageId(o.source, chat, r.id))
      ) {
        return { at: r.at, name: shown, rowid: r.rowid };
      }
    }
    return undefined;
  } finally {
    query.finalize();
  }
};

/**
 * The newest archived `chatName` in `messages` proven before `before` (`at < before` and `seenAt < before`)
 * across `chats` (queried lazily per key via the `(chat, at)` index), skipping rows matching `isHiddenId`.
 */
const readArchivedTitleBefore = (
  db: Database,
  o: {
    before: Date;
    chats: readonly string[];
    extraSql?: string;
    isHiddenId: (id: string) => boolean;
    source: SourceEvent["source"];
  }
): string | undefined => {
  const extra =
    o.extraSql !== undefined && o.extraSql !== "" ? ` and ${o.extraSql}` : "";
  const beforeIso = o.before.toISOString();
  let best: ProvenTitleHit | undefined;
  for (const chat of o.chats) {
    const hit = readKeyTitleBefore(db, chat, {
      beforeIso,
      extra,
      isHiddenId: o.isHiddenId,
      source: o.source,
    });
    if (hit !== undefined && isNewerTitleHit(hit, best)) {
      best = hit;
    }
  }
  return best?.name;
};

/** Factory for `MessagingReads.titleBefore` over an archive store (`bridged-chats.ts`, `whatsapp-chats.ts`). */
export const archivedTitleReader =
  (o: {
    archive: string;
    chatsOf?: (chat: string) => readonly string[];
    extraSqlOf?: () => string;
    source: SourceEvent["source"];
  }): ((
    chat: string,
    before: Date,
    isHiddenId: (id: string) => boolean
  ) => string | undefined) =>
  (
    chat: string,
    before: Date,
    isHiddenId: (id: string) => boolean
  ): string | undefined =>
    withReadOnlyDb(
      archiveDb(o.source, o.archive),
      (db) =>
        readArchivedTitleBefore(db, {
          before,
          chats: o.chatsOf === undefined ? [chat] : o.chatsOf(chat),
          extraSql: o.extraSqlOf?.(),
          isHiddenId,
          source: o.source,
        }),
      undefined
    );

export interface Row {
  at: string;
  chat: string;
  chatName: string | null;
  deleted: number;
  fromMe: number;
  id: number | string;
  sender: string | null;
  text: string;
}

/**
 * The messages `sql` reads from `<archive>/<source>.sqlite` since `since`, as events, oldest first. `sender` turns the
 * sender the archive holds into a handle (a phone when known); `more` gives a row's files, and what only its source
 * knows of it (a text or a call of its own, a list's mail, his words to himself). Extra SQL bindings follow `since`.
 */
export function readArchived<R extends Row>(
  source: SourceEvent["source"],
  sql: string | ((db: Database) => string),
  since: Date,
  {
    archive,
    sender,
    more,
    before,
    bindings = [],
  }: {
    archive: string | Database;
    sender: (raw: string) => string;
    more: (r: R) => Partial<
      Pick<
        SourceEvent,
        | "account"
        | "bulk"
        | "marked"
        | "phoneCall"
        | "recipients"
        | "sendId"
        | "text"
      >
    > & {
      files: SourceFile[];
    };
    before?: Date;
    bindings?: SQLQueryBindings[];
  }
): SourceEvent[] {
  const db =
    typeof archive === "string"
      ? openReadOnly(archiveDb(source, archive))
      : archive;
  try {
    return db
      .query<R, SQLQueryBindings[]>(
        `select * from (${typeof sql === "string" ? sql : sql(db)}) where (? is null or at < ?)`
      )
      .all(
        since.toISOString(),
        ...bindings,
        before?.toISOString() ?? null,
        before?.toISOString() ?? null
      )
      .map((r): SourceEvent => ({
        at: r.at,
        chat: r.chat,
        chatName: chatNameOf(r.chatName) ?? undefined,
        ...(r.deleted ? { deleted: true } : {}),
        fromMe: r.fromMe === 1,
        id: archivedMessageId(source, r.chat, r.id),
        sender: r.fromMe ? "me" : sender(r.sender ?? ""),
        source,
        text: r.text,
        ...more(r),
      }))
      .sort((a, b) => a.at.localeCompare(b.at));
  } finally {
    if (typeof archive === "string") {
      db.close();
    }
  }
}

/** A message's id, as `readArchived` and `incomingArchived` both give it. */
export const archivedMessageId = (
  source: SourceEvent["source"],
  chat: string,
  id: number | string
) => `${source}:${chat}/${id}`;

/** When a message `readArchived` gives as `id` was written, its versions' first and last instants; none when the archive has no such message. */
export function readArchivedMessageAt(
  source: SourceEvent["source"],
  id: string,
  archive = ARCHIVE,
  atLastSlash = false
): MessageAt | undefined {
  const path = archiveDb(source, archive);
  const parts = idPartsOf(source, id, atLastSlash);
  if (!(parts && existsSync(path))) {
    return;
  }
  const db = openReadOnly(path);
  try {
    // A seek: every archive's messages are indexed by chat first.
    let at = db
      .query<{ first: string | null; last: string | null }, [string, string]>(
        "select min(at) as first, max(at) as last from messages where chat = ? and id = ?"
      )
      .get(parts.chat, parts.key);
    if (
      !at?.first &&
      db.query("select 1 from sqlite_master where name = 'reactions'").get()
    ) {
      at = db
        .query<{ first: string | null; last: string | null }, [string, string]>(
          "select min(at) as first, max(at) as last from reactions where chat = ? and eventId = ?"
        )
        .get(parts.chat, parts.key);
    }
    return at?.first && at.last
      ? { first: at.first, last: at.last }
      : undefined;
  } finally {
    db.close();
  }
}

/** Which of an archive's rows are arrivals, for a source whose rule is narrower: a condition on `m` and its values. */
export interface ArrivalRule {
  sql: string;
  values: (number | string)[];
}

/**
 * The messages `<archive>/<source>.sqlite` first wrote from row `from` on (`incoming`): the first row of each message,
 * `key` naming its version's column (an edit or a delete is a later row of the same key), ids as `readArchived` makes them.
 * An export row is no arrival: old messages an import wrote are left out. `readRule` is the source's own rule, read in
 * the same transaction.
 */
export function incomingArchived(
  source: SourceEvent["source"],
  key: "eventId" | "id",
  from: number | undefined,
  archive = ARCHIVE,
  limit = INCOMING_LIMIT,
  readRule?: (archive: string) => ArrivalRule | undefined
): { end: number; rows: NewRow[] } {
  const db = openReadOnly(archiveDb(source, archive));
  try {
    return db.transaction(() => {
      const end = db
        .query<{ end: number }, []>(
          "select coalesce(max(rowid), 0) + 1 as end from messages"
        )
        .get()?.end as number;
      const rule = readRule?.(archive);
      const rows = db
        .query<
          { at: string; chat: string; id: number | string; row: number },
          SQLQueryBindings[]
        >(
          `select m.rowid as row, m.chat, m.id, m.at from messages m
            where m.rowid >= ? and m.rowid < ? and not (${key === "eventId" ? EXPORT_ROW : EXPORT_ROW_ID})
              ${rule?.sql ?? ""}
              and m.rowid = (select min(x.rowid) from messages x
              where x.chat is m.chat and x.${key} = m.${key})
            order by m.rowid limit ?`
        )
        .all(from ?? null, end, ...(rule?.values ?? []), limit)
        .map((r) => ({
          at: r.at,
          id: archivedMessageId(source, r.chat, r.id),
          row: r.row,
        }));
      return { end, rows };
    })();
  } finally {
    db.close();
  }
}

/** An archive store in `dir`, opened read-only. */
export const openArchiveReadOnly = (name: string, dir = ARCHIVE) =>
  openReadOnly(archiveDb(name, dir));

/** An export row (docs/glossary.md): a message an export's import wrote into a Matrix-shaped archive, not one a copier saw arrive. */
export const EXPORT_ROW = "m.eventId like 'export:%'";
/** The same in an archive of its own shape, whose messages key on `id` (WhatsApp's, where an export's chat is one id). */
export const EXPORT_ROW_ID = "m.id like 'export:%'";

/**
 * A message version's own words (`text`) as SQL, from a Matrix-shaped archive: empty when they are only the name of one
 * of its files (`files`, the JSON its bridge's event gave). A Matrix file sent with no caption carries its name as its
 * text; a caption beside a name differs from it. Applied at read: the archive keeps the event's text. The files are as
 * `JSON.stringify` wrote them, so the name's own field is looked for as written, with no subquery per row: a quote
 * inside a value is escaped there, so nothing else can match.
 */
export const wordsSqlOf = (text: string, files: string): string =>
  `case when instr(${files}, '"fileName":' || json_quote(${text})) > 0 then '' else ${text} end`;

/**
 * From a Matrix-shaped archive (alias `m`): of each message's versions, the one `read` shows, the latest with a text or
 * not deleted (a photo has no text), with its latest files (`f`). Every reader of a shown message builds on it (`read`'s
 * `LATEST_VERSIONS`, Messaging's page): his cuts are offsets into this text, so a page and `read` must agree on it.
 */
export const SHOWN_VERSIONS = `from messages m left join files f on f.rowid = (select max(rowid) from files x
    where x.chat = m.chat and x.eventId = m.eventId)
  where m.rowid = (select max(x.rowid) from messages x
      where x.chat = m.chat and x.eventId = m.eventId and (x.text <> '' or not x.deleted))`;

/** The `deleted` view's rows of a shown message (alias `m`): it was deleted when there is one. */
export const DELETED_OF_SHOWN =
  "from deleted d where d.chat = m.chat and d.eventId = m.eventId";

/** `SHOWN_VERSIONS` as `read` takes them, from `?1` on; optional `chatFilter` bounds `touched` via `(chat, at)`. */
export const latestVersionsOf = (chatFilter?: string): string => {
  const scope =
    chatFilter === undefined ? "at >= ?1" : `${chatFilter} and at >= ?1`;
  return `with touched as materialized (
    select distinct +chat as chat, +eventId as eventId from messages where ${scope}
  ),
  latest_files as (
    select f.chat, f.eventId, f.files,
      row_number() over (partition by f.chat, f.eventId order by f.rowid desc) as n
    from touched t cross join files f on f.chat = t.chat and f.eventId = t.eventId
  ),
  has_deleted as materialized (
    select distinct m.chat, m.eventId
    from touched t
    cross join messages m on m.chat = t.chat and m.eventId = t.eventId
    cross join messages d on d.chat = m.chat and d.eventId = m.eventId and d.deleted = 1
    left join latest_files lf on lf.chat = m.chat and lf.eventId = m.eventId and lf.n = 1
    where m.deleted = 0 and (m.text <> '' or lf.chat is not null)
  ),
  ranked as (
    select m.rowid as rowid, m.*,
      row_number() over (partition by m.chat, m.eventId order by m.rowid desc) as n
    from touched t cross join messages m on m.chat = t.chat and m.eventId = t.eventId
    where (m.text <> '' or not m.deleted)
  )
  select m.id, m.chat, m.chatName, m.sender, m.fromMe, m.at, m.type, ${wordsSqlOf("m.text", "lf.files")} as text, lf.files,
    (hd.chat is not null) as deleted
  from ranked m
  left join latest_files lf on lf.chat = m.chat and lf.eventId = m.eventId and lf.n = 1
  left join has_deleted hd on hd.chat = m.chat and hd.eventId = m.eventId
  where m.n = 1 and m.at >= ?1`;
};

/** `SHOWN_VERSIONS` as `read` takes them, from `?1` on: materialized `touched` (seeks `messages_by_at` once the final migration adds it) + window ranking. */
export const LATEST_VERSIONS = latestVersionsOf();
