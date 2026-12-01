import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SourceName } from "../core/names";
import {
  bridgedSource,
  copierOf,
  copyBeeper,
  copyBridged,
  openBridged,
  readBridged,
} from "./bridged";
import { BRIDGES, localpartOf, SYNAPSE } from "./matrix";
import { NETWORKS, type Network } from "./networks";

const BOT = "@linebot:life.local";
const ANA = "@line_u1:life.local";
const ME = "@line_u_me:life.local";
// A room version 12 id: no server part, so only the homeserver can say it is its own.
const ROOM = "!AbCd123";

/** A made-up homeserver and LINE bridge: Ana and him in one room, the bridge's bot joined. */
function stores() {
  const dir = join(BRIDGES, "line");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "config.yaml"),
    "appservice:\n  bot:\n    username: linebot\n  username_template: line_{{.}}\n"
  );
  const bridge = new Database(join(dir, "line.db"));
  bridge.run("create table if not exists user_login (id text)");
  bridge.run("delete from user_login");
  bridge.run("insert into user_login values ('uMe')");
  bridge.close();
  const synapse = join(
    mkdtempSync(join(tmpdir(), "synapse-")),
    "homeserver.db"
  );
  const hs = new Database(synapse);
  hs.run(`create table events (stream_ordering integer primary key, event_id text, room_id text, type text,
    sender text, origin_server_ts integer, rejection_reason text, outlier integer default 0)`);
  hs.run("create table event_json (event_id text, json text)");
  hs.run("create table rooms (room_id text)");
  hs.run("insert into rooms values (?)", [ROOM]);
  hs.run(`create table room_memberships (room_id text, user_id text, membership text, display_name text,
    event_stream_ordering integer)`);
  hs.run(
    "create table current_state_events (event_id text, room_id text, type text)"
  );
  for (const [user, name] of [
    [BOT, "LINE bridge bot"],
    [ANA, "Ana"],
    [ME, "Me"],
  ] as const) {
    hs.run("insert into room_memberships values (?, ?, 'join', ?, 1)", [
      ROOM,
      user,
      name,
    ]);
  }
  let n = 0;
  const event = (
    type: string,
    sender: string,
    content: object,
    extra: object = {},
    at = 1_800_000_000_000 + (n + 1) * 1000
  ) => {
    n += 1;
    const id = `$e${n}`;
    hs.run("insert into events values (?, ?, ?, ?, ?, ?, null, 0)", [
      n,
      id,
      ROOM,
      type,
      sender,
      at,
    ]);
    hs.run("insert into event_json values (?, ?)", [
      id,
      JSON.stringify({ content, ...extra }),
    ]);
    return id;
  };
  return { event, hs, synapse };
}

test("a bridged chat keeps every version: the message, its edit, its deletion with the text, his own, a file", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const hi = event("m.room.message", ANA, {
    body: "see you at 8",
    msgtype: "m.text",
  });
  event("m.room.message", ANA, {
    body: "* see you at 9",
    "m.new_content": { body: "see you at 9" },
    "m.relates_to": { event_id: hi, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  event("m.room.message", ME, { body: "ok", msgtype: "m.text" });
  const photo = event("m.room.message", ANA, {
    body: "a.jpg",
    info: { mimetype: "image/jpeg" },
    msgtype: "m.image",
    url: "mxc://life.local/abcdefgh",
  });
  event("m.room.message", BOT, { body: "Connected", msgtype: "m.notice" });
  // A reaction removed: never a deletion of anything.
  const like = event("m.reaction", ANA, {});
  event("m.room.redaction", ANA, {}, { redacts: like });
  event("m.room.redaction", ANA, {}, { redacts: photo });

  expect(copyBridged("line", archive, Date.now(), synapse)).toBeGreaterThan(0);
  expect(copyBridged("line", archive, Date.now(), synapse)).toBe(0);
  // A new message later: only it is copied.
  event("m.room.message", ANA, { body: "here", msgtype: "m.text" });
  expect(copyBridged("line", archive, Date.now(), synapse)).toBe(1);

  const read = readBridged(NETWORKS[0], new Date(0), archive);
  expect(
    read.map((e) => [e.text, e.fromMe, e.sender, e.deleted ?? false])
  ).toEqual([
    ["see you at 9", false, "u1", false],
    ["ok", true, "me", false],
    ["a.jpg", false, "u1", true],
    ["here", false, "u1", false],
  ]);
  expect(read[0]?.chatName).toBe("Ana");
  expect(read[2]?.files?.[0]?.mime).toBe("image/jpeg");
  const deleted = new Database(join(archive, "line.sqlite"))
    .query<{ text: string }, []>("select text from deleted")
    .all();
  expect(deleted).toEqual([{ text: "a.jpg" }]);
});

test("a login id becomes the localpart the bridge writes for it", () => {
  expect(localpartOf("uMe")).toBe("u_me");
  expect(localpartOf("a_b c")).toBe("a__b=20c");
});

test("a network's call notices are phone calls: a start takes its length from its end, which goes", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const notice = (body: string) =>
    event("m.room.message", ANA, { body, msgtype: "m.notice" });
  notice("ana started an audio call");
  event("m.room.message", ANA, { body: "can you hear me", msgtype: "m.text" });
  notice("Audio call ended");
  notice("You missed a video chat");
  // A start then "You missed": one call, not picked up. A start with no end or miss has no length.
  notice("ana started a video chat");
  notice("You missed a video chat");
  notice("ana started an audio call");
  // Typed by a person, not the bridge: words, never a call.
  event("m.room.message", ANA, { body: "Audio call ended", msgtype: "m.text" });
  copyBridged("line", archive, Date.now(), synapse);

  const [line, instagram] = NETWORKS;
  // This made-up homeserver bridges LINE; Instagram's notices read through its own `callOf`.
  const read = readBridged(
    { ...line, callOf: instagram.callOf },
    new Date(0),
    archive
  );
  expect(read.map((e) => [e.text, e.phoneCall])).toEqual([
    [
      "ana started an audio call",
      { seconds: 2, until: "2027-01-15T08:00:03.000Z", video: false },
    ],
    ["can you hear me", undefined],
    ["You missed a video chat", { seconds: 0, video: true }],
    ["ana started a video chat", { seconds: 0, video: true }],
    ["ana started an audio call", { video: false }],
    ["Audio call ended", undefined],
  ]);
  expect(line.callOf("Voice call (1h2m3s)")).toEqual({
    seconds: 3723,
    video: false,
  });
  expect(line.callOf("Missed video call")).toEqual({ seconds: 0, video: true });
  expect(line.callOf("Voice call")).toBeUndefined();
});

test("a trailing notice can finish a bounded call without bringing other events across the read edge", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const network = { ...line, callOf: instagram.callOf };
  const at = 1_800_000_000_000;
  event(
    "m.room.message",
    ANA,
    { body: "ana started an audio call", msgtype: "m.notice" },
    {},
    at
  );
  event(
    "m.room.message",
    ANA,
    { body: "same time, ordinary message", msgtype: "m.text" },
    {},
    at
  );
  event(
    "m.room.message",
    ANA,
    { body: "outside", msgtype: "m.notice" },
    {},
    at + 1000
  );
  event(
    "m.room.message",
    ANA,
    { body: "Audio call ended", msgtype: "m.notice" },
    {},
    at + 2000
  );
  copyBridged("line", archive, Date.now(), synapse);

  const until = new Date(at + 2000).toISOString();
  const read = readBridged(network, new Date(at), archive, new Date(at + 1000));
  expect(read.map((e) => [e.text, e.phoneCall])).toEqual([
    ["ana started an audio call", { seconds: 2, until, video: false }],
    ["same time, ordinary message", undefined],
  ]);
  expect(readBridged(network, new Date(at + 1000), archive)).toMatchObject([
    { text: "outside" },
  ]);
});

test("overlapping indistinguishable starts do not acquire arbitrary durations", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const notice = (body: string) =>
    event("m.room.message", ANA, { body, msgtype: "m.notice" });
  notice("ana started an audio call");
  notice("ana started a video chat");
  notice("Video chat ended");
  notice("ana started an audio call");
  notice("Audio call ended");
  notice("Audio call ended");
  copyBridged("line", archive, Date.now(), synapse);

  const read = readBridged(
    { ...line, callOf: instagram.callOf },
    new Date(0),
    archive
  );
  expect(read.map((e) => e.phoneCall)).toEqual([
    { video: false },
    { seconds: 1, until: "2027-01-15T08:00:03.000Z", video: true },
    { video: false },
  ]);
});

test("an ambiguous miss cannot create another call and short observed ends are picked up", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const at = 1_800_000_000_000;
  const notice = (body: string, time: number) =>
    event("m.room.message", ANA, { body, msgtype: "m.notice" }, {}, time);
  notice("ana started an audio call", at);
  notice("kit started an audio call", at + 200);
  notice("You missed an audio call", at + 300);
  notice("Audio call ended", at + 400);
  notice("ana started an audio call", at + 1000);
  notice("Audio call ended", at + 1200);
  copyBridged("line", archive, Date.now(), synapse);
  const net = { ...line, callOf: instagram.callOf };
  const ended = new Date(at + 1200).toISOString();
  expect(
    readBridged(net, new Date(at), archive).map((e) => e.phoneCall)
  ).toEqual([
    { video: false },
    { video: false },
    { seconds: 1, until: ended, video: false },
  ]);
});

test("an incoming missed bridge call leaves the owner's outgoing start open", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const network = { ...line, callOf: instagram.callOf };
  const at = 1_800_000_000_000;
  const notice = (sender: string, body: string, ms: number) =>
    event("m.room.message", sender, { body, msgtype: "m.notice" }, {}, at + ms);
  notice(ME, "owner started an audio call", 0);
  notice(ANA, "You missed an audio call", 1000);
  notice(ME, "Audio call ended", 4000);
  copyBridged("line", archive, Date.now(), synapse);
  const read = (from: number) =>
    readBridged(network, new Date(at + from), archive).map((e) => [
      e.fromMe,
      e.phoneCall,
    ]);
  const until = new Date(at + 4000).toISOString();
  expect(read(0)).toEqual([
    [true, { seconds: 4, until, video: false }],
    [false, { seconds: 0, video: false }],
  ]);
  expect(read(1000)).toEqual([[false, { seconds: 0, video: false }]]);
});

test.each([
  ["incoming then outgoing", [ANA, ME]],
  ["outgoing then incoming", [ME, ANA]],
])(
  "an ambiguous end followed by an incoming miss reports only the two original starts (%s)",
  (_label, senders) => {
    const { event, synapse } = stores();
    const archive = mkdtempSync(join(tmpdir(), "archive-"));
    const [line, instagram] = NETWORKS;
    const network = { ...line, callOf: instagram.callOf };
    const at = 1_800_000_000_000;
    const notice = (sender: string, body: string, time: number) =>
      event("m.room.message", sender, { body, msgtype: "m.notice" }, {}, time);
    notice(senders[0] as string, "ana started an audio call", at);
    notice(senders[1] as string, "kit started an audio call", at + 200);
    notice(ANA, "Audio call ended", at + 300);
    notice(ANA, "You missed an audio call", at + 400);
    copyBridged("line", archive, Date.now(), synapse);
    expect(
      readBridged(network, new Date(at), archive).map((e) => e.phoneCall)
    ).toEqual([{ video: false }, { video: false }]);
    expect(
      readBridged(network, new Date(at + 350), archive, new Date(at + 500))
    ).toEqual([]);
  }
);

test("an ambiguous miss does not discard an outgoing start that can still explain a later end", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const network = { ...line, callOf: instagram.callOf };
  const at = 1_800_000_000_000;
  const notice = (sender: string, body: string, sec: number) =>
    event(
      "m.room.message",
      sender,
      { body, msgtype: "m.notice" },
      {},
      at + sec * 1000
    );
  notice(ANA, "ana started an audio call", 0);
  notice(ANA, "ana started an audio call", 10);
  notice(ME, "kit started an audio call", 20);
  notice(ANA, "Audio call ended", 30);
  notice(ANA, "You missed an audio call", 40);
  notice(ANA, "ana started an audio call", 43_211);
  notice(ANA, "Audio call ended", 43_212);
  notice(ANA, "You missed an audio call", 43_213);
  copyBridged("line", archive, Date.now(), synapse);
  expect(
    readBridged(network, new Date(at), archive).map((e) => e.phoneCall)
  ).toEqual([
    { video: false },
    { video: false },
    { video: false },
    { video: false },
  ]);
});

test("an incoming miss after an unrelated ambiguous outgoing end keeps its confirmed missed status", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const network = { ...line, callOf: instagram.callOf };
  const at = 1_800_000_000_000;
  const notice = (sender: string, body: string, sec: number) =>
    event(
      "m.room.message",
      sender,
      { body, msgtype: "m.notice" },
      {},
      at + sec * 1000
    );
  notice(ME, "kit started an audio call", 0);
  notice(ME, "kit started an audio call", 1);
  notice(ANA, "Audio call ended", 2);
  notice(ANA, "ana started an audio call", 3);
  notice(ANA, "You missed an audio call", 4);
  copyBridged("line", archive, Date.now(), synapse);
  expect(
    readBridged(network, new Date(at), archive).map((e) => e.phoneCall)
  ).toEqual([{ video: false }, { video: false }, { seconds: 0, video: false }]);
});

test("a long chain of hourly calls after an unmatched start stays fast", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const network = { ...line, callOf: instagram.callOf };
  const at = 1_800_000_000_000;
  const hour = 3_600_000;
  const notice = (sender: string, body: string, time: number) =>
    event("m.room.message", sender, { body, msgtype: "m.notice" }, {}, time);
  notice(ME, "kit started an audio call", at);
  for (let i = 1; i <= 250; i += 1) {
    notice(ANA, "ana started an audio call", at + i * hour);
    notice(ANA, "Audio call ended", at + i * hour + 1000);
  }
  copyBridged("line", archive, Date.now(), synapse);
  const started = performance.now();
  const events = readBridged(network, new Date(at), archive);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(events).toHaveLength(251);
});

test("a full bridge read and a bounded one pair a miss with the same unexpired start", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const [line, instagram] = NETWORKS;
  const network = { ...line, callOf: instagram.callOf };
  const at = 1_800_000_000_000;
  const hour = 3_600_000;
  const notice = (body: string, time: number) =>
    event("m.room.message", ANA, { body, msgtype: "m.notice" }, {}, time);
  notice("ana started an audio call", at - 13 * hour);
  notice("kit started an audio call", at - 3 * hour);
  notice("You missed an audio call", at + hour);
  copyBridged("line", archive, Date.now(), synapse);
  const full = readBridged(network, new Date(0), archive);
  expect(full.map((e) => e.phoneCall)).toEqual([
    { video: false },
    { seconds: 0, video: false },
  ]);
  expect(
    readBridged(network, new Date(at), archive, new Date(at + 2 * hour))
  ).toEqual(full.filter((e) => Date.parse(e.at) >= at));
});

test.each([
  { ends: [-10], name: "one read edge", starts: [-13, -11] },
  {
    ends: [-29, -21, -13, -5],
    name: "several read edges",
    starts: [-37, -31, -23, -15, -7],
  },
])(
  "a bounded read consumes the same outcomes across $name",
  ({ ends, starts }) => {
    const { event, synapse } = stores();
    const archive = mkdtempSync(join(tmpdir(), "archive-"));
    const [line, instagram] = NETWORKS;
    const network = { ...line, callOf: instagram.callOf };
    const at = 1_800_000_000_000;
    const hour = 3_600_000;
    const notice = (body: string, hours: number) =>
      event(
        "m.room.message",
        ANA,
        { body, msgtype: "m.notice" },
        {},
        at + hours * hour
      );
    for (const start of starts) {
      notice("ana started an audio call", start);
    }
    for (const end of ends) {
      notice("Audio call ended", end);
    }
    notice("You missed an audio call", 0);
    copyBridged("line", archive, Date.now(), synapse);
    const whole = readBridged(network, new Date(0), archive);
    expect(whole.map((e) => e.phoneCall)).toEqual(
      starts.map(() => ({ video: false }))
    );
    expect(
      readBridged(network, new Date(at), archive, new Date(at + hour))
    ).toEqual([]);
  }
);

test("every bridged network is a stored source name", () => {
  for (const { name } of NETWORKS) {
    expect(SourceName.options).toContain(name);
  }
});

/** A made-up Beeper Desktop store: one chat with Ana on `account`, `messages` as [id, ms, text, deleted]. */
function beeperStore(
  messages: [number, number, string, number][],
  account = "line.u0"
) {
  const dir = mkdtempSync(join(tmpdir(), "beeper-"));
  const db = new Database(join(dir, "index.db"));
  db.run("create table threads (threadID text, accountID text, thread text)");
  db.run(
    "create table participants (room_id text, id text, full_name text, is_self integer)"
  );
  db.run(`create table mx_room_messages (id integer, eventID text, roomID text, senderContactID text,
    isSentByMe integer, timestamp integer, type text, message text, isDeleted integer)`);
  db.run("insert into threads values ('!b1:beeper.local', ?, '{}')", [account]);
  db.run(
    `insert into participants values ('!b1:beeper.local', '@ana:beeper.local', 'Ana', 0)`
  );
  for (const [id, ms, text, deleted] of messages) {
    db.run(
      "insert into mx_room_messages values (?, ?, '!b1:beeper.local', '@ana:beeper.local', 0, ?, 'TEXT', ?, ?)",
      [id, `$e${id}`, ms, JSON.stringify({ text }), deleted]
    );
  }
  db.close();
  return dir;
}

test("LINE without its bridge is copied from Beeper: only after the bridge's newest message, every version kept", () => {
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const db = openBridged("line", archive);
  // The bridge copied one message at 10:00 (its room is the homeserver's); Beeper also holds an earlier one, from the
  // bridge's time. A later chat Beeper no longer holds was Beeper's, not the bridge's: it moves nothing.
  db.run(`insert into messages (id, eventId, chat, fromMe, at, type, text, deleted, seenAt)
    values (1, '$x', '!r1', 0, '2026-11-05T10:00:00.000Z', 'm.text', 'from the bridge', 0, '2026-11-05T10:00:01.000Z')`);
  db.run(`insert into messages (id, eventId, chat, fromMe, at, type, text, deleted, seenAt)
    values (9, '$y', '!gone:beeper.local', 0, '2026-11-05T12:00:00.000Z', 'TEXT', 'a chat Beeper dropped', 0, '2026-11-05T12:00:01.000Z')`);
  db.close();
  const synapse = join(
    mkdtempSync(join(tmpdir(), "synapse-")),
    "homeserver.db"
  );
  const hs = new Database(synapse);
  hs.run("create table rooms (room_id text)");
  hs.run("insert into rooms values ('!r1')");
  hs.close();
  const at = (hh: number) => Date.parse(`2026-11-05T${hh}:00:00.000Z`);
  const beeper = beeperStore([
    [1, at(9), "Beeper's copy of the bridge's time", 0],
    [2, at(11), "the heater is in", 0],
  ]);
  expect(copierOf("telegram", beeper)).toBeUndefined();
  expect(copierOf("telegram", beeperStore([], "local-telegram_u0"))).toBe(
    "beeper"
  );
  const copy = () => copyBeeper("line", archive, beeper, Date.now(), synapse);
  expect(copy()).toBe(1);
  expect(copy()).toBe(0);
  // Ana edits, then deletes it: each a version.
  const store = new Database(join(beeper, "index.db"));
  store.run(
    `update mx_room_messages set message = '{"text":"the heater is in now"}' where id = 2`
  );
  expect(copy()).toBe(1);
  store.run(
    "update mx_room_messages set message = '{}', isDeleted = 1 where id = 2"
  );
  store.close();
  expect(copy()).toBe(1);

  const read = readBridged(NETWORKS[0], new Date(0), archive);
  expect(read.map((e) => [e.text, e.chatName, e.deleted ?? false])).toEqual([
    ["from the bridge", undefined, false],
    ["the heater is in now", "Ana", true],
    ["a chat Beeper dropped", undefined, false],
  ]);
});

test("Beeper closed: its store can't be read, so the archive opens Beeper and the copy fails until it can", () => {
  // A closed Beeper leaves a WAL store with no `-shm`: macOS's SQLite refuses to open it read-only.
  const closed = beeperStore(
    [[1, Date.now(), "the heater is in", 0]],
    "local-telegram_u0"
  );
  const store = new Database(join(closed, "index.db"));
  store.run("pragma journal_mode = wal");
  store.close();
  expect(copierOf("telegram", closed)).toBe("beeper-closed");
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const copy = () => copyBeeper("telegram", archive, closed);
  // Every pass fails while it is closed: the archive's incident for the store stays open until a copy reads it again.
  expect(copy).toThrow("Beeper is closed");
  expect(copy).toThrow("Beeper is closed");
  // Beeper runs again: its store has its `-shm`.
  const running = new Database(join(closed, "index.db"));
  running.query("select 1 from threads").get();
  expect(copierOf("telegram", closed)).toBe("beeper");
  expect(copy()).toBe(1);
  running.close();
});

// Regression: a room version 12 id has no server part, so a suffix test refused every bridged card (PR 577).
test("a bridged network sends into the homeserver's own rooms, whatever their id's shape, never a Beeper chat", () => {
  mkdirSync(join(SYNAPSE, ".."), { recursive: true });
  const db = new Database(SYNAPSE);
  db.run("create table rooms (room_id text not null)");
  db.run("insert into rooms values ('!AbCdEf123')");
  db.close();
  try {
    const instagram = NETWORKS.find((n) => n.name === "instagram") as Network;
    expect(
      bridgedSource(instagram).send?.holds(["!AbCdEf123", "!x:beeper.local"])
    ).toEqual(["!AbCdEf123"]);
  } finally {
    rmSync(SYNAPSE);
  }
});

/** A made-up archive row: `at`, `seenAt` and the message's text, in `chat`. */
const row = (
  db: Database,
  [chat, eventId, at, seenAt, text]: [string, string, string, string, string],
  id = 1
) =>
  db.run(
    `insert into messages (id, eventId, chat, fromMe, at, type, text, deleted, seenAt)
     values (?, ?, ?, 0, ?, 'm.text', ?, 0, ?)`,
    [id, eventId, chat, at, text, seenAt]
  );
const stored = (dir: string) => {
  const db = new Database(join(dir, "line.sqlite"));
  const rows = db.query("select rowid, * from messages order by rowid").all();
  const cutovers = db
    .query<{ at: string }, []>("select at from cutover order by rowid")
    .all()
    .map((c) => c.at);
  db.close();
  return { cutovers, rows };
};

test("a network is copied from Beeper until he links its bridge, then from the bridge", () => {
  stores();
  const beeper = beeperStore([[1, Date.now(), "hi", 0]]);
  const none = beeperStore([], "whatsapp.u0");
  const logins = (rows: string[]) => {
    const db = new Database(join(BRIDGES, "line", "line.db"));
    db.run("delete from user_login");
    for (const id of rows) {
      db.run("insert into user_login values (?)", [id]);
    }
    db.close();
  };
  // Added, no login yet: Beeper while it holds the network, the bridge when it doesn't, and nothing is lost either way.
  logins([]);
  expect(copierOf("line", beeper)).toBe("beeper");
  expect(copierOf("line", none)).toBe("bridge");
  logins(["uMe"]);
  expect(copierOf("line", beeper)).toBe("bridge");
});

test("the switch from Beeper to the bridge: each message once, nothing lost, nothing rewritten, and a second pass adds no cutover", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const db = openBridged("line", archive);
  db.run("insert into cutover values ('2026-10-30T00:00:00.000Z')");
  const BEEPER_CHAT = "!b1:beeper.local";
  // An earlier bridge era (5 Nov), then what Beeper copied until 12:03, seen a few seconds after each.
  row(db, [
    ROOM,
    "$old",
    "2026-11-05T10:00:00.000Z",
    "2026-11-05T10:00:01.000Z",
    "from the first bridge era",
  ]);
  row(
    db,
    [
      BEEPER_CHAT,
      "$b1",
      "2026-11-06T11:50:00.000Z",
      "2026-11-06T11:50:04.000Z",
      "see you at 8",
    ],
    2
  );
  row(
    db,
    [
      BEEPER_CHAT,
      "$b2",
      "2026-11-06T12:03:00.000Z",
      "2026-11-06T12:03:05.000Z",
      "ok",
    ],
    3
  );
  db.close();
  // He links: the bridge backfills the two he already has (new ids) and gets what came after.
  const at = (hhmm: string) => Date.parse(`2026-11-06T${hhmm}:00.000Z`);
  event(
    "m.room.message",
    ANA,
    { body: "see you at 8", msgtype: "m.text" },
    {},
    at("11:50")
  );
  event(
    "m.room.message",
    ME,
    { body: "ok", msgtype: "m.text" },
    {},
    at("12:03")
  );
  event(
    "m.room.message",
    ANA,
    { body: "back", msgtype: "m.text" },
    {},
    at("12:05")
  );
  event(
    "m.room.message",
    ANA,
    { body: "more", msgtype: "m.text" },
    {},
    at("12:10")
  );
  const before = stored(archive);
  const now = Date.parse("2026-11-18T09:00:00.000Z");
  expect(copyBridged("line", archive, now, synapse)).toBe(4);

  const after = stored(archive);
  expect(after.cutovers).toEqual([
    "2026-10-30T00:00:00.000Z",
    "2026-11-06T12:03:00.001Z",
  ]);
  const read = () =>
    readBridged(NETWORKS[0], new Date(0), archive, undefined, synapse).map(
      (e) => e.text
    );
  expect(read()).toEqual([
    "from the first bridge era",
    "see you at 8",
    "ok",
    "back",
    "more",
  ]);
  // A second pass, and one with a new message: no second cutover.
  expect(copyBridged("line", archive, now, synapse)).toBe(0);
  event("m.room.message", ANA, { body: "later", msgtype: "m.text" });
  expect(copyBridged("line", archive, now, synapse)).toBe(1);
  expect(stored(archive).cutovers).toEqual(after.cutovers);
  expect(read().at(-1)).toBe("later");
  // Only appended: every row there before is as it was, in its place.
  expect(stored(archive).rows.slice(0, before.rows.length)).toEqual(
    before.rows
  );
  expect(stored(archive).rows.length).toBe(before.rows.length + 5);
});

test("a bridge that copied nothing yet adds its cutover once; an archive of export rows and bridge rows reads the same", () => {
  const { synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const db = openBridged("line", archive);
  db.run("insert into cutover values ('2026-10-29T00:00:00.000Z')");
  row(db, [
    "!b1:beeper.local",
    "$b1",
    "2026-11-06T12:03:00.000Z",
    "2026-11-06T12:03:05.000Z",
    "from Beeper",
  ]);
  db.close();
  copyBridged("line", archive, Date.now(), synapse);
  copyBridged("line", archive, Date.now(), synapse);
  expect(stored(archive).cutovers).toHaveLength(2);

  // An Instagram-shaped archive: its one cutover, export rows, bridge rows (one backfilled from before the cutover).
  const ig = mkdtempSync(join(tmpdir(), "archive-"));
  const igDb = openBridged("line", ig);
  igDb.run("insert into cutover values ('2026-10-29T00:00:00.000Z')");
  row(igDb, [
    "1000",
    "export:1",
    "2024-01-01T00:00:00.000Z",
    "2026-11-12T00:00:00.000Z",
    "from the export",
  ]);
  row(
    igDb,
    [
      ROOM,
      "$back",
      "2026-10-01T00:00:00.000Z",
      "2026-11-01T00:00:00.000Z",
      "backfilled",
    ],
    2
  );
  row(
    igDb,
    [
      ROOM,
      "$new",
      "2026-11-02T00:00:00.000Z",
      "2026-11-02T00:00:01.000Z",
      "arrived",
    ],
    3
  );
  igDb.close();
  const read = () =>
    readBridged(NETWORKS[0], new Date(0), ig, undefined, synapse).map(
      (e) => e.text
    );
  expect(read()).toEqual(["from the export", "arrived"]);
  copyBridged("line", ig, Date.now(), synapse);
  expect(stored(ig).cutovers).toHaveLength(1);
  expect(read()).toEqual(["from the export", "arrived"]);
});
