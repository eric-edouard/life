import { Database } from "bun:sqlite";
import { describe, expect, test as it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { StoreShapeError } from "../../core/sqlite";
import {
  ANA,
  BOT,
  lineHomeserver,
  ME,
  ROOM,
} from "../../test-data/matrix-homeserver-fixture";
import { archiveCheckpointPath } from "../archive/archived";
import { copyBridged } from "./bridged-copy";

// The chat rows a bridged copy keeps beside messages (sources/bridges/bridged-details.ts), on a made-up homeserver.

const at = (n: number) => new Date(1_800_000_000_000 + n * 1000).toISOString();
const streamOf = (id: string) => Number(id.slice(2));

function setUp() {
  const hs = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const copy = () => copyBridged("line", archive, Date.now(), hs.synapse);
  const db = () => new Database(join(archive, "line.sqlite"));
  const all = <T>(sql: string, ...args: (string | number)[]) => {
    const d = db();
    try {
      return d.query<T, (string | number)[]>(sql).all(...args);
    } finally {
      d.close();
    }
  };
  /** Back to before chat rows existed: their tables empty and no backfill yet, the copier's cursor where it was. */
  const beforeChatRows = () => {
    const d = db();
    d.run(
      "delete from reactions; delete from stickers; delete from message_details"
    );
    d.close();
    rmSync(archiveCheckpointPath("line-details", archive), { force: true });
  };
  /** A message's details as a chat page reads them: per field, by `stream`, never by rowid. */
  const detailsOf = (eventId: string) =>
    all<{
      editedAt: string | null;
      kind: string | null;
      preview: string | null;
      replyTo: string | null;
    }>(
      `select
         (select replyTo from message_details where chat = ?1 and eventId = ?2 order by stream limit 1) as replyTo,
         (select kind from message_details where chat = ?1 and eventId = ?2 order by stream limit 1) as kind,
         (select preview from message_details where chat = ?1 and eventId = ?2 and preview is not null
           order by stream desc limit 1) as preview,
         (select max(editedAt) from message_details where chat = ?1 and eventId = ?2) as editedAt`,
      ROOM,
      eventId
    )[0];
  /** The keys on `eventId` still shown: a reaction with any `removed` row is gone, whatever the order. */
  const shownReactions = (eventId: string) =>
    all<{ key: string }>(
      `select key from reactions r where onEventId = ? and removed = 0
        and not exists (select 1 from reactions x where x.chat = r.chat and x.eventId = r.eventId and x.removed = 1)
       order by at`,
      eventId
    ).map((r) => r.key);
  const count = (table: string) =>
    all<{ n: number }>(`select count(*) as n from ${table}`)[0]?.n;
  return {
    ...hs,
    all,
    archive,
    beforeChatRows,
    copy,
    count,
    detailsOf,
    shownReactions,
  };
}

it("a chat reaction is its own row, never a message: added, removed by its redaction, changed as redact then add", () => {
  const { all, copy, count, event, shownReactions } = setUp();
  const hi = event("m.room.message", ANA, {
    body: "dinner?",
    msgtype: "m.text",
  });
  const like = event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  expect(copy()).toEqual({ chatRows: 1, messages: 1 });
  expect(shownReactions(hi)).toEqual(["👍"]);
  event("m.room.redaction", ME, {}, { redacts: like });
  event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "❤️", rel_type: "m.annotation" },
  });
  expect(copy()).toEqual({ chatRows: 2, messages: 0 });
  expect(shownReactions(hi)).toEqual(["❤️"]);
  expect(
    all<{ fromMe: number; removed: number; sender: string }>(
      "select sender, fromMe, removed from reactions order by rowid"
    )
  ).toEqual([
    { fromMe: 1, removed: 0, sender: "u_me" },
    { fromMe: 1, removed: 1, sender: "u_me" },
    { fromMe: 1, removed: 0, sender: "u_me" },
  ]);
  expect(count("messages")).toBe(1);
  // The bridge bot's reaction (its own room's notices) is no chat's.
  event("m.reaction", BOT, {
    "m.relates_to": { event_id: hi, key: "✅", rel_type: "m.annotation" },
  });
  expect(copy()).toEqual({ chatRows: 0, messages: 0 });
});

it("a sticker goes to stickers, never messages, and its redaction removes it", () => {
  const { all, copy, count, event } = setUp();
  const sticker = event("m.sticker", ANA, {
    body: "😺",
    info: { h: 256, mimetype: "image/webp", size: 2048, w: 256 },
    url: "mxc://life.local/sticker1",
  });
  expect(copy()).toEqual({ chatRows: 1, messages: 0 });
  expect(count("messages")).toBe(0);
  expect(
    all<{ alt: string; file: string; stream: number }>(
      "select stream, alt, file from stickers"
    )
  ).toEqual([
    {
      alt: "😺",
      file: JSON.stringify({
        h: 256,
        mime: "image/webp",
        name: null,
        size: 2048,
        url: "mxc://life.local/sticker1",
        w: 256,
      }),
      stream: streamOf(sticker),
    },
  ]);
  event("m.room.redaction", ANA, {}, { redacts: sticker });
  expect(copy()).toEqual({ chatRows: 1, messages: 0 });
  expect(
    all<{ removed: number }>("select removed from stickers order by rowid")
  ).toEqual([{ removed: 0 }, { removed: 1 }]);
  expect(count("messages")).toBe(0);
});

it("details: a reply, a link preview, a GIF, a voice note and a thumbnail; a plain message has none", () => {
  const { copy, count, detailsOf, all, event } = setUp();
  const hi = event("m.room.message", ANA, { body: "hi", msgtype: "m.text" });
  const reply = event("m.room.message", ME, {
    body: "> hi\n\nlook",
    "com.beeper.linkpreviews": [
      {
        matched_url: "https://example.com/a",
        "og:description": "A page",
        "og:image": "mxc://life.local/og1",
        "og:title": "Example",
      },
    ],
    "m.relates_to": { "m.in_reply_to": { event_id: hi } },
    msgtype: "m.text",
  });
  const gif = event("m.room.message", ANA, {
    body: "party.mp4",
    info: { "fi.mau.gif": true, "fi.mau.loop": true, mimetype: "video/mp4" },
    msgtype: "m.video",
    url: "mxc://life.local/gif1",
  });
  const voice = event("m.room.message", ANA, {
    body: "voice.ogg",
    info: { mimetype: "audio/ogg" },
    msgtype: "m.audio",
    "org.matrix.msc3245.voice": {},
    url: "mxc://life.local/voice1",
  });
  const photo = event("m.room.message", ANA, {
    body: "a.jpg",
    info: { mimetype: "image/jpeg", thumbnail_url: "mxc://life.local/thumb1" },
    msgtype: "m.image",
    url: "mxc://life.local/photo1",
  });
  expect(copy()).toEqual({ chatRows: 4, messages: 8 });
  expect(detailsOf(hi)).toEqual({
    editedAt: null,
    kind: null,
    preview: null,
    replyTo: null,
  });
  expect(detailsOf(reply)).toEqual({
    editedAt: null,
    kind: null,
    preview: JSON.stringify({
      description: "A page",
      image: "mxc://life.local/og1",
      title: "Example",
      url: "https://example.com/a",
    }),
    replyTo: hi,
  });
  expect(detailsOf(gif)?.kind).toBe("gif");
  expect(detailsOf(voice)?.kind).toBe("voice");
  expect(
    all<{ thumbnail: string }>(
      "select thumbnail from message_details where eventId = ?",
      photo
    )
  ).toEqual([{ thumbnail: "mxc://life.local/thumb1" }]);
  expect(count("message_details")).toBe(4);
});

it("every edit writes a details row with its own stream and editedAt; an edit with a new preview keeps the reply", () => {
  const { all, copy, count, detailsOf, event } = setUp();
  const hi = event("m.room.message", ANA, { body: "hi", msgtype: "m.text" });
  const m = event("m.room.message", ME, {
    body: "see example.com/a",
    "com.beeper.linkpreviews": [
      { matched_url: "https://example.com/a", "og:title": "A" },
    ],
    "m.relates_to": { "m.in_reply_to": { event_id: hi } },
    msgtype: "m.text",
  });
  const plain = event("m.room.message", ME, {
    body: "typo",
    msgtype: "m.text",
  });
  const edit = event("m.room.message", ME, {
    body: "* see example.com/b",
    "m.new_content": {
      body: "see example.com/b",
      "com.beeper.linkpreviews": [
        { matched_url: "https://example.com/b", "og:title": "B" },
      ],
    },
    "m.relates_to": { event_id: m, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  const fix = event("m.room.message", ME, {
    body: "* type",
    "m.new_content": { body: "type" },
    "m.relates_to": { event_id: plain, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  copy();
  expect(detailsOf(m)).toEqual({
    editedAt: at(streamOf(edit)),
    kind: null,
    preview: JSON.stringify({
      description: null,
      image: null,
      title: "B",
      url: "https://example.com/b",
    }),
    replyTo: hi,
  });
  expect(
    all<{ editedAt: string | null; eventId: string; stream: number }>(
      "select eventId, stream, editedAt from message_details where editedAt is not null order by stream"
    )
  ).toEqual([
    { editedAt: at(streamOf(edit)), eventId: m, stream: streamOf(edit) },
    { editedAt: at(streamOf(fix)), eventId: plain, stream: streamOf(fix) },
  ]);
  expect(count("message_details")).toBe(3);
});

it("backfill: fills the chat rows of events copied before they existed, on its own cursor, and adds nothing twice", () => {
  const { all, archive, beforeChatRows, copy, count, event, shownReactions } =
    setUp();
  const hi = event("m.room.message", ANA, {
    body: "hi",
    "m.relates_to": { "m.in_reply_to": { event_id: "$older" } },
    msgtype: "m.text",
  });
  event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  event("m.sticker", ANA, { body: "😺", info: {}, url: "mxc://life.local/s" });
  copy();
  beforeChatRows();
  const messagesOf = () =>
    all<{ rowid: number; text: string }>(
      "select rowid, text from messages order by rowid"
    );
  const cursorOf = () => all<{ stream: number }>("select stream from copied");
  const messages = messagesOf();
  const cursor = cursorOf();
  // Meanwhile the live copier takes a reaction on the same message.
  event("m.reaction", ANA, {
    "m.relates_to": { event_id: hi, key: "😂", rel_type: "m.annotation" },
  });
  expect(copy()).toEqual({ chatRows: 4, messages: 0 });
  expect(shownReactions(hi)).toEqual(["👍", "😂"]);
  expect([
    count("reactions"),
    count("stickers"),
    count("message_details"),
  ]).toEqual([2, 1, 1]);
  expect(messagesOf()).toEqual(messages);
  expect(cursorOf()).toEqual([{ stream: (cursor[0]?.stream ?? 0) + 1 }]);
  // Done: a second run adds nothing, and re-running it over the same events (its cursor lost) neither.
  expect(copy()).toEqual({ chatRows: 0, messages: 0 });
  rmSync(archiveCheckpointPath("line-details", archive), { force: true });
  expect(copy()).toEqual({ chatRows: 0, messages: 0 });
  expect([
    count("reactions"),
    count("stickers"),
    count("message_details"),
  ]).toEqual([2, 1, 1]);
});

// backfill-after-live-keeps-order: the backfill writes old versions with higher rowids than the live copier's newer ones.
it("backfill-after-live-keeps-order: the live copier wrote the newer version first; the reads still take each field right", () => {
  const { all, beforeChatRows, copy, detailsOf, event, shownReactions } =
    setUp();
  const x = event("m.room.message", ANA, { body: "x", msgtype: "m.text" });
  const m = event("m.room.message", ME, {
    body: "see a",
    "com.beeper.linkpreviews": [
      { matched_url: "https://example.com/a", "og:title": "P1" },
    ],
    "m.relates_to": { "m.in_reply_to": { event_id: x } },
    msgtype: "m.text",
  });
  const like = event("m.reaction", ANA, {
    "m.relates_to": { event_id: m, key: "👍", rel_type: "m.annotation" },
  });
  const sticker = event("m.sticker", ANA, {
    body: "😺",
    info: {},
    url: "mxc://life.local/s",
  });
  copy();
  beforeChatRows();
  const edit = event("m.room.message", ME, {
    body: "* see b",
    "m.new_content": {
      body: "see b",
      "com.beeper.linkpreviews": [
        { matched_url: "https://example.com/b", "og:title": "P2" },
      ],
    },
    "m.relates_to": { event_id: m, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  event("m.room.redaction", ANA, {}, { redacts: like });
  event("m.room.redaction", ANA, {}, { redacts: sticker });
  copy();
  // The live rows came first: the edit's details, the removals; the originals after them.
  expect(
    all<{ stream: number }>(
      "select stream from message_details where eventId = ? order by rowid",
      m
    )
  ).toEqual([{ stream: streamOf(edit) }, { stream: streamOf(m) }]);
  expect(
    all<{ removed: number }>("select removed from reactions order by rowid")
  ).toEqual([{ removed: 1 }, { removed: 0 }]);
  expect(detailsOf(m)).toEqual({
    editedAt: at(streamOf(edit)),
    kind: null,
    preview: JSON.stringify({
      description: null,
      image: null,
      title: "P2",
      url: "https://example.com/b",
    }),
    replyTo: x,
  });
  expect(shownReactions(m)).toEqual([]);
  expect(
    all<{ n: number }>(
      "select count(*) as n from stickers s where removed = 0 and not exists (select 1 from stickers r where r.eventId = s.eventId and r.removed = 1)"
    )
  ).toEqual([{ n: 0 }]);
});

describe("bridged Synapse copy", () => {
  it("source-shape-drift: a homeserver without current_state_events is named drift before any read; with it the copy runs", () => {
    const s = setUp();
    s.event("m.room.message", ANA, { body: "hi", msgtype: "m.text" });
    s.hs.run("alter table current_state_events rename to drifted");
    expect(s.copy).toThrow(
      new StoreShapeError("synapse:line", "missing table current_state_events")
    );
    s.hs.run("alter table drifted rename to current_state_events");
    expect(s.copy().messages).toBe(1);
  });
});
