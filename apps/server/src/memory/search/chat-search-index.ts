import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { digest } from "../../core/hash";
import { LIFE_STATE_DIR } from "../../core/paths";
import { openWritable, readOnlyKept } from "../../core/sqlite";
import type { MessagingReads } from "../../sources/shared/contract";
import type { ChangeCursor, ChatMessage } from "../../wire/chat-message";
import { ChatCursor } from "../../wire/chat-message";
import { chatMessagesShownOf } from "../corrections/chat-deletions";
import type { Deletions } from "../corrections/deletions";
import { parseRef } from "../refs/refs";

// The chat search index (glossary): every chat message's shown text, rebuildable (delete the file), never memory, kept
// out of exports. Only messaging sources fill it, so Life's own output never enters it. It holds no chat marks: his
// hidden messages are dropped by the caller at read. `secure_delete` and an `optimize` after each deletion re-index keep
// cut words out of free pages. Its `cursors` duplicate `chat-changes.sqlite`'s on purpose: each derived file rebuilds alone.

export const ChatSearchCursor = ChatCursor.extend({
  n: z.number().int().optional(),
});

const INDEX_VERSION = 2;
export const CHAT_SEARCH = join(LIFE_STATE_DIR, "chat-search.sqlite");

// `messages` keys each indexed message (an FTS table's unindexed columns can't be looked up without a scan); `hits` and
// `hits_thai` hold its text under the same rowid. `in_place`: each in-place chat's fingerprint as last indexed.
const SCHEMA = `create table if not exists messages (n integer primary key, source text not null, chat text not null,
  id text not null, at text not null, unique (id, source));
create index if not exists messages_by_at on messages (at, id);
create index if not exists messages_by_chat on messages (source, chat);
create virtual table if not exists hits using fts5(text, tokenize = 'unicode61 remove_diacritics 2', prefix = '1 2 3');
create virtual table if not exists hits_thai using fts5(text, tokenize = 'trigram');
create table if not exists cursors (source text primary key, cursor text not null);
create table if not exists in_place (source text not null, chat text not null, fingerprint text not null,
  primary key (source, chat));
create table if not exists applied (digest text not null)`;

/** A source the index reads: its name and its messaging reads. */
export interface IndexedSource {
  messaging: MessagingReads;
  name: string;
}

const THAI = /[฀-๿]/;
const OPEN = "\u0002";
const CLOSE = "\u0003";
const WHITESPACE = /\s+/;
/** `text` without Life's own snippet marks, stripped from message text before it is indexed. */
const unmarked = (text: string) =>
  text.replaceAll(OPEN, "").replaceAll(CLOSE, "");
const IN_PLACE_DAYS = 7;
const PAGE = 200;

function openIndex(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = openWritable(path, 30_000);
  db.run("pragma secure_delete = on");
  if (
    db.query<{ user_version: number }, []>("pragma user_version").get()
      ?.user_version !== INDEX_VERSION
  ) {
    for (const table of [
      "messages",
      "hits",
      "hits_thai",
      "cursors",
      "in_place",
      "applied",
    ]) {
      db.run(`drop table if exists ${table}`);
    }
    db.run("vacuum");
    db.run(`pragma user_version = ${INDEX_VERSION}`);
  }
  db.run(SCHEMA);
  return db;
}

const optimize = (db: Database) => {
  db.run("insert into hits(hits) values ('optimize')");
  db.run("insert into hits_thai(hits_thai) values ('optimize')");
};

function unindex(db: Database, n: number) {
  db.query("delete from hits where rowid = ?").run(n);
  db.query("delete from hits_thai where rowid = ?").run(n);
  db.query("delete from messages where n = ?").run(n);
}

/** Millisecond buckets leave room for ties; an overflowing instant shifts later labels without losing a row. */
function searchRowidOf(db: Database, at: string, old?: number) {
  const base = Date.parse(at) * 1000;
  const latest = db
    .query<{ n: number | null }, [string]>(
      "select max(n) as n from messages where at = ?"
    )
    .get(at)?.n;
  let n = old ?? Math.max(base, (latest ?? base - 1) + 1);
  for (;;) {
    const next = db
      .query<{ n: number; at: string }, [number]>(
        "select n, at from messages where n >= ? order by n limit 1"
      )
      .get(n);
    if (!next || Date.parse(next.at) > Date.parse(at)) {
      break;
    }
    n =
      (db
        .query<{ n: number }, [string]>(
          "select max(n) as n from messages where at = ?"
        )
        .get(next.at)?.n ?? next.n) + 1;
  }
  if (!Number.isSafeInteger(n)) {
    throw new Error("Search index instant exceeds its rowid range");
  }
  if (db.query("select 1 from messages where n = ?").get(n)) {
    for (const row of db
      .query<{ n: number }, [number]>(
        "select n from messages where n >= ? order by n desc"
      )
      .all(n)) {
      db.query("update hits set rowid = ? where rowid = ?").run(
        row.n + 1,
        row.n
      );
      db.query("update hits_thai set rowid = ? where rowid = ?").run(
        row.n + 1,
        row.n
      );
      db.query("update messages set n = ? where n = ?").run(row.n + 1, row.n);
    }
  }
  return n;
}

/** Writes `id`'s row as `m` shows now (deletions applied): replaced, or gone when the message is gone or has no text. */
function indexMessage(
  db: Database,
  source: string,
  id: string,
  m: ChatMessage | undefined,
  d: Deletions
) {
  const old = db
    .query<{ n: number; at: string }, [string, string]>(
      "select n, at from messages where id = ? and source = ?"
    )
    .get(id, source);
  if (old) {
    unindex(db, old.n);
  }
  const shown = m && chatMessagesShownOf(source, [m], d)[0];
  const text = unmarked(shown?.text ?? "");
  if (!(shown && text.trim())) {
    return;
  }
  const n = searchRowidOf(
    db,
    shown.at,
    old?.at === shown.at ? old.n : undefined
  );
  db.query(
    "insert into messages (n, source, chat, id, at) values (?, ?, ?, ?, ?)"
  ).run(n, source, shown.chat, id, shown.at);
  db.query("insert into hits (rowid, text) values (?, ?)").run(n, text);
  if (THAI.test(text)) {
    db.query("insert into hits_thai (rowid, text) values (?, ?)").run(n, text);
  }
}

/** A message the index holds, by its source, chat key as stored and read id. */
interface IndexedRow {
  chat: string;
  id: string;
  source: string;
}

/** One message read back from its source now; none when its chat no longer holds it. */
const readMessage = (m: MessagingReads, chat: string, id: string) =>
  m.page(chat, { around: id }, 1).find((x) => x.id === id);

/**
 * Reads an indexed row's message back from its source now, its stored chat key folded by the source's key rule (read
 * once per source per call); none when its source is not given or its chat no longer holds it.
 */
function readerOf(sources: readonly IndexedSource[]) {
  const byName = new Map(sources.map((s) => [s.name, s.messaging]));
  const keyRules = new Map<string, (key: string) => string>();
  return (row: IndexedRow) => {
    const m = byName.get(row.source);
    if (!m) {
      return;
    }
    const keyOf = keyRules.get(row.source) ?? m.readChatKeyOf();
    keyRules.set(row.source, keyOf);
    return readMessage(m, keyOf(row.chat), row.id);
  };
}

/** Drops every row, cursor and fingerprint of a source no longer given (turned off): its text is no longer Life's to search. */
function dropTurnedOff(db: Database, sources: readonly IndexedSource[]) {
  const on = new Set(sources.map((s) => s.name));
  const off = db
    .query<{ source: string }, []>("select source from cursors")
    .all()
    .filter((r) => !on.has(r.source));
  if (!off.length) {
    return;
  }
  db.transaction(() => {
    for (const { source } of off) {
      for (const { n } of db
        .query<{ n: number }, [string]>(
          "select n from messages where source = ?"
        )
        .all(source)) {
        unindex(db, n);
      }
      db.query("delete from cursors where source = ?").run(source);
      db.query("delete from in_place where source = ?").run(source);
    }
  })();
  optimize(db);
}

const deletionsDigestOf = (d: Deletions) =>
  digest(
    "sha256",
    JSON.stringify([
      [...d.refs].sort(),
      [...d.cuts].sort(([a], [b]) => a.localeCompare(b)),
    ]),
    16
  );

/** When his deletions changed since the index last applied them: re-indexes every message they name, then `optimize`. */
function reindexDeleted(
  db: Database,
  sources: readonly IndexedSource[],
  d: Deletions
) {
  const now = deletionsDigestOf(d);
  const applied = db
    .query<{ digest: string }, []>("select digest from applied")
    .get()?.digest;
  if (applied === now) {
    return;
  }
  const rowsOf = (ref: string) => {
    const r = parseRef(ref);
    return "error" in r || r.kind !== "message"
      ? db
          .query<IndexedRow, [string]>(
            "select source, chat, id from messages where id = ?"
          )
          .all(ref)
      : db
          .query<IndexedRow, [string, string]>(
            "select source, chat, id from messages where id = ? and source = ?"
          )
          .all(r.message, r.source);
  };
  const named = [...d.refs, ...d.cuts.keys()].flatMap(rowsOf);
  const readBack = readerOf(sources);
  const read = named.map((row) => ({ ...row, message: readBack(row) }));
  db.transaction(() => {
    for (const r of read) {
      indexMessage(db, r.source, r.id, r.message, d);
    }
    db.run("delete from applied");
    db.query("insert into applied values (?)").run(now);
  })();
  optimize(db);
}

/** An in-place store's chats whose fingerprint moved: their last 7 days of messages, read back to index again. */
function readInPlaceMoved(db: Database, s: IndexedSource) {
  const prints = s.messaging.inPlace?.();
  if (!prints) {
    return { messages: [], prints: [] };
  }
  const stored = new Map(
    db
      .query<{ chat: string; fingerprint: string }, [string]>(
        "select chat, fingerprint from in_place where source = ?"
      )
      .all(s.name)
      .map((r) => [r.chat, r.fingerprint])
  );
  const moved = [...prints].filter(([chat, p]) => stored.get(chat) !== p);
  const since = new Date(clock().getTime() - IN_PLACE_DAYS * DAY).toISOString();
  const messages = moved.flatMap(([chat]) => {
    const out: ChatMessage[] = [];
    let before: ChatCursor | undefined;
    for (;;) {
      const page = s.messaging.page(chat, before ? { before } : {}, PAGE);
      const recent = page.filter((m) => m.at >= since);
      out.push(...recent);
      const last = page.at(-1);
      if (!last || recent.length < page.length || page.length < PAGE) {
        return out;
      }
      before = { at: last.at, id: last.id };
    }
  });
  return { messages, prints: moved };
}

/**
 * One pass over the index: drops sources turned off, re-indexes what changed deletions name, then reads one slice of
 * each source's rows past its cursor (`changed`, at most `CHANGED_SLICE` per table) and its in-place chats that moved,
 * each source in its own transaction with its cursor. `isDone` once no cursor moved: the first build calls it again,
 * yielding between slices, until then; at rest a pass reads no row.
 */
export function indexChatsOnce(
  sources: readonly IndexedSource[],
  d: Deletions,
  path = CHAT_SEARCH
): { isDone: boolean; rows: number } {
  const db = openIndex(path);
  try {
    dropTurnedOff(db, sources);
    reindexDeleted(db, sources, d);
    let rows = 0;
    let isDone = true;
    for (const s of sources) {
      const stored = db
        .query<{ cursor: string }, [string]>(
          "select cursor from cursors where source = ?"
        )
        .get(s.name);
      const from: ChangeCursor = stored ? JSON.parse(stored.cursor) : {};
      const next = s.messaging.changed(from);
      const changed = next.messages.map((x) => ({
        id: x.id,
        message: readMessage(s.messaging, x.chat, x.id),
      }));
      const inPlace = readInPlaceMoved(db, s);
      db.transaction(() => {
        for (const c of changed) {
          indexMessage(db, s.name, c.id, c.message, d);
        }
        for (const m of inPlace.messages) {
          indexMessage(db, s.name, m.id, m, d);
        }
        for (const [chat, p] of inPlace.prints) {
          db.query("insert or replace into in_place values (?, ?, ?)").run(
            s.name,
            chat,
            p
          );
        }
        db.query("insert or replace into cursors values (?, ?)").run(
          s.name,
          JSON.stringify(next.to)
        );
      })();
      rows += changed.length + inPlace.messages.length;
      if (JSON.stringify(next.to) !== JSON.stringify(from)) {
        isDone = false;
      }
    }
    return { isDone, rows };
  } finally {
    db.close();
  }
}

/**
 * A query as FTS5 words, never syntax: split on whitespace, each token an FTS5 string (`"` doubled inside), joined by
 * spaces (all must match). So `"`, `-`, `*`, `:`, parentheses and `NEAR` are words.
 */
const ftsQueryOf = (tokens: readonly string[], prefix: boolean) =>
  tokens
    .map(
      (t, i) =>
        `"${t.replaceAll('"', '""')}"${prefix && i === tokens.length - 1 ? "*" : ""}`
    )
    .join(" ");

/** `text` with every occurrence of `tokens` marked `\u0002…\u0003`, cut to a window from a little before the first. */
function snippetOf(text: string, tokens: readonly string[]) {
  const marked = tokens.reduce(
    (t, token) => t.split(token).join(`${OPEN}${token}${CLOSE}`),
    text
  );
  const first = marked.indexOf(OPEN);
  const from = Math.max(0, first - 30);
  return (from > 0 ? "…" : "") + marked.slice(from, from + 160);
}

/** One hit as the index found it, read back from its source and shown now. */
export interface ChatSearchHit {
  message: ChatMessage;
  snippet: string;
  source: string;
}

interface IndexRow extends IndexedRow {
  at: string;
  n: number;
  snippet: string;
  text: string;
}

/** The keys `chat` (canonical) is stored under in the index: every stored key of `source` its key rule folds to `chat`. */
function storedKeysOf(
  db: Database,
  m: MessagingReads,
  source: string,
  chat: string
) {
  const keyOf = m.readChatKeyOf();
  return db
    .query<{ chat: string }, [string]>(
      "select distinct chat from messages where source = ?"
    )
    .all(source)
    .map((r) => r.chat)
    .filter((key) => keyOf(key) === chat);
}

/** One source read for all its shown candidates; fakes without a batch reader retain their ordinary page contract. */
function readSearchMessages(
  sources: readonly IndexedSource[],
  rows: IndexRow[]
) {
  const checked = new Map<string, ChatMessage>();
  for (const source of sources) {
    const keyOf = source.messaging.readChatKeyOf();
    const wanted = rows
      .filter((r) => r.source === source.name)
      .map((r) => ({ chat: keyOf(r.chat), id: r.id }));
    if (!wanted.length) {
      continue;
    }
    const messages = source.messaging.messagesById
      ? source.messaging.messagesById(wanted)
      : wanted.flatMap(
          (r) => readMessage(source.messaging, r.chat, r.id) ?? []
        );
    for (const m of messages) {
      checked.set(JSON.stringify([source.name, m.id]), m);
    }
  }
  return checked;
}

/** A cursor's current row label, falling back to its saved label if the row has since gone. */
function searchCursorRowidOf(
  db: Database,
  before: z.infer<typeof ChatSearchCursor>
) {
  return (
    db
      .query<{ n: number }, [string, string]>(
        "select n from messages where at = ? and id = ? limit 1"
      )
      .get(before.at, before.id)?.n ??
    before.n ??
    Date.parse(before.at) * 1000
  );
}

/**
 * Chat messages holding every word of `q`, newest first by `(at, id)`, `limit` at a time before `before`. A Thai query
 * reads `hits_thai` (by trigram; a word of 1 or 2 characters by substring, as trigram needs 3), any other `hits`. Each
 * hit is read back from its source and dropped unless its shown text is still the indexed text (so a message gone,
 * deleted, cut or edited since the last pass is never answered, nor its snippet printed); a chat scope matches every
 * key the chat is stored under, folded by its source's key rule; `earlier` is the last indexed row read, so no page skips or repeats one.
 */
export function searchChatIndex(
  q: string,
  sources: readonly IndexedSource[],
  d: Deletions,
  at: {
    before?: z.infer<typeof ChatSearchCursor>;
    chat?: { chat: string; source: string };
  } = {},
  limit = 30,
  path = CHAT_SEARCH
): { earlier: z.infer<typeof ChatSearchCursor> | null; hits: ChatSearchHit[] } {
  const tokens = unmarked(q).split(WHITESPACE).filter(Boolean);
  const names = sources.map((s) => s.name);
  if (!(tokens.length && names.length && existsSync(path))) {
    return { earlier: null, hits: [] };
  }
  const table = THAI.test(q) ? "hits_thai" : "hits";
  const isSubstring =
    table === "hits_thai" && tokens.some((t) => [...t].length < 3);
  const where = [
    isSubstring
      ? tokens.map(() => "instr(t.text, ?) > 0").join(" and ")
      : `${table} match ?`,
    `m.source in (${names.map(() => "?").join(", ")})`,
  ];
  const params: (string | number)[] = [
    ...(isSubstring ? tokens : [ftsQueryOf(tokens, table === "hits")]),
    ...names,
  ];
  const db = readOnlyKept(path);
  if (
    !db ||
    db.query<{ user_version: number }, []>("pragma user_version").get()
      ?.user_version !== INDEX_VERSION
  ) {
    return { earlier: null, hits: [] };
  }
  if (at.before) {
    const n = searchCursorRowidOf(db, at.before);
    where.push("t.rowid < ?");
    params.push(n);
  }
  const snippet = isSubstring
    ? "t.text"
    : `snippet(${table}, 0, char(2), char(3), '…', 16)`;
  if (at.chat) {
    const scoped = sources.find((s) => s.name === at.chat?.source);
    const keys = scoped
      ? storedKeysOf(db, scoped.messaging, scoped.name, at.chat.chat)
      : [];
    if (!keys.length) {
      return { earlier: null, hits: [] };
    }
    where.push(
      `m.source = ? and m.chat in (${keys.map(() => "?").join(", ")})`
    );
    params.push(at.chat.source, ...keys);
  }
  const rows = db
    .query<IndexRow, (string | number)[]>(
      `select m.n, m.source, m.chat, m.id, m.at, t.text, ${snippet} as snippet
          from ${table} t join messages m on m.n = t.rowid
          where ${where.join(" and ")} order by t.rowid desc limit ?`
    )
    .all(...params, limit);
  const checked = readSearchMessages(sources, rows);
  const hits = rows.flatMap((r): ChatSearchHit[] => {
    const read = checked.get(JSON.stringify([r.source, r.id]));
    const shown = read && chatMessagesShownOf(r.source, [read], d)[0];
    return shown && unmarked(shown.text) === r.text
      ? [
          {
            message: shown,
            snippet: isSubstring ? snippetOf(r.text, tokens) : r.snippet,
            source: r.source,
          },
        ]
      : [];
  });
  const last = rows.at(-1);
  return {
    earlier:
      rows.length === limit && last
        ? { at: last.at, id: last.id, n: last.n }
        : null,
    hits,
  };
}

const NAMED_MAX = 5;

/** Of `chats`, at most 5 whose name holds `q` (case aside), in the order given. Pure. */
export function chatsNamedOf<C extends { name: string | null }>(
  q: string,
  chats: readonly C[]
): C[] {
  const want = q.trim().toLocaleLowerCase();
  return want
    ? chats
        .filter((c) => c.name?.toLocaleLowerCase().includes(want))
        .slice(0, NAMED_MAX)
    : [];
}
