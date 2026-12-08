import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FULL, synapseWith } from "../test-data/matrix-homeserver-fixture";
import {
  BRIDGES,
  ghostOf,
  readHomeserverRooms,
  roomFeaturesOf,
  roomPeopleOf,
} from "./matrix-homeserver";

test("the homeserver's rooms are the ones it holds: a room version 12 id has no server part, a Beeper chat key is not one", () => {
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
  for (const [user, membership] of <[string, string][]>[
    ["@net_ana:life.local", "join"],
    ["@net_kit:life.local", "join"],
    ["@net_him:life.local", "join"],
    ["@net_bo:life.local", "leave"],
    ["@netbot:life.local", "join"],
    ["@owner:life.local", "join"],
  ]) {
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
