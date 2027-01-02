import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { FULL, synapseWith } from "../../test-data/matrix-homeserver-fixture";
import {
  BRIDGES,
  bridgeStampOf,
  chatPicturesOf,
  configOf,
  ghostOf,
  mediaOf,
  memberNamesOf,
  readHomeserverRooms,
  readInvitedRooms,
  roomFeaturesOf,
  roomPeopleOf,
  withBridgeDb,
} from "./matrix-homeserver";
import { BRIDGE_LOGIN_SHAPE } from "./matrix-login";

test("the homeserver's rooms are the ones it holds: version 12 ids have no server part and archived rooms may be absent", () => {
  const dir = join(BRIDGES, "..", `hs-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "homeserver.db");
  expect(readHomeserverRooms(file)).toEqual([]);
  const db = new Database(file);
  db.run("create table rooms (room_id text not null)");
  db.run("insert into rooms values ('!AbCdEf123'), ('!OldRoom:life.local')");
  db.close();
  const rooms = readHomeserverRooms(file);
  expect(rooms).toContain("!AbCdEf123");
  expect(rooms).not.toContain("!other:archive.example");
});

test("a room's features are its bridge's own state event; a room with none has none", () => {
  const synapse = synapseWith({ "!a": FULL });
  expect(roomFeaturesOf("!a", synapse)).toEqual(FULL);
  expect(roomFeaturesOf("!b", synapse)).toBeUndefined();
  expect(
    roomFeaturesOf("!a", join(BRIDGES, "no-homeserver.db"))
  ).toBeUndefined();
});

test("a room's people are its joined ghosts, him included; his account, the bot and those who left don't count", () => {
  const synapse = synapseWith({});
  const db = new Database(synapse);
  db.run("alter table current_state_events add column state_key text");
  db.run("alter table current_state_events add column membership text");
  for (const [user, membership] of [
    ["@net_ana:life.local", "join"],
    ["@net_kit:life.local", "join"],
    ["@net_him:life.local", "join"],
    ["@net_bo:life.local", "leave"],
    ["@netbot:life.local", "join"],
    ["@owner:life.local", "join"],
  ] as [string, string][]) {
    db.run(
      "insert into current_state_events (room_id, type, event_id, state_key, membership) values ('!g', 'm.room.member', ?, ?, ?)",
      [`$${user}`, user, membership]
    );
  }
  db.close();
  expect(roomPeopleOf("!g", "@net_:life.local", synapse)).toBe(3);
  expect(roomPeopleOf("!none", "@net_:life.local", synapse)).toBe(0);
  expect(
    roomPeopleOf("!g", "@net_:life.local", join(BRIDGES, "no-homeserver.db"))
  ).toBeUndefined();
});

test("a bridge's ghost is its username template over a localpart; the default template is the bridge's name", () => {
  mkdirSync(join(BRIDGES, "ghosted"), { recursive: true });
  writeFileSync(
    join(BRIDGES, "ghosted", "config.yaml"),
    "appservice:\n  username_template: gh_{{.}}\n"
  );
  mkdirSync(join(BRIDGES, "plain"), { recursive: true });
  writeFileSync(
    join(BRIDGES, "plain", "config.yaml"),
    "appservice:\n  port: 1\n"
  );
  expect(ghostOf("ghosted", "u1")).toBe("@gh_u1:life.local");
  expect(ghostOf("plain", "u1")).toBe("@plain_u1:life.local");
  rmSync(join(BRIDGES, "ghosted"), { force: true, recursive: true });
  rmSync(join(BRIDGES, "plain"), { force: true, recursive: true });
});

test("a bridge's group portals give their avatars as chat pictures by room; a DM's, a roomless or a missing file gives none", () => {
  const bridges = join(BRIDGES, "..", `cp-${crypto.randomUUID()}`);
  expect(chatPicturesOf("line", bridges)).toEqual([]);
  mkdirSync(join(bridges, "line"), { recursive: true });
  const synapse = join(bridges, "synapse", "homeserver.db");
  const media = join(bridges, "synapse", "media_store/local_content/ab/cd");
  mkdirSync(media, { recursive: true });
  writeFileSync(join(media, "group"), "group-image");
  writeFileSync(join(media, "dm"), "dm-image");
  const db = new Database(join(bridges, "line", "line.db"));
  db.run(
    "create table portal (id text, mxid text, room_type text not null default '', avatar_mxc text)"
  );
  db.run(`insert into portal values
    ('g1', '!club:life.local', 'group_dm', 'mxc://life.local/abcdgroup'),
    ('d1', '!sam:life.local', 'dm', 'mxc://life.local/abcddm'),
    ('g2', null, '', 'mxc://life.local/abcdgroup'),
    ('g3', '!gone:life.local', '', 'mxc://life.local/abcdgone'),
    ('g4', '!plain:life.local', '', '')`);
  db.close();
  const pictures = chatPicturesOf("line", bridges, synapse);
  expect(
    pictures.map((p) => [p.chat, Buffer.from(p.bytes).toString()])
  ).toEqual([["!club:life.local", "group-image"]]);
  rmSync(bridges, { force: true, recursive: true });
});

test("his invites are his memberships still 'invite' at the homeserver; a joined room, another user's invite and no homeserver are none", () => {
  const synapse = synapseWith({});
  const db = new Database(synapse);
  for (const [room, user, membership] of [
    ["!old-invite", "@owner:life.local", "invite"],
    ["!joined", "@owner:life.local", "join"],
    ["!theirs", "@net_ana:life.local", "invite"],
  ] as const) {
    db.run("insert into local_current_membership values (?, ?, ?, ?)", [
      room,
      user,
      `$${room}`,
      membership,
    ]);
  }
  db.close();
  expect(readInvitedRooms("@owner:life.local", synapse)).toEqual([
    "!old-invite",
  ]);
  expect(
    readInvitedRooms("@owner:life.local", join(BRIDGES, "no-homeserver.db"))
  ).toEqual([]);
});

test("a bridge's kept config is read again once its file is edited", () => {
  const dir = join(BRIDGES, "edited");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.yaml"), "appservice:\n  port: 1\n");
  expect(configOf("edited").appservice?.port).toBe(1);
  writeFileSync(join(dir, "config.yaml"), "appservice:\n  port: 29318\n");
  expect(configOf("edited").appservice?.port).toBe(29_318);
  rmSync(dir, { force: true, recursive: true });
});

test("mediaOf resolves valid mxc:// URLs and rejects traversal or separator payloads", () => {
  const synapse = "/tmp/bridges/synapse/homeserver.db";
  expect(mediaOf("mxc://life.local/abcdgroup", synapse)).toBe(
    "/tmp/bridges/synapse/media_store/local_content/ab/cd/group"
  );
  expect(mediaOf("mxc://example.org/A1_b-C2_d3", synapse)).toBe(
    "/tmp/bridges/synapse/media_store/local_content/A1/_b/-C2_d3"
  );
  for (const bad of [
    "mxc://life.local/../../../../etc/passwd",
    "mxc://life.local/ab/../../etc/passwd",
    "mxc://life.local/abcd/../../etc/passwd",
    "mxc://life.local/abcd/ef",
    "mxc://life.local/abcd\\..\\..\\secret",
    "mxc://life.local/ab\\cd\\ef",
    "mxc://life.local/..cdrest",
    "mxc://life.local/ab..rest",
    "mxc://life.local/abcd",
  ]) {
    expect(mediaOf(bad, synapse)).toBeUndefined();
  }
});

test("where an open file can't be deleted, reading a bridge's database leaves nothing open to block its removal", () => {
  const bridges = join(BRIDGES, "..", `removed-${crypto.randomUUID()}`);
  const folder = join(bridges, "line");
  mkdirSync(folder, { recursive: true });
  const made = new Database(join(folder, "line.db"));
  made.run("create table user_login (id text)");
  made.close();
  const used: Database[] = [];
  const read = () =>
    withBridgeDb(
      "line",
      (db) => {
        used.push(db);
        return db.query("select id from user_login").all();
      },
      BRIDGE_LOGIN_SHAPE,
      bridges,
      false
    );
  expect(read()).toEqual([]);
  // Its stamp opens nothing either: opening a file that is no database throws.
  mkdirSync(join(bridges, "broken"));
  writeFileSync(join(bridges, "broken", "broken.db"), "no".repeat(999));
  expect(() => bridgeStampOf("broken", bridges, true)).toThrow();
  expect(bridgeStampOf("broken", bridges, false)).toMatch(/^\d+$/u);
  expect(() => used[0]?.query("select id from user_login").all()).toThrow();
  rmSync(folder, { recursive: true });
  expect(existsSync(folder)).toBe(false);
  // No bridge: nothing, as with a kept one.
  expect(read()).toBeUndefined();
});

test("room features and member events tolerate null optional fields from Synapse and mautrix-go", () => {
  const synapse = synapseWith({
    "!nulls": {
      allowed_reactions: null,
      delete: null,
      edit: null,
      file: {
        "m.image": { caption: null, max_size: null, mime_types: null },
      },
      formatting: null,
      reaction: 1,
      read_receipts: null,
      reply: null,
      typing_notifications: null,
    },
  });
  expect(roomFeaturesOf("!nulls", synapse)).toEqual({
    file: { "m.image": {} },
    reaction: 1,
  });
  const db = new Database(synapse);
  db.run("alter table current_state_events add column state_key text");
  db.run(
    "insert into current_state_events (room_id, type, event_id, state_key) values ('!nulls', 'm.room.member', '$m1', '@alice:life.local')"
  );
  db.run("insert into event_json values ('$m1', ?)", [
    JSON.stringify({ content: { displayname: null } }),
  ]);
  db.close();
  expect(memberNamesOf("!nulls", ["@alice:life.local"], synapse)).toEqual([
    "alice",
  ]);
});
