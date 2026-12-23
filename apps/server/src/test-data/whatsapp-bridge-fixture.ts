import "./only-in-tests";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openWhatsapp } from "../sources/archive/archive-store";
import { archiveCheckpointPath } from "../sources/archive/archived";
import {
  copyWhatsappBridge,
  whatsappCheckpoint,
} from "../sources/whatsapp/whatsapp-bridge-copy";

// A made-up WhatsApp bridge, homeserver and archive, for the copier's and the move's tests.

export const NOW = 1_800_000_000_000;
export const PEER = "@whatsapp_lid-22:life.local";
export const SELF = "@whatsapp_lid-11:life.local";
export const PN = "2@s.whatsapp.net";
export const textMessageOf = (body: string) => ({ msgtype: "m.text", body });
export const edit = (event_id: string, body: string) => ({
  "m.relates_to": { event_id, rel_type: "m.replace" },
  "m.new_content": textMessageOf(body),
});
export function whatsappBridgeFixture() {
  const machine = mkdtempSync(join(tmpdir(), "wa-copy-"));
  const root = join(machine, "bridges");
  mkdirSync(root);
  const dir = join(machine, "archive");
  const synapse = join(root, "homeserver.db");
  const hs = new Database(synapse);
  hs.exec(`create table events(stream_ordering integer primary key,event_id text,room_id text,type text,sender text,origin_server_ts integer,rejection_reason text,outlier integer default 0);
 create table stream_positions(stream_name text,instance_name text,stream_id integer);
 insert into stream_positions values ('events','master',0);
 create table event_json(event_id text,json text);
 create table current_state_events(room_id,type,event_id);
 create table room_memberships(room_id,user_id,membership,display_name,event_stream_ordering);`);
  mkdirSync(join(root, "whatsapp"));
  writeFileSync(
    join(root, "whatsapp/config.yaml"),
    "appservice:\n  username_template: whatsapp_{{.}}\n"
  );
  const db = new Database(join(root, "whatsapp/whatsapp.db"));
  db.exec(`create table user_login(id text,user_mxid text,metadata text);
 insert into user_login values ('1','@owner:life.local','{"logged_in_at":1799999999}');
 create table whatsmeow_lid_map(pn text,lid text);insert into whatsmeow_lid_map values ('1','11'),('2','22');
 create table portal(id text,receiver text,mxid text,name text);
 insert into portal values ('22@lid','1','!dm','Peer'),('55@g.us','','!group','Friends');
 create table user_portal(portal_id text,portal_receiver text,login_id text,user_mxid text);
 insert into user_portal select id,receiver,'1','@owner:life.local' from portal;
 create table message(id text,mxid text,room_id text,room_receiver text,sender_id text,timestamp integer);`);
  const archive = openWhatsapp(dir);
  function event(
    id: string,
    content: object,
    sender = PEER,
    room = "!dm",
    ts = NOW,
    type = "m.room.message"
  ) {
    hs.run(
      "insert into events(event_id,room_id,sender,origin_server_ts,type) values (?,?,?,?,?)",
      [id, room, sender, ts, type]
    );
    hs.run("insert into event_json values (?,?)", [
      id,
      JSON.stringify({ content }),
    ]);
    hs.run(
      "update stream_positions set stream_id=(select max(stream_ordering) from events)"
    );
  }
  function map(
    id: string,
    stanza: string,
    own = false,
    at = NOW,
    group = false
  ) {
    const chat = group ? "55@g.us" : "22@lid";
    db.run("insert into message values (?,?,?,?,?,?*1000000)", [
      `${chat}:${own ? "11" : "22"}@lid:${stanza}`,
      id,
      chat,
      group ? "" : "1",
      own ? "lid-11" : "lid-22",
      at,
    ]);
  }
  const path = archiveCheckpointPath("whatsapp-bridge", dir);
  const state = () =>
    whatsappCheckpoint.parse(JSON.parse(readFileSync(path, "utf8")));
  const copy = (now = NOW) =>
    copyWhatsappBridge(dir, now, synapse, root).messages;
  const rows = () =>
    archive
      .query<
        {
          chat: string;
          id: string;
          type: number;
          text: string;
          media: string;
          fromMe: number;
        },
        []
      >("select * from messages order by rowid")
      .all();
  const remove = (id: string, target: string, at = NOW) =>
    event(id, { redacts: target }, PEER, "!dm", at, "m.room.redaction");
  return {
    dir,
    root,
    hs,
    db,
    archive,
    event,
    map,
    copy,
    rows,
    state,
    path,
    remove,
    synapse,
  };
}
