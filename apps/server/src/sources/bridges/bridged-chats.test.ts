import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ANA,
  BOT,
  lineHomeserver,
  ME,
  ROOM,
} from "../../test-data/matrix-homeserver-fixture";
import type { ChatMessage } from "../../wire/chat-message";
import { openBridged } from "../archive/archive-store";
import { archivedMessageId } from "../archive/archived";
import { NETWORKS, networkNamed } from "../shared/networks";
import { bridgedMessaging } from "./bridged-chats";
import { copyBridged } from "./bridged-copy";
import { readRoomMembers } from "./bridged-read-through";
import { readBridged } from "./bridged-reads";

// Bridged chats as Messaging reads them (sources/bridges/bridged-chats.ts), on a made-up homeserver copied into a made-up archive.

const T0 = 1_800_000_000_000;
const at = (n: number) => new Date(T0 + n * 1000).toISOString();
const idOf = (stream: number) => archivedMessageId("line", ROOM, stream);
const streamOf = (event: string) => Number(event.slice(2));

/** A LINE homeserver and archive; `as` reads it with another network's call notices (Meta's, Telegram's). */
function setUp(as: "line" | "instagram" | "telegram" = "line") {
  const hs = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const copy = (now = Date.now()) =>
    copyBridged("line", archive, now, hs.synapse);
  const picked = networkNamed(as);
  const line = NETWORKS[0];
  const reads = bridgedMessaging(
    {
      ...line,
      callOf: picked.callOf ?? line.callOf,
      ...(picked.linkTitleOf !== undefined
        ? { linkTitleOf: picked.linkTitleOf }
        : {}),
      unavailableOf: picked.unavailableOf ?? (() => undefined),
    },
    { archive, synapse: hs.synapse }
  );
  const text = (body: string, sender = ANA, extra?: object, ts?: number) =>
    hs.event("m.room.message", sender, { body, msgtype: "m.text" }, extra, ts);
  const notice = (body: string, ts?: number) =>
    hs.event("m.room.message", ANA, { body, msgtype: "m.notice" }, {}, ts);
  return { ...hs, archive, copy, notice, reads, text };
}

const page = (m: ChatMessage[]) => m.map((x) => [x.id, x.kind, x.text]);

test("a page is newest first, its ids and texts exactly `read`'s, its keyset paging gap-free across a same-millisecond tie", () => {
  const { archive, copy, reads, synapse, text } = setUp();
  const events = Array.from({ length: 10 }, (_, i) =>
    // Streams 9 and 10 share one millisecond: "…/9" sorts after "…/10" as text, never as a number.
    text(`m${i + 1}`, ANA, {}, T0 + (i >= 8 ? 9000 : (i + 1) * 1000))
  );
  copy();
  const first = reads.page(ROOM, {}, 3);
  expect(page(first)).toEqual([
    [idOf(10), "text", "m10"],
    [idOf(9), "text", "m9"],
    [idOf(8), "text", "m8"],
  ]);
  const seen: string[] = [];
  let before = undefined as { at: string; id: string } | undefined;
  for (;;) {
    const [one] = reads.page(ROOM, { before }, 1);
    if (!one) {
      break;
    }
    seen.push(one.id);
    before = { at: one.at, id: one.id };
  }
  expect(seen).toEqual(events.map((e) => idOf(streamOf(e))).toReversed());
  // After a cursor: the newer side, still newest first.
  expect(
    reads.page(ROOM, { after: { at: at(9), id: idOf(9) } }, 5).map((m) => m.id)
  ).toEqual([idOf(10)]);
  // Around a message: it and both sides.
  expect(reads.page(ROOM, { around: idOf(5) }, 4).map((m) => m.id)).toEqual([
    idOf(7),
    idOf(6),
    idOf(5),
    idOf(4),
  ]);
  // Byte for byte what `read` gives for the same id.
  const read = new Map(
    readBridged(networkNamed("line"), new Date(0), undefined, {
      archive,
      synapse,
    }).map((e) => [e.id, e.text])
  );
  for (const m of first) {
    expect(read.get(m.id)).toBe(m.text);
  }
});

test("reactions, a reply, a link, a GIF, a voice note and stickers by format", () => {
  const { copy, event, reads, text } = setUp();
  const hi = text("hi");
  event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  const love = event("m.reaction", ANA, {
    "m.relates_to": { event_id: hi, key: "❤️", rel_type: "m.annotation" },
  });
  event("m.room.redaction", ANA, {}, { redacts: love });
  event("m.room.message", ME, {
    body: "see https://example.com/a",
    "com.beeper.linkpreviews": [
      {
        matched_url: "https://example.com/a",
        "og:image": "mxc://life.local/og1",
        "og:title": "Example",
      },
    ],
    "m.relates_to": { "m.in_reply_to": { event_id: hi } },
    msgtype: "m.text",
  });
  event("m.room.message", ANA, {
    body: "party.mp4",
    info: { "fi.mau.gif": true, mimetype: "video/mp4" },
    msgtype: "m.video",
    url: "mxc://life.local/gif1",
  });
  event("m.room.message", ANA, {
    body: "voice.ogg",
    info: { mimetype: "audio/ogg" },
    msgtype: "m.audio",
    "org.matrix.msc3245.voice": {},
    url: "mxc://life.local/voice1",
  });
  for (const [mime, name] of [
    ["image/webp", null],
    ["video/webm", null],
    ["application/x-tgsticker", "a.tgs"],
  ]) {
    event("m.sticker", ANA, {
      body: "😺",
      filename: name,
      info: { mimetype: mime },
      url: "mxc://life.local/s",
    });
  }
  copy();
  const [lottie, video, image, voice, gif, link, first] = reads.page(
    ROOM,
    {},
    20
  );
  expect([lottie, video, image].map((s) => s?.sticker?.format)).toEqual([
    "lottie",
    "video",
    "image",
  ]);
  expect(image).toMatchObject({ kind: "sticker", sticker: { alt: "😺" } });
  expect(voice).toMatchObject({ files: [{ kind: "voice" }], kind: "voice" });
  expect(gif).toMatchObject({ files: [{ kind: "gif" }], kind: "gif" });
  expect(link).toMatchObject({
    kind: "link",
    link: { hasImage: true, title: "Example", url: "https://example.com/a" },
    replyTo: idOf(streamOf(hi)),
  });
  expect(first?.reactions).toEqual([{ fromMe: true, key: "👍", sender: "me" }]);
  expect(reads.fileOf(ROOM, link?.id ?? "", "preview")?.ref).toBe(
    "line:mxc://life.local/og1"
  );
  expect(reads.fileOf(ROOM, lottie?.id ?? "", "sticker")).toMatchObject({
    kind: "sticker",
    name: "a.tgs",
  });
});

test("chat-row-reaction-to-him: a reaction of theirs on his message or sticker after the last one, while it stands", () => {
  const { copy, event, reads, text } = setUp();
  const react = (sender: string, on: string, key: string) =>
    event("m.reaction", sender, {
      "m.relates_to": { event_id: on, key, rel_type: "m.annotation" },
    });
  const toHim = () => {
    copy();
    return reads
      .chatList(new Date(0))[0]
      ?.reactionsToHim.map((r) => [r.key, r.on, r.sender]);
  };
  const his = text("dinner at 8", ME);
  const sticker = event("m.sticker", ME, {
    body: "😺",
    info: { mimetype: "image/webp" },
    url: "mxc://life.local/s",
  });
  react(ANA, his, "👍");
  const theirs = text("ok");
  // Older than the last message.
  expect(toHim()).toEqual([]);
  react(ME, theirs, "👍");
  react(ANA, theirs, "👍");
  // His own; on someone else's message.
  expect(toHim()).toEqual([]);
  const love = react(ANA, his, "❤️");
  const sender = reads.page(ROOM, {}, 1)[0]?.sender ?? "";
  expect(toHim()).toEqual([["❤️", idOf(streamOf(his)), sender]]);
  // Replaced by another emoji: the bridge redacts the first.
  event("m.room.redaction", ANA, {}, { redacts: love });
  const fire = react(ANA, his, "🔥");
  expect(toHim()).toEqual([["🔥", idOf(streamOf(his)), sender]]);
  // Taken back.
  event("m.room.redaction", ANA, {}, { redacts: fire });
  expect(toHim()).toEqual([]);
  react(ANA, sticker, "😂");
  expect(toHim()).toEqual([["😂", idOf(streamOf(sticker)), sender]]);
});

test("versions: an edit A→B→A is 3 texts oldest first, each at its own edit's instant; a redaction by its sender is deleted, its text kept", () => {
  const { copy, event, reads, text } = setUp();
  const hi = text("A", ANA, {}, T0 + 1000);
  for (const [body, n] of [
    ["B", 50],
    ["A", 90],
  ] as const) {
    event(
      "m.room.message",
      ANA,
      {
        body: `* ${body}`,
        "m.new_content": { body, msgtype: "m.text" },
        "m.relates_to": { event_id: hi, rel_type: "m.replace" },
        msgtype: "m.text",
      },
      {},
      T0 + n * 1000
    );
  }
  const gone = text("oops", ANA, {}, T0 + 100_000);
  event("m.room.redaction", ANA, {}, { redacts: gone }, T0 + 101_000);
  // Copied long after the edits (a catch-up): the edits still read at their own instants.
  copy(T0 + 10 * 86_400_000);
  const id = idOf(streamOf(hi));
  expect(reads.versions(ROOM, id)).toEqual([
    { at: at(1), text: "A" },
    { at: at(50), text: "B" },
    { at: at(90), text: "A" },
  ]);
  const [deleted, edited] = reads.page(ROOM, {}, 2);
  expect(edited?.edited).toEqual({
    approximate: false,
    at: at(90),
    versions: 3,
  });
  expect(typeof deleted?.deleted?.at).toBe("string");
  expect(deleted?.text).toBe("oops");
  expect(reads.versions(ROOM, idOf(streamOf(gone)))).toEqual([]);
});

test("calls: a Meta start and end are one call line with its length, also with the end past the page's edge", () => {
  const { copy, notice, reads, text } = setUp("instagram");
  notice("Ana started an audio call", T0 + 1000);
  notice("Audio call ended", T0 + 301_000);
  text("after", ANA, {}, T0 + 400_000);
  notice("Ana renamed the group", T0 + 500_000);
  copy();
  expect(reads.page(ROOM, {}, 10).map((m) => [m.kind, m.call, m.text])).toEqual(
    [
      ["system", null, "Ana renamed the group"],
      ["text", null, "after"],
      [
        "call",
        { missed: false, seconds: 300, video: false },
        "Ana started an audio call",
      ],
    ]
  );
  // The page holds only the start: its end, past the edge, still gives the length.
  const [start] = reads.page(ROOM, { before: { at: at(301), id: idOf(2) } }, 1);
  expect(start?.call).toEqual({ missed: false, seconds: 300, video: false });
});

test("calls: a chat whose newest event ends a call still pages and lists, the dropped end refilled from older rows", () => {
  const { copy, notice, reads, text } = setUp("instagram");
  text("hello", ANA, {}, T0);
  notice("Ana started an audio call", T0 + 1000);
  notice("Audio call ended", T0 + 301_000);
  copy();
  expect(reads.page(ROOM, {}, 1).map((m) => m.kind)).toEqual(["call"]);
  expect(reads.page(ROOM, {}, 5).map((m) => m.text)).toEqual([
    "Ana started an audio call",
    "hello",
  ]);
  expect(reads.chatList(new Date(0)).map((c) => c.last.kind)).toEqual(["call"]);
});

test("calls: LINE's missed call is missed; Telegram's notices read through its chat-only call reader", () => {
  const line = setUp();
  line.notice("Missed voice call", T0);
  line.notice("Voice call (0s)", T0 + 1000);
  line.copy();
  expect(line.reads.page(ROOM, {}, 5).map((m) => m.call)).toEqual([
    { missed: false, seconds: 0, video: false },
    { missed: true, seconds: 0, video: false },
  ]);
  const telegram = setUp("telegram");
  telegram.notice("Call missed", T0);
  telegram.notice("Call ended", T0 + 1000);
  telegram.notice("Video call ended (2 minutes and 5 seconds)", T0 + 2000);
  telegram.copy();
  expect(telegram.reads.page(ROOM, {}, 5).map((m) => [m.kind, m.call])).toEqual(
    [
      ["call", { missed: false, seconds: 125, video: true }],
      ["call", { missed: false, seconds: 0, video: false }],
      ["call", { missed: true, seconds: 0, video: false }],
    ]
  );
  // Meta start without an end keeps duration unknown (null) rather than missed.
  const meta = setUp("instagram");
  meta.notice("Ana started an audio call", T0);
  meta.copy();
  expect(meta.reads.page(ROOM, {}, 1)[0]?.call).toEqual({
    missed: false,
    seconds: null,
    video: false,
  });
});

test("the list: each chat once with its newest message, newest incoming and members; an export-only key is its own row", () => {
  const { archive, copy, reads, text } = setUp();
  text("from Ana");
  text("mine", ME);
  copy();
  const db = openBridged("line", archive);
  db.run(
    `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
     values (1, 'export:1', 'export-chat', '\u202BOld Ana\u202C', 'ana_old', '\u202BOld Ana\u202C', 0, ?, 'm.text', 'from the export', 0, ?)`,
    [at(0), at(0)]
  );
  db.close();
  const list = reads.chatList(new Date(0));
  expect(list.map((c) => [c.chat, c.last.text, c.isGroup])).toEqual([
    [ROOM, "mine", false],
    ["export-chat", "from the export", false],
  ]);
  // Its stored name's direction marks are gone, as in `read`.
  expect(list[1]?.name).toBe("Old Ana");
  expect(list[0]).toMatchObject({
    last: { fromMe: true, sender: "me" },
    lastIncoming: { id: idOf(1) },
    members: ["u1"],
  });
  // A chat named by a mark is listed whatever its age.
  expect(
    reads
      .chatList(new Date(T0 + 86_400_000), undefined, {
        chats: ["export-chat"],
      })
      .map((c) => c.chat)
  ).toEqual(["export-chat"]);
});

/** A LINE bridge whose one portal is `ROOM`, naming `other` as the person of a 1:1, or no one for a group. */
function bridgeWithPortal(other: string | null) {
  const bridges = mkdtempSync(join(tmpdir(), "bridges-"));
  mkdirSync(join(bridges, "line"));
  const db = new Database(join(bridges, "line", "line.db"));
  db.run("create table ghost (bridge_id text, id text, identifiers text)");
  db.run(
    "create table portal (bridge_id text, id text, mxid text, other_user_id text)"
  );
  db.run("insert into portal values ('line', 'c1', ?, ?)", [ROOM, other]);
  db.close();
  return bridges;
}

test("bridged-group-left-with-one: a group whose other members are gone but one stays a group, by the bridge's record; a 1:1 stays 1:1; a room without a record is 1:1 only when named after that one", () => {
  const { archive, copy, hs, synapse, text } = setUp();
  text("hi");
  const mine = text("mine", ME);
  copy();
  hs.run(
    "create table receipts_linearized (stream_id integer, room_id text, receipt_type text, user_id text, event_id text)"
  );
  hs.run("insert into receipts_linearized values (1, ?, 'm.read', ?, ?)", [
    ROOM,
    ANA,
    mine,
  ]);
  const read = (bridges: string) => {
    const reads = bridgedMessaging(networkNamed("line"), {
      archive,
      bridges,
      synapse,
    });
    const [chat] = reads.chatList(new Date(0));
    return {
      isGroup: chat?.isGroup,
      members: chat?.members,
      theirs: reads.readThrough([ROOM]).get(ROOM)?.theirs,
    };
  };
  const rename = (name: string) => {
    const db = openBridged("line", archive);
    db.run("update messages set chatName = ?", [name]);
    db.close();
  };
  const noRecord = () => mkdtempSync(join(tmpdir(), "bridges-"));
  const group = { isGroup: true, members: ["u1"], theirs: null };
  const direct = { isGroup: false, members: ["u1"], theirs: idOf(2) };

  expect(read(bridgeWithPortal(null))).toEqual(group);
  expect(read(noRecord())).toEqual(direct);
  rename("Trip");
  expect(read(bridgeWithPortal("u1"))).toEqual(direct);
  expect(read(noRecord())).toEqual(group);
});

test("bridged-pre-chat-tables-archive: an archive no copier reopened since it learned stickers, reactions and details reads them as empty", () => {
  const { archive, copy, reads, text } = setUp();
  text("before the update");
  copy();
  openBridged("line", archive).run(
    "drop table stickers; drop table reactions; drop table message_details"
  );
  expect(reads.chatList(new Date(0)).map((c) => c.last.text)).toEqual([
    "before the update",
  ]);
  expect(reads.changed({}).messages.map((m) => m.id)).toEqual([idOf(1)]);
});

test("pages and the list leave out what the bridge backfilled before a cutover", () => {
  const { archive, copy, reads, text } = setUp();
  text("backfilled", ANA, {}, T0 + 1000);
  copy(T0 + 5000);
  const db = openBridged("line", archive);
  db.run("insert into cutover values (?)", [at(3)]);
  db.close();
  expect(reads.page(ROOM, {}, 5)).toEqual([]);
  expect(reads.chatList(new Date(0))).toEqual([]);
});

test("read through and network marks: his account data on the homeserver; none gives nulls", () => {
  const { copy, hs, reads, text } = setUp();
  const hi = text("hi");
  const mine = text("mine", ME);
  copy();
  expect(reads.readThrough([ROOM]).get(ROOM)).toEqual({
    delivered: null,
    mine: null,
    network: {
      archived: null,
      markedUnread: null,
      mutedUntil: null,
      pinned: null,
    },
    theirs: null,
    unread: null,
  });
  hs.run(`create table room_tags (user_id text, room_id text, tag text, content text);
    create table room_account_data (user_id text, room_id text, account_data_type text, stream_id integer, content text);
    create table push_rules (user_name text, rule_id text, priority_class integer, conditions text, actions text);
    create table push_rules_enable (user_name text, rule_id text, enabled integer);
    create table event_push_summary (user_id text, room_id text, notif_count integer, unread_count integer);
    create table receipts_linearized (stream_id integer, room_id text, receipt_type text, user_id text, event_id text)`);
  const owner = "@owner:life.local";
  hs.run(
    "insert into room_tags values (?, ?, 'm.favourite', '{\"order\":0.25}')",
    [owner, ROOM]
  );
  hs.run("insert into room_tags values (?, ?, 'm.lowpriority', '{}')", [
    owner,
    ROOM,
  ]);
  hs.run(
    "insert into room_account_data values (?, ?, 'm.marked_unread', 1, '{\"unread\":true}')",
    [owner, ROOM]
  );
  hs.run("insert into push_rules values (?, ?, 1, '[]', '[\"dont_notify\"]')", [
    owner,
    ROOM,
  ]);
  // A room he muted in his real app still counts its unread messages.
  hs.run("insert into event_push_summary values (?, ?, 0, 2)", [owner, ROOM]);
  hs.run("insert into receipts_linearized values (1, ?, 'm.read', ?, ?)", [
    ROOM,
    owner,
    hi,
  ]);
  hs.run("insert into receipts_linearized values (2, ?, 'm.read', ?, ?)", [
    ROOM,
    ANA,
    mine,
  ]);
  expect(reads.readThrough([ROOM]).get(ROOM)).toEqual({
    delivered: null,
    mine: { at: at(1), id: idOf(1) },
    network: {
      archived: true,
      markedUnread: true,
      mutedUntil: "always",
      pinned: 0.25,
    },
    theirs: idOf(2),
    unread: 2,
  });
});

test("changed: rows past the cursor in every table name their chats and messages; at rest it reads none", () => {
  const { copy, event, reads, text } = setUp();
  const hi = text("hi");
  copy();
  const first = reads.changed({});
  expect(first).toMatchObject({
    chats: [ROOM],
    messages: [{ chat: ROOM, id: idOf(1) }],
  });
  expect(reads.changed(first.to)).toEqual({
    chats: [],
    messages: [],
    to: first.to,
  });
  event("m.reaction", ANA, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  copy();
  const second = reads.changed(first.to);
  expect(second).toMatchObject({
    chats: [ROOM],
    messages: [{ chat: ROOM, id: idOf(1) }],
  });
  // A reaction on a sticker names the sticker's message.
  const cat = event("m.sticker", ANA, {
    body: "😺",
    info: { mimetype: "image/webp" },
    url: "mxc://life.local/s",
  });
  copy();
  const third = reads.changed(second.to);
  event("m.reaction", ME, {
    "m.relates_to": { event_id: cat, key: "👍", rel_type: "m.annotation" },
  });
  copy();
  const fourth = reads.changed(third.to);
  expect(fourth).toMatchObject({
    chats: [ROOM],
    messages: [{ chat: ROOM, id: idOf(streamOf(cat)) }],
  });
  // Its end, read at once, is where draining it stops.
  expect(reads.end()).toEqual(fourth.to);
});

test("a room is a chat only for its own bridge: never another bridge's portal on the shared homeserver, nor its bot's DM", () => {
  const { hs, reads } = setUp();
  const joined = (room: string, user: string) => {
    hs.run("insert into rooms values (?)", [room]);
    hs.run("insert into room_memberships values (?, ?, 'join', null, 1)", [
      room,
      user,
    ]);
  };
  joined("!whatsapp", "@whatsappbot:life.local");
  hs.run(
    "insert into room_memberships values ('!whatsapp', '@whatsapp_1:life.local', 'join', null, 1)"
  );
  joined("!botdm", BOT);
  hs.run(
    "insert into room_memberships values ('!botdm', '@owner:life.local', 'join', null, 1)"
  );
  expect(reads.chatOfRoom?.(ROOM)).toBe(ROOM);
  expect(reads.chatOfRoom?.("!whatsapp")).toBeUndefined();
  expect(reads.chatOfRoom?.("!botdm")).toBeUndefined();
  expect(reads.chatOfRoom?.("!elsewhere")).toBeUndefined();
});

test("capture-bridged-room-members-scoped: members are read for the rooms asked only, the same rows as before", () => {
  const { hs } = lineHomeserver();
  const other = "!Other1";
  hs.run(
    "insert into room_memberships values (?, '@line_u2:life.local', 'join', 'Ben', 1)",
    [other]
  );
  const members = (rooms: string[]) =>
    Object.fromEntries(readRoomMembers("line", hs.filename, rooms));
  expect(members([ROOM])).toEqual({ [ROOM]: ["u1"] });
  expect(members([ROOM, other])).toEqual({ [other]: ["u2"], [ROOM]: ["u1"] });
  expect(members([])).toEqual({});
});

test("bridged-audio-is-a-voice-note: an m.audio message is audio for memory and the page, whatever type its bridge wrote and with no voice mark", () => {
  const { archive, copy, event, reads, synapse } = setUp();
  // Instagram's voice note: AAC in an MP4 it calls a video. Another bridge's: no type, no voice mark.
  event("m.room.message", ANA, {
    body: "audioclip-1-2.mp4",
    info: { mimetype: "video/mp4" },
    msgtype: "m.audio",
    "org.matrix.msc3245.voice": {},
    url: "mxc://life.local/voice1",
  });
  event("m.room.message", ANA, {
    body: "note",
    msgtype: "m.audio",
    url: "mxc://life.local/voice2",
  });
  event("m.room.message", ANA, {
    body: "clip.mp4",
    info: { mimetype: "video/mp4" },
    msgtype: "m.video",
    url: "mxc://life.local/video1",
  });
  copy();
  const messages = reads.page(ROOM, {}, 5);
  expect(messages.map((m) => [m.kind, m.files[0]?.mime, m.text])).toEqual([
    ["video", "video/mp4", ""],
    ["voice", "audio/octet-stream", ""],
    ["voice", "audio/mp4", ""],
  ]);
  expect(reads.fileOf(ROOM, messages[2]?.id ?? "", { file: 0 })).toMatchObject({
    kind: "voice",
    mime: "audio/mp4",
  });
  expect(
    readBridged(networkNamed("line"), new Date(0), undefined, {
      archive,
      synapse,
    }).map((e) => [e.files?.[0]?.mime, e.text])
  ).toEqual([
    ["audio/mp4", ""],
    ["audio/octet-stream", ""],
    ["video/mp4", ""],
  ]);
});

test("file-name-is-no-words: a file's name is not its message's text, in the list, a quote's parent, a reaction or its versions; a caption stays", () => {
  const { archive, copy, event, reads, synapse } = setUp();
  const video = event("m.room.message", ANA, {
    body: "AbCdEf123.mp4",
    info: { mimetype: "video/mp4" },
    msgtype: "m.video",
    url: "mxc://life.local/video1",
  });
  event("m.reaction", ME, {
    "m.relates_to": { event_id: video, key: "👍", rel_type: "m.annotation" },
  });
  const captioned = event("m.room.message", ANA, {
    body: "look at this",
    filename: "XyZ.jpg",
    info: { mimetype: "image/jpeg" },
    msgtype: "m.image",
    url: "mxc://life.local/photo1",
  });
  event("m.room.message", ANA, {
    body: "Invoice.pdf",
    filename: "Invoice.pdf",
    info: { mimetype: "application/pdf" },
    msgtype: "m.file",
    url: "mxc://life.local/doc1",
  });
  copy();
  const [doc, photo, clip] = reads.page(ROOM, {}, 5);
  expect([doc?.text, photo?.text, clip?.text]).toEqual([
    "",
    "look at this",
    "",
  ]);
  expect(doc?.files[0]).toMatchObject({ kind: "file", name: "Invoice.pdf" });
  expect(reads.versions(ROOM, clip?.id ?? "")).toEqual([]);
  const [summary] = reads.chatList(new Date(0), new Date(T0 + 1e9));
  expect(summary?.last.text).toBe("");
  const read = readBridged(networkNamed("line"), new Date(0), undefined, {
    archive,
    synapse,
  });
  expect(read.find((e) => e.isReaction)?.reaction?.onText).toBe("");
  expect(read.find((e) => e.id === idOf(streamOf(captioned)))?.text).toBe(
    "look at this"
  );
});

test("bridged-unavailable-content: what only its own app can show is a person's message with a kind and a reason", () => {
  const seen = (as: "line" | "instagram", body: string) => {
    const { copy, notice, reads } = setUp(as);
    notice(body);
    copy();
    const [m] = reads.page(ROOM, {}, 1);
    return {
      isText: m?.text === body,
      kind: m?.kind,
      sender: m?.sender !== "",
      unavailable: m?.unavailable as object | undefined,
    };
  };
  const person = (kind: string, reason: string) => ({
    isText: true,
    kind: "text" as const,
    sender: true,
    unavailable: { kind, reason },
  });
  for (const [body, kind, reason] of [
    [
      "This image can only be viewed once. Use the Instagram app to view.",
      "photo",
      "view-once",
    ],
    [
      "This video can only be replayed once. Use the Instagram app to view.",
      "video",
      "view-once",
    ],
    [
      "Unsupported message. Use the Instagram app to view.",
      "message",
      "unsupported",
    ],
    [
      "Unrecognized generic attachment type\n\nOpen in Facebook: https://www.facebook.com/messages/t/1/",
      "message",
      "unsupported",
    ],
    ["Failed to transfer attachment", "message", "failed"],
  ] as const) {
    expect(seen("instagram", body)).toEqual(person(kind, reason));
  }
  expect(
    seen(
      "line",
      "[Image unavailable — LINE media expired before it could be bridged]"
    )
  ).toEqual(person("photo", "expired"));
  expect(
    seen(
      "line",
      "[Audio unavailable — LINE media expired before it could be bridged]"
    )
  ).toEqual(person("voice", "expired"));
  // Another network's sentence, and a line of the chat's own, stay system lines.
  expect(
    seen("line", "This image can only be viewed once. Use the app to view.")
      .kind
  ).toBe("system");
  expect(seen("instagram", "Ana named the group Trip")).toEqual({
    isText: true,
    kind: "system",
    sender: true,
    unavailable: undefined,
  });
});

test("instagram-shared-links: a bare link is titled from itself, and a post shared with its picture keeps its link and whole title", () => {
  const { copy, event, reads, text } = setUp("instagram");
  text("https://www.instagram.com/_u/made.up_name");
  text("https://www.instagram.com/p/AbC123/");
  text("look https://www.instagram.com/p/AbC123/");
  const url = "https://www.instagram.com/reel/XyZ/";
  const media = (extra: object) =>
    event("m.room.message", ANA, {
      body: `A long ti…\n\n${url}`,
      filename: "reel.jpg",
      info: { mimetype: "image/jpeg" },
      msgtype: "m.image",
      url: "mxc://life.local/reel1",
      ...extra,
    });
  // As copied before the link was kept, then with it.
  media({});
  media({
    "com.beeper.meta.full_post_title": "A long title, whole",
    external_url: url,
  });
  copy();
  const link = (title: string, at: string) => ({
    description: null,
    hasImage: false,
    title,
    url: at,
  });
  expect(
    reads
      .page(ROOM, {}, 5)
      .toReversed()
      .map((m) => [m.kind, m.link])
  ).toEqual([
    [
      "link",
      link(
        "Instagram profile @made.up_name",
        "https://www.instagram.com/_u/made.up_name"
      ),
    ],
    ["link", link("Instagram post", "https://www.instagram.com/p/AbC123/")],
    ["text", null],
    ["photo", link("Instagram reel", url)],
    ["photo", link("A long title, whole", url)],
  ]);
});

test("read-only broadcast rooms are filtered from chatList and chatOfRoom while sendable rooms stay", () => {
  const { copy, event, hs, reads } = setUp();
  const broadcast = "!Broadcast1";
  hs.run(
    "insert into room_memberships values (?, '@linebot:life.local', 'join', null, 1)",
    [broadcast]
  );
  hs.run("insert into room_memberships values (?, ?, 'join', null, 1)", [
    broadcast,
    ME,
  ]);
  hs.run("insert into room_memberships values (?, ?, 'join', 'Channel', 1)", [
    broadcast,
    ANA,
  ]);
  // Broadcast channel: events_default 50, owner has default user power 0 -> read-only.
  const plId = "$pl_broadcast";
  hs.run(
    "insert into current_state_events (room_id, type, event_id) values (?, 'm.room.power_levels', ?)",
    [broadcast, plId]
  );
  hs.run("insert into event_json values (?, ?)", [
    plId,
    JSON.stringify({
      content: { events_default: 50, users: { [ANA]: 100 }, users_default: 0 },
    }),
  ]);
  // Normal room: events_default 0 -> sendable.
  event("m.room.message", ANA, {
    body: "Hi from two-way thread",
    msgtype: "m.text",
  });
  event(
    "m.room.message",
    ANA,
    { body: "Broadcast update", msgtype: "m.text" },
    { room: broadcast }
  );
  copy();

  expect(reads.chatOfRoom).toBeDefined();
  expect(reads.chatOfRoom?.(ROOM)).toBe(ROOM);
  expect(reads.chatOfRoom?.(broadcast)).toBeUndefined();
  expect(reads.chatList(new Date(0)).map((c) => c.chat)).toEqual([ROOM]);
});
