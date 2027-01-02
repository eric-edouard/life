import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { CHANGED_SLICE } from "../../sources/shared/chat-reads";
import { chatMessage, fakeMessaging } from "../../test-data/messaging-fake";
import type { Deletions } from "../corrections/deletions";
import { cutOf, NO_DELETIONS } from "../corrections/deletions";
import type { IndexedSource } from "./chat-search-index";
import {
  chatsNamedOf,
  indexChatsOnce,
  searchChatIndex,
} from "./chat-search-index";

// The chat search index (memory/search/chat-search-index.ts), over made-up chats.

const BEN = "33600000001@s.whatsapp.net";
const ANA = "33600000002@s.whatsapp.net";

const pathOf = () =>
  join(mkdtempSync(join(tmpdir(), "chat-search-")), "chat-search.sqlite");

/** An instant `n` minutes before now. */
const ago = (n: number) =>
  new Date(clock().getTime() - n * 60_000).toISOString();

function setUp(name = "whatsapp") {
  const fake = fakeMessaging([
    { chat: BEN, members: [BEN], name: "Ben" },
    { chat: ANA, members: [ANA], name: "Ana" },
  ]);
  const source: IndexedSource = { messaging: fake.reads, name };
  return { fake, path: pathOf(), source };
}

const ids = (r: ReturnType<typeof searchChatIndex>) =>
  r.hits.map((h) => h.message.id);

const countIn = (path: string, table: string) => {
  const db = new Database(path, { readonly: true });
  try {
    return (
      db.query<{ n: number }, []>(`select count(*) as n from ${table}`).get()
        ?.n ?? 0
    );
  } finally {
    db.close();
  }
};

test("the first build fills from each source's cursor and stores it; a new message adds only its row; at rest a pass reads 0 rows", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, { at: ago(10), id: "b1", text: "dinner on friday" });
  fake.add(ANA, { at: ago(9), id: "a1", text: "lunch maybe" });
  expect(indexChatsOnce([source], NO_DELETIONS, path)).toEqual({
    isDone: false,
    rows: 2,
  });
  expect(indexChatsOnce([source], NO_DELETIONS, path)).toEqual({
    isDone: true,
    rows: 0,
  });
  fake.add(BEN, { at: ago(1), id: "b2", text: "friday works" });
  expect(indexChatsOnce([source], NO_DELETIONS, path).rows).toBe(1);
  expect(
    ids(searchChatIndex("friday", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b2", "b1"]);
  expect(indexChatsOnce([source], NO_DELETIONS, path).rows).toBe(0);
});

test("an edit re-indexes its id: the old text no longer matches, the new one does, one row per id", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, { at: ago(10), id: "b1", text: "see you at noon" });
  indexChatsOnce([source], NO_DELETIONS, path);
  fake.edit(BEN, "b1", "see you at midnight");
  indexChatsOnce([source], NO_DELETIONS, path);
  expect(
    ids(searchChatIndex("noon", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual([]);
  expect(
    ids(searchChatIndex("midnight", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b1"]);
  expect(countIn(path, "messages")).toBe(1);
  expect(countIn(path, "hits")).toBe(1);
});

test("an in-place store's moved chat re-indexes its last 7 days", () => {
  const { fake, path } = setUp("imessage");
  let print = "1";
  const source: IndexedSource = {
    messaging: { ...fake.reads, inPlace: () => new Map([[BEN, print]]) },
    name: "imessage",
  };
  fake.add(BEN, { at: ago(10), id: "b1", text: "old words" });
  indexChatsOnce([source], NO_DELETIONS, path);
  // Edited in its row, which `changed` never sees.
  const [m] = fake.reads.page(BEN, { around: "b1" }, 1);
  if (m) {
    m.text = "new words";
  }
  print = "2";
  indexChatsOnce([source], NO_DELETIONS, path);
  expect(
    ids(searchChatIndex("new", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b1"]);
  expect(countIn(path, "messages")).toBe(1);
});

test("routing: Thai rows go to both tables and Thai queries read hits_thai, by trigram or, under 3 characters, by substring", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, { at: ago(5), id: "th", text: "สวัสดีครับ" });
  fake.add(BEN, { at: ago(4), id: "la", text: "hello there" });
  fake.add(BEN, { at: ago(3), id: "mix", text: "dinner ที่ร้าน" });
  indexChatsOnce([source], NO_DELETIONS, path);
  expect(countIn(path, "hits")).toBe(3);
  expect(countIn(path, "hits_thai")).toBe(2);
  const find = (q: string) =>
    ids(searchChatIndex(q, [source], NO_DELETIONS, {}, 30, path));
  expect(find("hello")).toEqual(["la"]);
  expect(find("dinner")).toEqual(["mix"]);
  expect(find("ร้าน")).toEqual(["mix"]);
  expect(find("วัส")).toEqual(["th"]);
  const short = searchChatIndex("ดี", [source], NO_DELETIONS, {}, 30, path);
  expect(ids(short)).toEqual(["th"]);
  expect(short.hits[0]?.snippet).toBe("สวัส\u0002ดี\u0003ครับ");
});

test("order: newest first; earlier pages 30 at a time with no gap or duplicate, also when a newer message lands", () => {
  const { fake, path, source } = setUp();
  for (let i = 0; i < 70; i += 1) {
    // Pairs share an instant: the id breaks the tie.
    fake.add(i % 2 ? BEN : ANA, {
      at: ago(200 - Math.floor(i / 2)),
      id: `m${String(i).padStart(2, "0")}`,
      text: `word ${i}`,
    });
  }
  indexChatsOnce([source], NO_DELETIONS, path);
  const seen: string[] = [];
  let before: { at: string; id: string } | undefined;
  let lastEarlier: unknown;
  for (let page = 0; page < 3; page += 1) {
    const r = searchChatIndex(
      "word",
      [source],
      NO_DELETIONS,
      { before },
      30,
      path
    );
    seen.push(...ids(r));
    if (page === 0) {
      fake.add(BEN, { at: ago(0), id: "new", text: "word new" });
      indexChatsOnce([source], NO_DELETIONS, path);
    }
    before = r.earlier ?? undefined;
    lastEarlier = r.earlier;
  }
  expect(lastEarlier).toBeNull();
  const all = Array.from(
    { length: 70 },
    (_, i) => `m${String(i).padStart(2, "0")}`
  );
  expect(seen).toEqual(all.toReversed());
});

test("search-hides-deleted-before-reindex: a hit is dropped at read before the next pass, which re-indexes its ref and runs optimize; no snippet prints a cut word", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, { at: ago(5), id: "g", text: "secret plan" });
  fake.add(BEN, { at: ago(4), id: "c", text: "meet at the harbour" });
  indexChatsOnce([source], NO_DELETIONS, path);
  const d: Deletions = {
    ...NO_DELETIONS,
    cuts: new Map([
      [
        "msg:whatsapp|c",
        [cutOf("msg:whatsapp|c", "meet at the harbour", 12, 19)],
      ],
    ]),
    refs: new Set(["msg:whatsapp|g"]),
  };
  const search = (q: string) => searchChatIndex(q, [source], d, {}, 30, path);
  const find = (q: string) => ids(search(q));
  expect(find("secret")).toEqual([]);
  expect(find("harbour")).toEqual([]);
  // Stale until the pass: its indexed text still holds the cut word.
  expect(find("meet")).toEqual([]);
  indexChatsOnce([source], d, path);
  expect(find("meet")).toEqual(["c"]);
  expect(search("meet").hits[0]?.snippet).not.toContain("harbour");
  expect(countIn(path, "messages")).toBe(1);
  const db = new Database(path, { readonly: true });
  try {
    expect(
      db.query("select 1 from hits where hits match 'harbour'").all()
    ).toEqual([]);
  } finally {
    db.close();
  }
  // Applied once: an unchanged digest re-indexes nothing.
  expect(indexChatsOnce([source], d, path).rows).toBe(0);
});

test("the index module imports nothing from host/ and reads no chat marks", () => {
  const code = readFileSync(
    join(import.meta.dir, "chat-search-index.ts"),
    "utf8"
  );
  expect(code).not.toContain('from "../host/');
  expect(code).not.toContain("chat-mark");
});

test("a source turned off loses its rows and cursor on the next pass", () => {
  const { fake, path, source } = setUp();
  const other = setUp("signal");
  fake.add(BEN, { at: ago(5), id: "b1", text: "picnic" });
  other.fake.add(ANA, { at: ago(4), id: "s1", text: "picnic too" });
  indexChatsOnce([source, other.source], NO_DELETIONS, path);
  expect(
    ids(
      searchChatIndex(
        "picnic",
        [source, other.source],
        NO_DELETIONS,
        {},
        30,
        path
      )
    )
  ).toEqual(["s1", "b1"]);
  indexChatsOnce([source], NO_DELETIONS, path);
  expect(countIn(path, "messages")).toBe(1);
  expect(countIn(path, "cursors")).toBe(1);
  expect(countIn(path, "hits")).toBe(1);
});

test("the first build runs in slices, its cursor stored after each, and resumes where it stopped", () => {
  const path = pathOf();
  const total = CHANGED_SLICE + 10;
  const slices: number[] = [];
  const source: IndexedSource = {
    messaging: {
      ...fakeMessaging([]).reads,
      changed: (from) => {
        const at = from.messages ?? 0;
        const to = Math.min(total, at + CHANGED_SLICE);
        slices.push(at);
        return {
          chats: [BEN],
          messages: Array.from({ length: to - at }, (_, i) => ({
            chat: BEN,
            id: `m${at + i}`,
          })),
          to: { messages: to },
        };
      },
      page: (chat, at) => [
        chatMessage({ at: ago(1), chat, id: `${at.around}`, text: "row" }),
      ],
    },
    name: "whatsapp",
  };
  expect(indexChatsOnce([source], NO_DELETIONS, path)).toEqual({
    isDone: false,
    rows: CHANGED_SLICE,
  });
  // The next pass (a new process too) reads on from the stored cursor.
  expect(indexChatsOnce([source], NO_DELETIONS, path)).toEqual({
    isDone: false,
    rows: 10,
  });
  expect(indexChatsOnce([source], NO_DELETIONS, path).isDone).toBe(true);
  expect(slices).toEqual([0, CHANGED_SLICE, total]);
  expect(countIn(path, "messages")).toBe(total);
});

test("chat-search-query-quoted: quotes, -, *, :, parentheses and NEAR are words, never FTS5 syntax", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, {
    at: ago(5),
    id: "b1",
    text: 'he said "near" - a (test): 5*3',
  });
  indexChatsOnce([source], NO_DELETIONS, path);
  for (const q of [
    '"',
    '"near',
    "-",
    "*",
    ":",
    "(",
    ")",
    "NEAR",
    "a -test",
    "test*",
    "x:y",
    "NEAR(a b)",
    "AND",
    "OR NOT",
  ]) {
    expect(() =>
      searchChatIndex(q, [source], NO_DELETIONS, {}, 30, path)
    ).not.toThrow();
  }
  expect(
    ids(searchChatIndex("near", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b1"]);
  expect(
    ids(searchChatIndex("(test):", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b1"]);
  expect(
    searchChatIndex("  ", [source], NO_DELETIONS, {}, 30, path).hits
  ).toEqual([]);
});

test("a hit whose message is gone from its store, or whose text changed unseen, is dropped at answer", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, { at: ago(5), id: "gone", text: "concert tickets" });
  fake.add(BEN, { at: ago(4), id: "changed", text: "concert tonight" });
  fake.add(BEN, { at: ago(3), id: "kept", text: "concert was great" });
  indexChatsOnce([source], NO_DELETIONS, path);
  fake.remove(BEN, "gone");
  const [m] = fake.reads.page(BEN, { around: "changed" }, 1);
  if (m) {
    m.text = "cinema tonight";
  }
  expect(
    ids(searchChatIndex("concert", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["kept"]);
});

test("whatsapp-lid-key-drift: a chat-scoped search finds rows stored under a @lid after it maps to a phone", () => {
  const LID = "123@lid";
  const fake = fakeMessaging([{ chat: LID, members: [LID], name: "Ben" }]);
  const path = pathOf();
  fake.add(LID, { at: ago(5), id: "m1", text: "boat trip sunday" });
  indexChatsOnce(
    [{ messaging: fake.reads, name: "whatsapp" }],
    NO_DELETIONS,
    path
  );
  // The bridge now maps the @lid to Ben's phone: the chat is read under BEN.
  const mapped: IndexedSource = {
    messaging: {
      ...fake.reads,
      page: (chat, at, limit) =>
        fake.reads.page(chat === BEN ? LID : chat, at, limit),
      readChatKeyOf: () => (key) => (key === LID ? BEN : key),
    },
    name: "whatsapp",
  };
  const scoped = (chat: string) =>
    ids(
      searchChatIndex(
        "boat",
        [mapped],
        NO_DELETIONS,
        { chat: { chat, source: "whatsapp" } },
        30,
        path
      )
    );
  expect(scoped(BEN)).toEqual(["m1"]);
  expect(scoped(ANA)).toEqual([]);
});

test("chats are at most 5 name matches", () => {
  const chats = Array.from({ length: 8 }, (_, i) => ({
    name: `Climbing ${i}`,
  }));
  expect(
    chatsNamedOf("climb", [...chats, { name: null }, { name: "Ben" }])
  ).toEqual(chats.slice(0, 5));
  expect(chatsNamedOf(" ", chats)).toEqual([]);
});

test("a message holding <mark> and \\u0002 reads back with only Life's \\u0002…\\u0003 spans", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, {
    at: ago(5),
    id: "b1",
    text: "a <mark>bold</mark> \u0002trick\u0003 here",
  });
  indexChatsOnce([source], NO_DELETIONS, path);
  const [hit] = searchChatIndex(
    "trick",
    [source],
    NO_DELETIONS,
    {},
    30,
    path
  ).hits;
  expect(hit?.snippet).toBe("a <mark>bold</mark> \u0002trick\u0003 here");
});

test("search-prefix-and-batch: the last token matches a prefix and each source is read once", () => {
  const { fake, path, source } = setUp();
  fake.add(BEN, { at: ago(1), id: "b1", text: "hello world" });
  fake.add(ANA, { at: ago(2), id: "a1", text: "hello friend" });
  indexChatsOnce([source], NO_DELETIONS, path);
  let batches = 0;
  source.messaging.messagesById = (wanted) => {
    batches += 1;
    return wanted.flatMap((r) => fake.reads.page(r.chat, { around: r.id }, 1));
  };
  expect(
    ids(searchChatIndex("hel", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b1", "a1"]);
  expect(batches).toBe(1);
});

test("search-old-schema: an old derived index answers empty until the indexer rebuilds it", () => {
  const { fake, path, source } = setUp();
  const db = new Database(path);
  db.run("create table messages (id text)");
  expect(
    searchChatIndex("hello", [source], NO_DELETIONS, {}, 30, path).hits
  ).toEqual([]);
  db.close();
  fake.add(BEN, { at: ago(1), id: "b1", text: "hello" });
  indexChatsOnce([source], NO_DELETIONS, path);
  expect(
    ids(searchChatIndex("hello", [source], NO_DELETIONS, {}, 30, path))
  ).toEqual(["b1"]);
});

test("search-rowid-overflow: more than a thousand tied messages preserve neighbouring instants", () => {
  const { fake, path, source } = setUp();
  const time = Date.parse(ago(1));
  fake.add(BEN, {
    at: new Date(time + 1).toISOString(),
    id: "newer",
    text: "hello",
  });
  for (let i = 0; i < 1002; i += 1) {
    fake.add(BEN, {
      at: new Date(time).toISOString(),
      id: `tie${i}`,
      text: "hello",
    });
  }
  while (!indexChatsOnce([source], NO_DELETIONS, path).isDone) {
    /* index every slice */
  }
  const first = searchChatIndex("hel", [source], NO_DELETIONS, {}, 3, path);
  expect(first.hits[0]?.message.id).toBe("newer");
  expect(countIn(path, "messages")).toBe(1003);
});
