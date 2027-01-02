import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { IMESSAGE_STORE_SCHEMA } from "../../test-data/store-fixtures";
import { fromAppleS } from "../shared/normalize";
import { readImessage, toAppleNs } from "./imessage";
import { imessageEditCountOf, imessageMessaging } from "./imessage-chats";

// iMessage and SMS chats as Messaging reads them (sources/imessage/imessage-chats.ts), on a made-up Messages database.

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const ns = (minutes: number) => toAppleNs(new Date(T0 + minutes * 60_000));
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const BEN = "+33600000001";
const id = (guid: string) => `imessage:${guid}`;

/** An attributed body as Messages archives one, its string after `NSString`. */
const attributed = (text: string) => {
  const body = Buffer.from(text, "utf8");
  return Buffer.concat([
    Buffer.from("NSString"),
    Buffer.from([1, 0x94, 0x84, 1, 0x2b, body.length]),
    body,
  ]);
};
// Made up with `plutil -convert binary1`: `ec` holding every version, the first through the current ("See you at 8", "See you at 9", "See you at 9:30").
const SUMMARY = Buffer.from(
  "YnBsaXN0MDDRAQJSZWPRAwRRMKMFCg3SBgcICVFkUXQjQchwGoAAAABPEBpOU1N0cmluZwGUhAErDFNlZSB5b3UgYXQgONIGBwsMI0HIcBqeAAAATxAaTlNTdHJpbmcBlIQBKwxTZWUgeW91IGF0IDnSBgcODyNByHAavAAAAE8QHU5TU3RyaW5nAZSEASsPU2VlIHlvdSBhdCA5OjMwCAsOERMXHB4gKUZLVHF2fwAAAAAAAAEBAAAAAAAAABAAAAAAAAAAAAAAAAAAAACf",
  "base64"
);
// An `LPLinkMetadata` archive: title "Example", summary "A page", URL https://example.com/a.
const LINK = Buffer.from(
  "YnBsaXN0MDDTAQIDBAUIWSRhcmNoaXZlclQkdG9wWCRvYmplY3RzXxAPTlNLZXllZEFyY2hpdmVy0QYHVHJvb3SAAacJCg0UFRgZVSRudWxs0QsMXxAQcmljaExpbmtNZXRhZGF0YYAC0w4PEBESE1V0aXRsZVdzdW1tYXJ5U1VSTIADgAaABFdFeGFtcGxl0RYXW05TLnJlbGF0aXZlgAVfEBVodHRwczovL2V4YW1wbGUuY29tL2FWQSBwYWdlCA8ZHic5PEFDS1FUZ2lwdn6ChIaIkJOfobkAAAAAAAABAQAAAAAAAAAaAAAAAAAAAAAAAAAAAAAAwA==",
  "base64"
);

function setUp() {
  const path = join(mkdtempSync(join(tmpdir(), "imessage-chats-")), "chat.db");
  const db = new Database(path);
  db.run(IMESSAGE_STORE_SCHEMA);
  db.run(`    insert into handle values (1, '${BEN}');
    insert into chat (ROWID, chat_identifier, display_name) values (1, '${BEN}', ''), (2, '${BEN}', '');
    insert into chat_handle_join values (1, 1), (2, 1)`);
  let row = 0;
  /** A message at `minutes` in `chat` (1 its iMessage row, 2 its SMS row), its other columns given. */
  const add = (
    guid: string,
    minutes: number,
    text: string | null,
    columns: Record<string, string | number | bigint | Uint8Array | null> = {},
    chat = 1
  ) => {
    row += 1;
    const all = { date: ns(minutes), guid, ROWID: row, text, ...columns };
    db.run(
      `insert into message (${Object.keys(all).join(", ")}) values (${Object.keys(
        all
      )
        .map(() => "?")
        .join(", ")})`,
      Object.values(all)
    );
    db.run("insert into chat_message_join values (?, ?, ?)", [
      chat,
      row,
      ns(minutes),
    ]);
    return row;
  };
  const reads = imessageMessaging({ now: () => T0 + 3_600_000, path });
  return { add, db, path, reads };
}

test("imessage-tapback-is-chat-reaction: a tapback is a reaction on its message, never a chat message nor the chat's last", () => {
  const { add, path, reads } = setUp();
  add("g1", 1, "dinner?");
  add("t1", 2, "Liked “dinner?”", {
    associated_message_guid: "p:0/g1",
    associated_message_type: 2001,
    is_from_me: 1,
  });
  add("t2", 3, "Loved “dinner?”", {
    associated_message_guid: "p:0/g1",
    associated_message_type: 2000,
  });
  add("t3", 4, "Removed a heart", {
    associated_message_guid: "p:0/g1",
    associated_message_type: 3000,
  });
  add("t4", 5, "Reacted 🔥", {
    associated_message_emoji: "🔥",
    associated_message_guid: "bp:g1",
    associated_message_type: 2006,
  });
  const page = reads.page(BEN, {}, 10);
  expect(page).toHaveLength(1);
  expect(page).toMatchObject([
    {
      id: id("g1"),
      reactions: [
        { fromMe: true, key: "👍", sender: "me" },
        { fromMe: false, key: "🔥", sender: BEN },
      ],
    },
  ]);
  expect(reads.chatList(new Date(0)).map((c) => c.last.id)).toEqual([id("g1")]);
  // Memory reads structured tapbacks; removals never become a line. Messaging still folds removals on their targets.
  expect(
    readImessage(new Date(0), undefined, { names: new Map(), path }).map(
      (e) => [e.id, e.isReaction ?? false]
    )
  ).toEqual([[id("g1"), false], ...["t1", "t4"].map((g) => [id(g), true])]);
  expect(reads.changed({ message: 1 }).messages.map((m) => m.id)).toEqual([
    id("g1"),
  ]);
  // Its end, read at once, is where draining it stops.
  expect(reads.end()).toEqual(reads.changed({}).to);
});

test("chat-row-reaction-to-him: a tapback of theirs on his message after the last one, while it stands", () => {
  const { add, reads } = setUp();
  const tapback = (
    guid: string,
    minutes: number,
    on: string,
    type: number,
    columns: Record<string, string | number> = {}
  ) =>
    add(guid, minutes, "a tapback", {
      associated_message_guid: `p:0/${on}`,
      associated_message_type: type,
      handle_id: 1,
      ...columns,
    });
  const toHim = () =>
    reads
      .chatList(new Date(0))[0]
      ?.reactionsToHim.map((r) => [r.at, r.key, r.on, r.sender]);
  add("his", 1, "dinner at 8", { is_from_me: 1 });
  tapback("old", 2, "his", 2001);
  add("theirs", 3, "ok", { handle_id: 1 });
  // Older than the last message.
  expect(toHim()).toEqual([]);
  tapback("mine", 4, "theirs", 2000, { is_from_me: 1 });
  tapback("on-theirs", 5, "theirs", 2000);
  // His own; on someone else's message.
  expect(toHim()).toEqual([]);
  const before = reads.end();
  tapback("love", 6, "his", 2000);
  expect(toHim()).toEqual([[at(6), "❤️", id("his"), BEN]]);
  expect(reads.changed(before).chats).toEqual([BEN]);
  // Replaced by another emoji.
  tapback("unlove", 7, "his", 3000);
  tapback("fire", 8, "his", 2006, { associated_message_emoji: "🔥" });
  expect(toHim()).toEqual([[at(8), "🔥", id("his"), BEN]]);
  // Taken back.
  tapback("unfire", 9, "his", 3006, { associated_message_emoji: "🔥" });
  expect(toHim()).toEqual([]);
});

test("one handle's iMessage and SMS rows are one chat: one list row, one unread count, one page in order, one fingerprint", () => {
  const { add, reads } = setUp();
  add("i1", 1, "over iMessage", { is_read: 0 });
  add("s1", 2, "over SMS", { is_read: 0 }, 2);
  add("i2", 3, "mine", { is_from_me: 1 });
  const list = reads.chatList(new Date(0));
  expect(list.map((c) => [c.chat, c.last.id, c.isGroup, c.members])).toEqual([
    [BEN, id("i2"), false, [BEN]],
  ]);
  expect(list[0]?.lastIncoming).toEqual({ at: at(2), id: id("s1") });
  expect(reads.page(BEN, {}, 10).map((m) => m.id)).toEqual(
    ["i2", "s1", "i1"].map(id)
  );
  expect(
    reads.page(BEN, { before: { at: at(3), id: id("i2") } }, 1).map((m) => m.id)
  ).toEqual([id("s1")]);
  expect(reads.page(BEN, { around: id("s1") }, 3).map((m) => m.id)).toEqual(
    ["i2", "s1", "i1"].map(id)
  );
  expect(reads.readThrough([BEN]).get(BEN)?.unread).toBe(2);
  expect([...(reads.inPlace?.().keys() ?? [])]).toEqual([BEN]);
});

test("a cursor whose message he deleted since still pages from its own instant, both ways", () => {
  const { add, db, reads } = setUp();
  for (const n of [1, 2, 3, 4, 5]) {
    add(`g${n}`, n, `m${n}`);
  }
  db.run("delete from message where guid = 'g3'");
  const cursor = { at: at(3), id: id("g3") };
  expect(reads.page(BEN, { before: cursor }, 2).map((m) => m.id)).toEqual(
    ["g2", "g1"].map(id)
  );
  expect(reads.page(BEN, { after: cursor }, 2).map((m) => m.id)).toEqual(
    ["g5", "g4"].map(id)
  );
});

test("a sticker, a voice note, a link and a reply; the page's text is `read`'s, an attributed body's too", () => {
  const { add, db, path, reads } = setUp();
  add("p1", 1, null, { attributedBody: attributed("Ça marche") });
  const sticker = add("k1", 2, "￼");
  const voice = add("v1", 3, "￼", { is_audio_message: 1 });
  add("l1", 4, "https://example.com/a", {
    balloon_bundle_id: "com.apple.messages.URLBalloonProvider",
    payload_data: LINK,
    thread_originator_guid: "p1",
  });
  // The voice note offloaded to iCloud, the sticker gone from disk.
  db.run(`insert into attachment values (1, 'a1', null, 'image/png', 'sticker.png', 10, 1, 0, 0),
    (2, 'a2', null, 'audio/x-caf', 'Audio.caf', 20, 0, 0, 1)`);
  db.run("insert into message_attachment_join values (?, 1), (?, 2)", [
    sticker,
    voice,
  ]);
  const [link, voiceNote, stickerMessage, plain] = reads.page(BEN, {}, 10);
  expect(link).toMatchObject({
    kind: "link",
    link: {
      description: "A page",
      title: "Example",
      url: "https://example.com/a",
    },
    replyTo: id("p1"),
  });
  expect(voiceNote).toMatchObject({
    files: [{ kind: "voice", name: "Audio.caf", present: false }],
    kind: "voice",
  });
  expect(stickerMessage).toMatchObject({
    files: [],
    kind: "sticker",
    sticker: { animated: false, format: "image" },
  });
  expect(reads.fileOf(BEN, id("k1"), "sticker")).toMatchObject({
    kind: "sticker",
    present: true,
    ref: "imessage:a1",
  });
  const read = new Map(
    readImessage(new Date(0), undefined, { names: new Map(), path }).map(
      (e) => [e.id, e.text]
    )
  );
  for (const m of [link, voiceNote, stickerMessage, plain]) {
    expect(read.get(m?.id ?? "")).toBe(m?.text);
  }
  expect(plain?.text).toBe("Ça marche");
});

test("versions: an edited message gives every text Apple kept, first to current; an unsend is deleted with empty text and only its edits", () => {
  const { add, reads } = setUp();
  add("e1", 1, "See you at 9:30", {
    date_edited: ns(5),
    message_summary_info: SUMMARY,
  });
  add("u1", 2, null, { date_retracted: ns(6) });
  add("u2", 3, null, {
    date_edited: ns(7),
    date_retracted: ns(8),
    message_summary_info: SUMMARY,
  });
  expect(reads.versions(BEN, id("e1"))).toEqual([
    { at: fromAppleS(820_000_000).toISOString(), text: "See you at 8" },
    { at: fromAppleS(820_000_060).toISOString(), text: "See you at 9" },
    { at: fromAppleS(820_000_120).toISOString(), text: "See you at 9:30" },
  ]);
  expect(imessageEditCountOf(SUMMARY)).toBe(2);
  const [edited2, unsent, edited] = reads.page(BEN, {}, 3);
  expect(edited2).toMatchObject({ deleted: { at: at(8) }, text: "" });
  expect(unsent).toMatchObject({
    deleted: { at: at(6) },
    edited: null,
    text: "",
  });
  expect(edited?.edited).toEqual({
    approximate: false,
    at: at(5),
    versions: 3,
  });
  expect(reads.versions(BEN, id("u1"))).toEqual([]);
  expect(reads.versions(BEN, id("u2")).map((v) => v.text)).toEqual([
    "See you at 8",
    "See you at 9",
    "See you at 9:30",
  ]);
});

test("read through: his unread and read point, theirs read and delivered, archived only when every row is", () => {
  const { add, db, reads } = setUp();
  add("i1", 1, "hi");
  add("m1", 2, "read", {
    date_delivered: ns(2),
    date_read: ns(3),
    is_from_me: 1,
  });
  add("m2", 4, "delivered", { date_delivered: ns(4), is_from_me: 1 });
  add("i2", 5, "new", { is_read: 0 });
  db.run(
    "update chat set last_read_message_timestamp = ?, is_archived = 1 where ROWID = 1",
    [ns(2)]
  );
  expect(reads.readThrough([BEN, "nobody"]).get(BEN)).toEqual({
    delivered: id("m2"),
    mine: { at: at(2), id: id("m1") },
    network: {
      archived: false,
      markedUnread: null,
      mutedUntil: null,
      pinned: null,
    },
    theirs: id("m1"),
    unread: 1,
  });
  db.run("update chat set is_archived = 1");
  expect(reads.readThrough([BEN]).get(BEN)?.network.archived).toBe(true);
  expect(reads.page(BEN, {}, 4).map((m) => m.delivery)).toEqual([
    null,
    "delivered",
    "read",
    null,
  ]);
});

test("in place: a read receipt, an edit or an unsend changing a row in place moves its chat's fingerprint; nothing else does", () => {
  const { add, db, reads } = setUp();
  const mine = add("m1", 1, "hi", { is_from_me: 1 });
  const before = reads.inPlace?.().get(BEN);
  expect(reads.inPlace?.().get(BEN)).toBe(before);
  const moved = (sql: string) => {
    const was = reads.inPlace?.().get(BEN);
    db.run(sql, [ns(2), mine]);
    expect(reads.inPlace?.().get(BEN)).not.toBe(was);
  };
  moved("update message set date_read = ? where ROWID = ?");
  moved("update message set date_edited = ? where ROWID = ?");
  moved("update message set date_retracted = ? where ROWID = ?");
});

test("chatOfMessage resolves a message's chat identifier from its guid, undefined when absent", () => {
  const { add, reads } = setUp();
  add("g1", 1, "hi");
  expect(reads.chatOfMessage?.(id("g1"))).toBe(BEN);
  expect(reads.chatOfMessage?.(id("missing"))).toBeUndefined();
});

test("imessage-indexed-cursor: same-nanosecond pages across SMS and iMessage use the join date", () => {
  const { add, db, reads } = setUp();
  add("a", 1, "first", { is_read: 0 });
  add("b", 1, "second", { date: ns(9), is_read: 0 }, 2);
  add("c", 1, "third", { is_from_me: 1 });
  const first = reads.page(BEN, {}, 2);
  expect(first.map((m) => m.id)).toEqual([id("c"), id("b")]);
  const last = first.at(-1);
  if (!last) {
    throw new Error("missing cursor");
  }
  expect(
    reads
      .page(BEN, { before: { at: last.at, id: last.id } }, 2)
      .map((m) => m.id)
  ).toEqual([id("a")]);
  expect(reads.readThrough([BEN]).get(BEN)?.unread).toBe(2);
  db.close();
});

test("page-merge-binary-order: mixed-case ids tied across iMessage and SMS page in SQLite order", () => {
  const { add, reads } = setUp();
  add("Z", 1, "upper");
  add("a", 1, "lower", {}, 2);
  add("B", 1, "earlier upper");
  const seen: string[] = [];
  let before: { at: string; id: string } | undefined;
  for (let i = 0; i < 3; i += 1) {
    const [row] = reads.page(BEN, { before }, 1);
    if (!row) {
      throw new Error("missing page row");
    }
    seen.push(row.id);
    before = { at: row.at, id: row.id };
  }
  expect(seen).toEqual([id("a"), id("Z"), id("B")]);
  expect(reads.chatList(new Date(0))[0]?.lastIncoming?.id).toBe(id("a"));
});

test("attachment with null ck_sync_state parses cleanly and counts as present", () => {
  const { add, db, reads } = setUp();
  const msg = add("n1", 1, "￼");
  db.run(
    "insert into attachment values (1, 'a-null', null, 'image/png', 'photo.png', 42, 0, 0, null)"
  );
  db.run("insert into message_attachment_join values (?, 1)", [msg]);
  expect(reads.page(BEN, {}, 1)).toMatchObject([
    { files: [{ name: "photo.png", present: true }] },
  ]);
});
