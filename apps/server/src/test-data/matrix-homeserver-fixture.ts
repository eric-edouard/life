import "./only-in-tests";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BRIDGES, OWNER } from "../sources/matrix/matrix-homeserver";

// A made-up homeserver database and room features, for the Matrix tests.

/**
 * A made-up homeserver database holding the `com.beeper.room_features` event of each room given, `events` (each taken
 * `stream` seconds past 1 Dec 2026), the rooms his account `joined`, `reactions` (his, unless `sender` says), and
 * `notices` (the bridge bot's `m.notice` answering an event, or with a `status` its `com.beeper.message_send_status`,
 * unless they say otherwise).
 */
export function synapseWith(
  features: Record<string, object>,
  events: [room: string, event: string, stream: number][] = [],
  {
    joined = [],
    notices = [],
    reactions = [],
  }: {
    joined?: string[];
    notices?: {
      body: string;
      msgtype?: string;
      on: string;
      room: string;
      sender?: string;
      status?: string;
    }[];
    reactions?: {
      event: string;
      key: string;
      on: string;
      redacted?: boolean;
      room: string;
      sender?: string;
    }[];
  } = {}
) {
  const dir = join(BRIDGES, "..", `hs-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "homeserver.db");
  const db = new Database(file);
  db.run(
    "create table current_state_events (room_id text, type text, event_id text)"
  );
  db.run("create table event_json (event_id text, json text)");
  db.run(`create table events (event_id text, room_id text, stream_ordering integer, sender text, type text,
    origin_server_ts integer)`);
  db.run(
    "create table local_current_membership (room_id text, user_id text, event_id text, membership text)"
  );
  db.run(
    "create table event_relations (event_id text, relates_to_id text, relation_type text, aggregation_key text)"
  );
  db.run("create table redactions (event_id text, redacts text)");
  const since = Date.parse("2026-12-01T00:00:00Z");
  for (const [room, event, stream] of events) {
    db.run("insert into events values (?, ?, ?, ?, 'm.room.message', ?)", [
      event,
      room,
      stream,
      OWNER,
      since + stream * 1000,
    ]);
  }
  for (const room of joined) {
    db.run(
      "insert into local_current_membership values (?, ?, '$join', 'join')",
      [room, OWNER]
    );
  }
  for (const [i, n] of notices.entries()) {
    db.run("insert into events values (?, ?, ?, ?, ?, ?)", [
      `$n${i}`,
      n.room,
      1_000_000 + i,
      n.sender ?? BOT,
      n.status !== undefined
        ? "com.beeper.message_send_status"
        : "m.room.message",
      since,
    ]);
    db.run("insert into event_json values (?, ?)", [
      `$n${i}`,
      JSON.stringify({
        content:
          n.status !== undefined
            ? {
                "m.relates_to": { event_id: n.on, rel_type: "m.reference" },
                message: n.body,
                status: n.status,
              }
            : {
                body: n.body,
                "m.relates_to": { "m.in_reply_to": { event_id: n.on } },
                msgtype: n.msgtype ?? "m.notice",
              },
      }),
    ]);
  }
  for (const r of reactions) {
    db.run("insert into events values (?, ?, 0, ?, 'm.reaction', ?)", [
      r.event,
      r.room,
      r.sender ?? OWNER,
      since,
    ]);
    db.run("insert into event_relations values (?, ?, 'm.annotation', ?)", [
      r.event,
      r.on,
      r.key,
    ]);
    if (r.redacted === true) {
      db.run("insert into redactions values ('$undo', ?)", [r.event]);
    }
  }
  for (const [i, [room, content]] of Object.entries(features).entries()) {
    db.run(
      "insert into current_state_events values (?, 'com.beeper.room_features', ?)",
      [room, `$f${i}`]
    );
    db.run("insert into event_json values (?, ?)", [
      `$f${i}`,
      JSON.stringify({ content }),
    ]);
  }
  db.close();
  return file;
}

const IMAGE = { caption: 1, max_size: 1000, mime_types: { "image/*": 2 } };
export const FULL = {
  allowed_reactions: ["👍", "❤️"],
  file: { "m.file": { mime_types: { "*/*": 1 } }, "m.image": IMAGE },
  formatting: { user_link: 1 },
  reaction: 1,
  reply: 1,
};

export const BOT = "@linebot:life.local";
export const ANA = "@line_u1:life.local";
export const ME = "@line_u_me:life.local";
// A room version 12 id: no server part, so only the homeserver can say it is its own.
export const ROOM = "!AbCd123";

/**
 * A made-up homeserver and LINE bridge: Ana and him in one room, the bridge's bot joined. `event` adds an event to the
 * room, its stream ordering the next number and its time that many seconds past a fixed instant; returns its id.
 */
export function lineHomeserver() {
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
  // Its portals, none yet: a bridge's database always has these.
  bridge.run(
    "create table if not exists portal (bridge_id text, id text, mxid text, other_user_id text)"
  );
  bridge.run(
    "create table if not exists ghost (bridge_id text, id text, identifiers text)"
  );
  bridge.close();
  const synapse = join(
    mkdtempSync(join(tmpdir(), "synapse-")),
    "homeserver.db"
  );
  const hs = new Database(synapse);
  hs.run(`create table events (stream_ordering integer primary key, event_id text, room_id text, type text,
    sender text, origin_server_ts integer, rejection_reason text, outlier integer default 0)`);
  hs.run("create table event_json (event_id text, json text)");
  hs.run(
    "create table stream_positions (stream_name text, instance_name text, stream_id integer)"
  );
  hs.run("insert into stream_positions values ('events', 'master', 0)");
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
    hs.run("update stream_positions set stream_id = ?", [n]);
    return id;
  };
  return { event, hs, synapse };
}
