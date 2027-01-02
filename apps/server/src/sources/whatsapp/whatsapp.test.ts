import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOUR } from "../../core/clock";
import {
  copyWhatsappFixture,
  proto,
  whatsappFixture,
} from "../../test-data/store-fixtures";
import { withWhatsappArchive } from "../archive/archive-store";
import { readArchivedMessageAt } from "../archive/archived";
import { BRIDGES } from "../matrix/matrix-homeserver";
import { phoneCallOf, readWhatsapp } from "./whatsapp";
import {
  incomingWhatsapp,
  whatsappEventOf,
  whatsappGhostOf,
  whatsappHandleOf,
  whatsappIdOf,
  whatsappRoomOf,
} from "./whatsapp-bridge";
import { WHATSAPP } from "./whatsapp-lids";

/** WhatsApp's reader over the archive in `archive` and optional store in `whatsapp`. */
const readIn = (
  archive: string,
  whatsapp: string | undefined,
  since: Date,
  before?: Date
) => readWhatsapp(since, before, { archive, whatsapp });

const row = (
  id: string,
  text: string,
  at: string,
  seenAt: string,
  over: Partial<{
    chat: string | null;
    chatName: string | null;
    fromMe: number;
    media: string;
    sender: string | null;
    senderName: string | null;
    shared: number;
    type: number;
  }> = {}
) => ({
  at,
  chat: "120@g.us",
  chatName: "Team",
  fromMe: 0,
  id,
  media: "",
  seenAt,
  sender: "+66600000001",
  senderName: null,
  shared: 0,
  text,
  type: 0,
  ...over,
});

test("the archive reads deleted and edited messages by their last text, with senders resolved to phones", () => {
  const f = whatsappFixture();
  const { add, dir, now, source, wa } = f;
  try {
    add(1, "S1", 0, "pay the carpenter");
    add(2, "S2", 0, "meet at 9");
    add(3, "S3", 6, '{"author":"777@lid"}');
    copyWhatsappFixture(f);
    // S1 is deleted for everyone: its text is wiped and a placeholder added. S2 is edited.
    const at = new Date(now - 60_000).toISOString();
    const seen = new Date(now + 5000).toISOString();
    withWhatsappArchive(dir, (archive) => {
      archive.appendMessages(
        [
          row("S1", "", at, seen),
          row("S2", "meet at 10", at, seen),
          row("S4", "", at, seen, { type: 14 }),
        ],
        false
      );
    });

    const events = readIn(dir, source, new Date(now - HOUR));
    expect(events.map((e) => e.text).sort()).toEqual([
      "meet at 10",
      "pay the carpenter",
    ]);
    expect(events[0]).toMatchObject({
      chat: "120@g.us",
      chatName: "Team",
      fromMe: false,
      sender: "+66600000001",
      source: "whatsapp",
    });
  } finally {
    wa.close();
  }
});

test("a call is a message of its chat: its details read as length and kind, and older archives without phone_calls still read", () => {
  const f = whatsappFixture();
  const { add, dir, now, source, wa } = f;
  try {
    wa.run("update ZWACHATSESSION set ZCONTACTJID = '777@lid'");
    const details = (seconds: number, video: number) =>
      proto([87, proto([1, proto([1, video], [2, 0], [3, seconds])])]);
    add(1, "C1", 59, null);
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, ?)", [
      details(412, 1),
    ]);
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = 1 where Z_PK = 1");
    copyWhatsappFixture(f);

    const [call] = readIn(dir, source, new Date(now - HOUR));
    expect(call?.phoneCall).toEqual({
      history: null,
      seconds: 412,
      video: true,
    });
    expect(call?.chat).toBe("777@lid");
    expect(call?.id).toBe("whatsapp:777@lid/C1");
    expect(phoneCallOf(details(0, 0))).toEqual({ seconds: 0, video: false });
    // Picked up on his phone (state 4): no length here.
    expect(
      phoneCallOf(proto([87, proto([1, proto([1, 0], [2, 4], [3, 0])])]))
    ).toEqual({ answeredElsewhere: true, seconds: 0, video: false });
    // An archive the new code has not opened yet (Life just updated) has no `phone_calls`: its calls read with no details.
    const old = new Database(join(dir, "whatsapp.sqlite"));
    old.run("drop table phone_calls");
    old.close();
    expect(
      readIn(dir, source, new Date(now - HOUR))[0]?.phoneCall
    ).toBeUndefined();
  } finally {
    wa.close();
  }
});

test("one malformed WhatsApp call protobuf leaves valid candidates readable", () => {
  const f = whatsappFixture();
  const { add, dir, now, source, wa } = f;
  try {
    add(1, "bad", 59, null, 120);
    add(2, "good", 59, null, 60);
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, x'09')");
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (2, ?)", [
      proto([87, proto([1, proto([3, 30])])]),
    ]);
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = Z_PK where Z_PK in (1, 2)");
    copyWhatsappFixture(f);
    const byRange = readIn(dir, source, new Date(now - HOUR));
    expect(
      byRange.find((e) => e.id === "whatsapp:120@g.us/bad")?.phoneCall?.seconds
    ).toBeUndefined();
    expect(
      byRange.find((e) => e.id === "whatsapp:120@g.us/good")?.phoneCall?.seconds
    ).toBe(30);
  } finally {
    wa.close();
  }
});

test("incoming: an edit or a delete is a later row of the same message, never a new one", () => {
  const f = whatsappFixture();
  const { add, dir, now, source, wa } = f;
  try {
    add(1, "S1", 0, "meet at 9");
    copyWhatsappFixture(f);
    const at = new Date(now - 60_000).toISOString();
    const seen = new Date(now + 5000).toISOString();
    withWhatsappArchive(dir, (archive) => {
      archive.appendMessages(
        [row("S1", "meet at 10", at, seen), row("S2", "on my way", at, seen)],
        false
      );
    });
    const ids = readIn(dir, source, new Date(now - HOUR)).map((e) => e.id);
    const fresh = incomingWhatsapp(1, dir);
    expect(fresh.rows.map((r) => r.id).sort()).toEqual(ids.sort());
    expect(incomingWhatsapp(fresh.end, dir).rows).toEqual([]);
  } finally {
    wa.close();
  }
});

test("an archived source range excludes its end instant", () => {
  const f = whatsappFixture();
  const { add, dir, source, wa } = f;
  try {
    add(1, "bounded", 0, "a made-up message");
    copyWhatsappFixture(f);
    const [event] = readIn(dir, source, new Date(0));
    expect(event).toBeDefined();
    expect(readIn(dir, source, new Date(0), new Date(event?.at ?? ""))).toEqual(
      []
    );
  } finally {
    wa.close();
  }
});

test("a history slice without ContactsV2 preserves sender LIDs without reading another account’s contacts", () => {
  const f = whatsappFixture();
  const { add, dir, source, wa } = f;
  // WHATSAPP is inside the test's isolated home, never the owner's app folder.
  mkdirSync(WHATSAPP, { recursive: true });
  const contacts = join(WHATSAPP, "ContactsV2.sqlite");
  copyFileSync(join(source, "ContactsV2.sqlite"), contacts);
  rmSync(join(source, "ContactsV2.sqlite"));
  try {
    add(1, "backup", 0, "a made-up message");
    expect(copyWhatsappFixture(f).messages).toBe(1);
    expect(readIn(dir, dir, new Date(0))[0]?.sender).toBe("777@lid");
  } finally {
    rmSync(contacts);
    wa.close();
  }
});

test("a chat's room in the WhatsApp bridge: by its id, a phone's through the bridge's own map, none for a chat the bridge never saw", () => {
  const bridges = join(BRIDGES, "..", `wa-${crypto.randomUUID()}`);
  expect(whatsappRoomOf("155@s.whatsapp.net", bridges)).toBeUndefined();
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const db = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  db.exec(`create table portal (id text not null, mxid text);
    create table user_login (id text, user_mxid text);
    insert into user_login values ('1234','@owner:life.local');
    create table user_portal (portal_id text, portal_receiver text, login_id text,user_mxid text);`);
  db.run(
    "create table whatsmeow_lid_map (lid text primary key, pn text unique not null)"
  );
  db.run(
    "insert into portal values ('900@lid', '!kit:life.local'), ('120@g.us', '!group:life.local'), ('901@lid', null)"
  );
  db.run("insert into whatsmeow_lid_map values ('900', '155'), ('901', '156')");
  db.exec(`alter table portal add column receiver text default '1234';
    insert into user_portal select id,receiver,'1234','@owner:life.local' from portal;`);
  db.close();
  expect(whatsappRoomOf("155@s.whatsapp.net", bridges)).toBe("!kit:life.local");
  expect(whatsappRoomOf("900@lid", bridges)).toBe("!kit:life.local");
  expect(whatsappRoomOf("120@g.us", bridges)).toBe("!group:life.local");
  expect(whatsappRoomOf("156@s.whatsapp.net", bridges)).toBeUndefined();
  expect(whatsappRoomOf("157@s.whatsapp.net", bridges)).toBeUndefined();
});

test("a person's chat id is the handle the bridge opens a chat by; a group's or a name is not", () => {
  expect(whatsappHandleOf("155@s.whatsapp.net")).toBe("155@s.whatsapp.net");
  expect(whatsappHandleOf("900@lid")).toBe("900@lid");
  expect(whatsappHandleOf("120@g.us")).toBeUndefined();
  expect(whatsappHandleOf("Test Kit")).toBeUndefined();
});

test("a message id of Life's is the bridge's one message of that chat ending in its stanza: a duplicate, a pk id, another chat's or an unknown stanza is none", () => {
  const bridges = join(BRIDGES, "..", `wa-${crypto.randomUUID()}`);
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const db = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  db.exec(`create table portal (id text not null, mxid text);
    create table user_login (id text, user_mxid text);
    insert into user_login values ('1234','@owner:life.local');
    create table user_portal (portal_id text, portal_receiver text, login_id text,user_mxid text);`);
  db.run(
    "create table whatsmeow_lid_map (lid text primary key, pn text unique not null)"
  );
  db.run(
    "create table message (id text not null, room_id text not null, mxid text not null)"
  );
  db.run(
    "insert into portal values ('900@lid', '!kit:life.local'), ('901@lid', '!ana:life.local')"
  );
  db.run("insert into whatsmeow_lid_map values ('900', '155')");
  db.run(`insert into message values
    ('900@lid:900@lid:AAA1', '900@lid', '$one'),
    ('900@lid:1234@s.whatsapp.net:BBB2', '900@lid', '$two'),
    ('900@lid:900@lid:DUP3', '900@lid', '$dup1'),
    ('900@lid:1234@s.whatsapp.net:DUP3', '900@lid', '$dup2'),
    ('901@lid:901@lid:AAA1', '901@lid', '$other')`);
  db.exec(`alter table portal add column receiver text default '1234';
    insert into user_portal select id,receiver,'1234','@owner:life.local' from portal;`);
  db.run("alter table message add column room_receiver text default '1234'");
  db.close();
  const kit = "155@s.whatsapp.net";
  expect(whatsappEventOf(kit, `whatsapp:${kit}/AAA1`, bridges)).toBe("$one");
  expect(whatsappEventOf(kit, `whatsapp:${kit}/BBB2`, bridges)).toBe("$two");
  // A suffix is a whole stanza: `A1` is not `AAA1`.
  expect(whatsappEventOf(kit, `whatsapp:${kit}/A1`, bridges)).toBeUndefined();
  expect(whatsappEventOf(kit, `whatsapp:${kit}/DUP3`, bridges)).toBeUndefined();
  expect(whatsappEventOf(kit, `whatsapp:${kit}/pk:7`, bridges)).toBeUndefined();
  expect(whatsappEventOf(kit, `whatsapp:${kit}/ZZZ`, bridges)).toBeUndefined();
  expect(
    whatsappEventOf(kit, "whatsapp:156@s.whatsapp.net/AAA1", bridges)
  ).toBeUndefined();
  expect(whatsappEventOf("901@lid", "whatsapp:901@lid/AAA1", bridges)).toBe(
    "$other"
  );
  expect(
    whatsappEventOf(kit, `whatsapp:${kit}/AAA1`, join(bridges, "nowhere"))
  ).toBeUndefined();
  // whatsapp-sent-id-names-the-lid-chat: a chat drafted by its phone whose room the bridge keeps by `@lid`: the sent
  // message's id is the one the archive files it under, or his phone draws it twice.
  expect(whatsappIdOf(kit, "$two", bridges)).toBe("whatsapp:900@lid/BBB2");
  // And a reply, a reaction or an unsend on that id finds its message; another chat's `@lid` never does.
  expect(whatsappEventOf(kit, "whatsapp:900@lid/BBB2", bridges)).toBe("$two");
  expect(
    whatsappEventOf(kit, "whatsapp:901@lid/AAA1", bridges)
  ).toBeUndefined();
  expect(whatsappIdOf(kit, "$unknown", bridges)).toBe("$unknown");
});

test("a sender is the bridge's ghost by its WhatsApp user id: a phone's digits, a lid's `lid-<n>`", () => {
  mkdirSync(join(BRIDGES, "whatsapp"), { recursive: true });
  writeFileSync(
    join(BRIDGES, "whatsapp", "config.yaml"),
    "appservice:\n  username_template: whatsapp_{{.}}\n"
  );
  try {
    expect(whatsappGhostOf("+66600000001")).toBe(
      "@whatsapp_66600000001:life.local"
    );
    expect(whatsappGhostOf("777@lid")).toBe("@whatsapp_lid-777:life.local");
    expect(whatsappGhostOf("120@g.us")).toBeUndefined();
    expect(whatsappGhostOf("Test Ana")).toBeUndefined();
  } finally {
    rmSync(join(BRIDGES, "whatsapp"), { force: true, recursive: true });
  }
});

test("a message is found by its id whatever its age, at its versions' instants", () => {
  const f = whatsappFixture();
  const { add, dir, now, source, wa } = f;
  try {
    add(1, "S1", 0, "pay the carpenter", 400 * 86_400);
    copyWhatsappFixture(f);
    const [first] = readIn(dir, source, new Date(0));
    withWhatsappArchive(dir, (archive) => {
      archive.appendMessages(
        [
          row(
            "S1",
            "pay the plumber",
            first?.at ?? "",
            new Date(now + 5000).toISOString()
          ),
        ],
        false
      );
    });
    const [event] = readIn(dir, source, new Date(0));
    const at = readArchivedMessageAt("whatsapp", event?.id ?? "", dir);
    expect(at?.first).toBe(event?.at);
    expect(readArchivedMessageAt("whatsapp", "whatsapp:120@g.us/S9", dir)).toBe(
      undefined
    );
    expect(readArchivedMessageAt("line", event?.id ?? "", dir)).toBe(undefined);
  } finally {
    wa.close();
  }
});
