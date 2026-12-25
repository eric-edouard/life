import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { SOURCE_NAMES } from "../../core/source-name";
import {
  ANA,
  BOT,
  ME,
  ROOM,
  lineHomeserver as stores,
} from "../../test-data/matrix-homeserver-fixture";
import {
  BRIDGED_CHAT_TABLES,
  openBridged,
  withBridgedArchive,
} from "../archive/archive-store";
import { incomingArchived } from "../archive/archived";
import { localpartOf, OWNER, SYNAPSE } from "../matrix/matrix-homeserver";
import type { Network } from "../shared/networks";
import { NETWORKS, networkNamed, telegramCallOf } from "../shared/networks";
import { portalOf, recordedGroupOf, bridgedSource } from "./bridged";
import { copyBridged } from "./bridged-copy";
import { readBridged } from "./bridged-reads";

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

  expect(
    copyBridged("line", archive, Date.now(), synapse).messages
  ).toBeGreaterThan(0);
  expect(copyBridged("line", archive, Date.now(), synapse).messages).toBe(0);
  // A new message later: only it is copied.
  event("m.room.message", ANA, { body: "here", msgtype: "m.text" });
  expect(copyBridged("line", archive, Date.now(), synapse).messages).toBe(1);

  const read = readBridged(NETWORKS[0], new Date(0), undefined, { archive });
  expect(
    read.map((e) => [e.text, e.fromMe, e.sender, e.deleted ?? false])
  ).toEqual([
    ["see you at 9", false, "u1", false],
    ["ok", true, "me", false],
    // A photo sent with no caption: its file's name is no words of hers.
    ["", false, "u1", true],
    ["here", false, "u1", false],
  ]);
  expect(read[0]?.chatName).toBe("Ana");
  expect(read[2]?.files?.[0]?.mime).toBe("image/jpeg");
  const deleted = new Database(join(archive, "line.sqlite"))
    .query<{ text: string }, []>("select text from deleted")
    .all();
  expect(deleted).toEqual([{ text: "a.jpg" }]);
});

test("bridged-uncommitted-event: a later visible event never moves the copy past one not yet committed", () => {
  const { event, hs, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const copy = () => copyBridged("line", archive, Date.now(), synapse).messages;
  event("m.room.message", ANA, { body: "sent later", msgtype: "m.text" });
  hs.run("update events set stream_ordering = 9");
  hs.run("update stream_positions set stream_id = 0");
  expect(copy()).toBe(0);
  const late = event("m.room.message", ANA, {
    body: "sent earlier",
    msgtype: "m.text",
  });
  hs.run("update events set stream_ordering = 1 where event_id = ?", [late]);
  hs.run("update stream_positions set stream_id = 9");
  expect(copy()).toBe(2);
});

test("owner-sender-mapped: what he sends from the real app under double puppeting is stored as his ghost, as before", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const before = event("m.room.message", ME, { body: "ok", msgtype: "m.text" });
  const after = event("m.room.message", OWNER, {
    body: "ok",
    msgtype: "m.text",
  });
  event("m.reaction", OWNER, {
    "m.relates_to": { event_id: before, key: "👍", rel_type: "m.annotation" },
  });
  copyBridged("line", archive, Date.now(), synapse);
  const db = new Database(join(archive, "line.sqlite"));
  const stored = db
    .query<object, []>(
      "select eventId, sender, senderName, fromMe from messages order by rowid"
    )
    .all();
  expect(stored).toEqual([
    { eventId: before, fromMe: 1, sender: "u_me", senderName: "Me" },
    { eventId: after, fromMe: 1, sender: "u_me", senderName: "Me" },
  ]);
  expect(db.query("select sender, fromMe from reactions").all()).toEqual([
    { fromMe: 1, sender: "u_me" },
  ]);
  db.close();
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
    undefined,
    { archive }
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
  expect(line.callOf("Missed video call")).toEqual({
    missed: true,
    seconds: 0,
    video: true,
  });
  expect(line.callOf("Voice call (0s)")).toEqual({
    seconds: 0,
    video: false,
  });
  expect(line.callOf("Voice call")).toBeUndefined();
});

// Regression case telegram-call-notices-are-calls: Telegram's call notices reached memory as words, not calls.
test("telegram-call-notices-are-calls: the Telegram bridge's call notices are phone calls, read as units read them", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const notice = (body: string) =>
    event("m.room.message", ANA, { body, msgtype: "m.notice" });
  notice("Call ended (1 minute and 5 seconds)");
  notice("Video call missed");
  event("m.room.message", ANA, { body: "Call missed", msgtype: "m.text" });
  copyBridged("line", archive, clock().getTime(), synapse);
  const telegram = networkNamed("telegram");
  expect(telegram.callOf).toBe(telegramCallOf);
  // This made-up homeserver bridges LINE; the notices read through Telegram's own `callOf`.
  const read = readBridged(
    { ...NETWORKS[0], callOf: telegramCallOf },
    new Date(0),
    undefined,
    { archive }
  );
  expect(read.map((e) => [e.text, e.phoneCall])).toEqual([
    ["Call ended (1 minute and 5 seconds)", { seconds: 65, video: false }],
    ["Video call missed", { seconds: 0, video: true }],
    ["Call missed", undefined],
  ]);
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
  const read = readBridged(network, new Date(at), new Date(at + 1000), {
    archive,
  });
  expect(read.map((e) => [e.text, e.phoneCall])).toEqual([
    ["ana started an audio call", { seconds: 2, until, video: false }],
    ["same time, ordinary message", undefined],
  ]);
  expect(
    readBridged(network, new Date(at + 1000), undefined, { archive })
  ).toMatchObject([{ text: "outside" }]);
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
    undefined,
    { archive }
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
    readBridged(net, new Date(at), undefined, { archive }).map(
      (e) => e.phoneCall
    )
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
    readBridged(network, new Date(at + from), undefined, { archive }).map(
      (e) => [e.fromMe, e.phoneCall]
    );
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
      readBridged(network, new Date(at), undefined, { archive }).map(
        (e) => e.phoneCall
      )
    ).toEqual([{ video: false }, { video: false }]);
    expect(
      readBridged(network, new Date(at + 350), new Date(at + 500), { archive })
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
    readBridged(network, new Date(at), undefined, { archive }).map(
      (e) => e.phoneCall
    )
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
    readBridged(network, new Date(at), undefined, { archive }).map(
      (e) => e.phoneCall
    )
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
  const events = readBridged(network, new Date(at), undefined, { archive });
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
  const full = readBridged(network, new Date(0), undefined, { archive });
  expect(full.map((e) => e.phoneCall)).toEqual([
    { video: false },
    { seconds: 0, video: false },
  ]);
  expect(
    readBridged(network, new Date(at), new Date(at + 2 * hour), { archive })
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
    const whole = readBridged(network, new Date(0), undefined, { archive });
    expect(whole.map((e) => e.phoneCall)).toEqual(
      starts.map(() => ({ video: false }))
    );
    expect(
      readBridged(network, new Date(at), new Date(at + hour), { archive })
    ).toEqual([]);
  }
);

test("every bridged network is a stored source name", () => {
  for (const { name } of NETWORKS) {
    expect(SOURCE_NAMES).toContain(name);
  }
});

// Regression: a room version 12 id has no server part, so a suffix test refused every bridged card (PR 577),
// and each bridge's holds() must only claim rooms belonging to its own portal database (#808).
test("a bridged network sends only into its own bridge's rooms on the homeserver, whatever their id's shape, and launches no desktop app", () => {
  const bridgesDir = join(SYNAPSE, "..", "..");
  const igDbPath = join(bridgesDir, "instagram", "instagram.db");
  const lineDbPath = join(bridgesDir, "line", "line.db");
  mkdirSync(join(SYNAPSE, ".."), { recursive: true });
  mkdirSync(join(bridgesDir, "instagram"), { recursive: true });
  mkdirSync(join(bridgesDir, "line"), { recursive: true });
  rmSync(SYNAPSE, { force: true });
  rmSync(igDbPath, { force: true });
  rmSync(lineDbPath, { force: true });
  const db = new Database(SYNAPSE);
  db.run("create table rooms (room_id text not null)");
  db.run("insert into rooms values ('!AbCdEf123')");
  db.close();
  const igDb = new Database(igDbPath);
  igDb.run(
    "create table portal (mxid text, id text, other_user_id text, bridge_id text)"
  );
  igDb.run("create table ghost (id text, identifiers text, bridge_id text)");
  igDb.run("insert into portal values ('!AbCdEf123', 'ig-1', 'u1', 'b1')");
  igDb.close();
  const lineDb = new Database(lineDbPath);
  lineDb.run(
    "create table portal (mxid text, id text, other_user_id text, bridge_id text)"
  );
  lineDb.run("create table ghost (id text, identifiers text, bridge_id text)");
  lineDb.close();
  try {
    const instagram = NETWORKS.find((n) => n.name === "instagram") as Network;
    const line = NETWORKS.find((n) => n.name === "line") as Network;
    const igSource = bridgedSource(instagram);
    const lineSource = bridgedSource(line);
    expect(igSource.send?.holds(["!AbCdEf123", "!x:other.local"])).toEqual([
      "!AbCdEf123",
    ]);
    // LINE must not claim Instagram's room even though both share the homeserver (#808).
    expect(lineSource.send?.holds(["!AbCdEf123", "!x:other.local"])).toEqual(
      []
    );
    expect(igSource.store?.app).toBeUndefined();
  } finally {
    rmSync(SYNAPSE, { force: true });
    rmSync(igDbPath, { force: true });
    rmSync(lineDbPath, { force: true });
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

test("an archive of export rows and bridge rows honors its cutover and adds none", () => {
  const { synapse } = stores();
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
    readBridged(NETWORKS[0], new Date(0), undefined, {
      archive: ig,
      synapse,
    }).map((e) => e.text);
  expect(read()).toEqual(["from the export", "arrived"]);
  copyBridged("line", ig, Date.now(), synapse);
  expect(stored(ig).cutovers).toHaveLength(1);
  expect(read()).toEqual(["from the export", "arrived"]);
  // A network whose bridge is not added yet is a quiet no-op even when the homeserver exists for other bridges.
  expect(copyBridged("telegram", ig, Date.now(), synapse).messages).toBe(0);
});

test("capture-atomic-media-recopy: bridged copy rolls back on mid-transaction failure and resumes cleanly without duplicates", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-interrupt-"));
  const now = Date.UTC(2026, 11, 1, 12, 0);
  event("m.room.message", ANA, { body: "first", msgtype: "m.text" });
  event("m.room.message", ANA, { body: "second", msgtype: "m.text" });
  const db = openBridged("line", archive);
  db.run(
    "create trigger fail_copied before insert on copied begin select raise(abort, 'simulated crash'); end"
  );
  db.close();
  expect(() => copyBridged("line", archive, now, synapse)).toThrow(
    "simulated crash"
  );
  const afterFail = openBridged("line", archive);
  expect(
    afterFail
      .query<{ n: number }, []>("select count(*) as n from messages")
      .get()
  ).toEqual({ n: 0 });
  afterFail.run("drop trigger fail_copied");
  afterFail.close();
  expect(copyBridged("line", archive, now, synapse).messages).toBe(2);
  expect(copyBridged("line", archive, now, synapse).messages).toBe(0);
});

// Regression (#1897): `unique (chat, eventId, text, deleted)` dropped the third row on `A -> B -> A` reverts, leaving stale `B`.
test("bridged edits that revert (A -> B -> A, ping-pong, delete, empty caption) read back the reverted text and stay idempotent", () => {
  const { event, synapse } = stores();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const edit = (target: string, body: string) =>
    event("m.room.message", ANA, {
      body: `* ${body}`,
      "m.new_content": { body },
      "m.relates_to": { event_id: target, rel_type: "m.replace" },
      msgtype: "m.text",
    });

  // Single-pass A -> B -> A revert, plus a no-op repeat A -> A.
  const first = event("m.room.message", ANA, { body: "A", msgtype: "m.text" });
  edit(first, "B");
  edit(first, "A");
  edit(first, "A");

  // Multi-pass A -> B -> A -> B -> C -> A -> deleted.
  const second = event("m.room.message", ANA, {
    body: "one",
    msgtype: "m.text",
  });
  edit(second, "two");
  // Empty caption -> caption -> empty caption on a photo.
  const photo = event("m.room.message", ANA, {
    body: "",
    info: { mimetype: "image/jpeg" },
    msgtype: "m.image",
    url: "mxc://life.local/revertphoto",
  });
  edit(photo, "with caption");
  // 3 versions of first (duplicate A skipped) + 2 of second + 2 of photo + 1 photo file row = 8.
  expect(copyBridged("line", archive, Date.now(), synapse).messages).toBe(8);

  // Across passes: revert second back to "one", then ping-pong to "two", then new "three", then back to "one", then delete.
  edit(second, "one");
  expect(copyBridged("line", archive, Date.now(), synapse).messages).toBe(1);
  expect(
    readBridged(NETWORKS[0], new Date(0), undefined, { archive, synapse }).map(
      (e) => e.text
    )
  ).toEqual(["A", "one", "with caption"]);

  edit(second, "two");
  edit(second, "three");
  edit(second, "one");
  event("m.room.redaction", ANA, {}, { redacts: second });
  // Duplicate redaction changes nothing.
  event("m.room.redaction", ANA, {}, { redacts: second });
  // Revert photo caption back to empty string.
  edit(photo, "");
  expect(copyBridged("line", archive, Date.now(), synapse).messages).toBe(5);

  const read = readBridged(NETWORKS[0], new Date(0), undefined, {
    archive,
    synapse,
  });
  expect(read.map((e) => [e.text, e.deleted ?? false])).toEqual([
    ["A", false],
    ["one", true],
    ["", false],
  ]);

  // First arrival rows only: edits and reverts never create duplicate arrivals.
  expect(incomingArchived("line", "eventId", 1, archive).rows).toHaveLength(3);

  // Direct idempotency: re-inserting the current latest row adds nothing.
  expect(
    withBridgedArchive("line", archive, (a) =>
      a.appendVersions([
        {
          files: [],
          versions: [
            {
              at: "2027-01-15T08:00:01.000Z",
              chat: ROOM,
              chatName: "Ana",
              deleted: 0,
              eventId: first,
              fromMe: 0,
              id: 1,
              seenAt: "2027-01-15T08:00:10.000Z",
              sender: "u1",
              senderName: "Ana",
              text: "A",
              type: "m.text",
            },
          ],
        },
      ])
    )
  ).toBe(0);
});

test("bridged-reactions-time-index: reopening the existing schema indexes reaction windows", () => {
  const db = new Database(":memory:");
  db.run(
    BRIDGED_CHAT_TABLES.replace(
      "create index if not exists reactions_by_at on reactions (at);",
      ""
    )
  );
  db.run(BRIDGED_CHAT_TABLES);
  const plan = db
    .query<{ detail: string }, [string]>(
      "explain query plan select eventId from reactions where at >= ?"
    )
    .all("2026-10-20T00:00:00.000Z")
    .map((r) => r.detail)
    .join(" ");
  expect(plan).toContain("reactions_by_at");
  db.close();
});

/** A LINE bridge's database with one portal, its `ghost` table left out when `isBroken` (a read that fails). */
function portalBridge(other: string | null, isBroken = false) {
  const bridges = mkdtempSync(join(tmpdir(), "bridges-"));
  mkdirSync(join(bridges, "line"));
  const db = new Database(join(bridges, "line", "line.db"));
  db.run("pragma journal_mode = wal");
  db.run(
    "create table portal (bridge_id text, id text, mxid text, other_user_id text)"
  );
  db.run("insert into portal values ('line', 'c1', '!a', ?)", [other]);
  const repair = () =>
    db.run("create table ghost (bridge_id text, id text, identifiers text)");
  if (!isBroken) {
    repair();
  }
  return { bridges, db, repair };
}

test("a portal the bridge writes is seen at the next read", () => {
  const { bridges, db } = portalBridge("u1");
  expect(recordedGroupOf("line", "!b", bridges)).toBeUndefined();
  db.run("insert into portal values ('line', 'c2', '!b', 'u2')");
  expect(portalOf("line", "!b", bridges)?.other).toBe("u2");
  db.close();
});

test("a failed portal read keeps the last good rows; with none, no room reads as a private chat, and it is tried again", () => {
  const read = portalBridge("u1");
  expect(recordedGroupOf("line", "!a", read.bridges)).toBe(false);
  read.db.run("drop table ghost");
  expect(recordedGroupOf("line", "!a", read.bridges)).toBe(false);
  read.db.close();
  const unread = portalBridge("u1", true);
  expect(recordedGroupOf("line", "!a", unread.bridges)).toBe(true);
  unread.repair();
  expect(recordedGroupOf("line", "!a", unread.bridges)).toBe(false);
  unread.db.close();
});
