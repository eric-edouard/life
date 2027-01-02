import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { proto, whatsappFixture } from "../../test-data/store-fixtures";
import { openWhatsapp } from "../archive/archive-store";
import { archiveDb, archivedMessageId } from "../archive/archived";
import { BRIDGES } from "../matrix/matrix-homeserver";
import { toAppleS } from "../shared/normalize";
import { readWhatsapp, readWhatsappPushName } from "./whatsapp";
import { whatsappMessaging } from "./whatsapp-chats";
import { copyWhatsapp } from "./whatsapp-copy";
import {
  readWhatsappLidPhones,
  whatsappChatKeyOf,
  whatsappChatKeysOf,
} from "./whatsapp-lids";
import {
  readWhatsappChatPictures,
  readWhatsappPictures,
} from "./whatsapp-pictures";

// WhatsApp's chats as Messaging reads them (sources/whatsapp/whatsapp-chats.ts): a made-up archive, app store and bridge.

const T0 = Date.parse("2026-12-01T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
const BEN = "33600000001@s.whatsapp.net";
const BEN_LID = "900000000001@lid";
const GROUP = "120363000000000001@g.us";
const id = (chat: string, stanza: string) =>
  archivedMessageId("whatsapp", chat, stanza);

function setUp() {
  const dir = mkdtempSync(join(tmpdir(), "wa-chats-"));
  const archive = join(dir, "archive");
  const whatsapp = join(dir, "app");
  const bridges = join(dir, "bridges");
  mkdirSync(whatsapp, { recursive: true });
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const db = openWhatsapp(archive);
  const add = (
    chat: string,
    stanza: string,
    minutes: number,
    text: string,
    { fromMe = 0, media = "", seen = minutes, type = 0 } = {}
  ) =>
    db.run(
      `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
       values (?, ?, 'Ben', ?, '', ?, ?, ?, ?, ?, ?)`,
      [stanza, chat, chat, fromMe, at(minutes), type, text, media, at(seen)]
    );
  const store = new Database(join(whatsapp, "ChatStorage.sqlite"));
  store.run(`create table ZWACHATSESSION (Z_PK integer, ZCONTACTJID text, ZUNREADCOUNT integer, ZARCHIVED integer,
    ZLASTMESSAGEDATE real);
    create table ZWAMESSAGE (Z_PK integer, ZCHATSESSION integer, ZISFROMME integer, ZMESSAGESTATUS integer,
      ZMESSAGEDATE real);
    create table ZWACHATPUSHCONFIG (ZJID text, ZMUTEDUNTIL real)`);
  const contacts = new Database(join(whatsapp, "ContactsV2.sqlite"));
  contacts.run(
    "create table ZWAADDRESSBOOKCONTACT (ZLID text, ZPHONENUMBER text)"
  );
  const reads = whatsappMessaging({
    archive,
    bridges,
    now: () => T0 + 3_600_000,
    whatsapp,
  });
  return { add, archive, bridges, contacts, db, reads, store, whatsapp };
}

test("without a sending bridge, old and current stores share one history and keep text saved before deletion", () => {
  const older = whatsappFixture();
  const live = whatsappFixture();
  const { dir, now, source, wa } = live;
  const bridges = join(dir, "no-bridges");
  const checkpoint = join(dir, "checkpoint.json");
  try {
    older.add(1, "old", 0, "from the archive", 365 * 86_400);
    older.add(2, "shared", 0, "saved before deletion", 60);
    live.add(1, "shared", 0, "saved before deletion", 60);
    copyWhatsapp(source, dir, now, false, checkpoint, bridges);
    wa.run(
      "update ZWAMESSAGE set ZMESSAGETYPE = 14, ZTEXT = null where Z_PK = 1"
    );
    live.add(2, "new", 0, "new arrival", 1);
    copyWhatsapp(source, dir, now + 5000, false, checkpoint, bridges);
    copyWhatsapp(older.source, dir, now + 10_000, true, checkpoint, bridges);
    const reads = whatsappMessaging({
      archive: dir,
      bridges,
      now: () => now + 15_000,
      whatsapp: source,
    });
    expect(reads.chatList(new Date(0)).map((row) => row.chat)).toEqual([
      "120@g.us",
    ]);
    const messages = reads.page("120@g.us", {}, 10);
    expect(messages.map((m) => m.text)).toEqual([
      "new arrival",
      "saved before deletion",
      "from the archive",
    ]);
    expect(messages.map((m) => Boolean(m.deleted))).toEqual([
      false,
      true,
      false,
    ]);
  } finally {
    older.wa.close();
    wa.close();
    for (const path of [older.source, older.dir, source, dir]) {
      rmSync(path, { recursive: true, force: true });
    }
  }
});

test("chat keys: a phone JID and its @lid are one chat, one list row, one page holding both, one unread count", () => {
  const { add, contacts, reads, store } = setUp();
  add(BEN, "P1", 1, "by phone");
  add(BEN_LID, "L1", 2, "by lid");
  add(BEN, "P2", 3, "mine", { fromMe: 1 });
  contacts.run(
    "insert into ZWAADDRESSBOOKCONTACT values (?, '+33 6 00 00 00 01')",
    [BEN_LID]
  );
  store.run(
    "insert into ZWACHATSESSION values (1, ?, 2, 0, 0), (2, ?, 1, 0, 0)",
    [BEN, BEN_LID]
  );
  expect(reads.readChatKeyOf()(BEN_LID)).toBe(BEN);
  const list = reads.chatList(new Date(0));
  expect(list.map((c) => [c.chat, c.last.text, c.isGroup])).toEqual([
    [BEN, "mine", false],
  ]);
  expect(list[0]?.lastIncoming).toEqual({ at: at(2), id: id(BEN_LID, "L1") });
  expect(reads.page(BEN, {}, 10).map((m) => [m.id, m.chat])).toEqual([
    [id(BEN, "P2"), BEN],
    [id(BEN_LID, "L1"), BEN],
    [id(BEN, "P1"), BEN],
  ]);
  expect(reads.readThrough([BEN]).get(BEN)?.unread).toBe(3);
  // Paging by read ids, with no gap or duplicate across the two keys.
  const [newest] = reads.page(BEN, {}, 1);
  expect(newest).toBeDefined();
  if (!newest) {
    return;
  }
  expect(
    reads
      .page(BEN, { before: { at: newest.at, id: newest.id } }, 5)
      .map((m) => m.id)
  ).toEqual([id(BEN_LID, "L1"), id(BEN, "P1")]);
  expect(
    reads.page(BEN, { around: id(BEN_LID, "L1") }, 3).map((m) => m.id)
  ).toEqual([id(BEN, "P2"), id(BEN_LID, "L1"), id(BEN, "P1")]);
});

test("whatsapp-lid-key-drift: a @lid is its own key until a phone mapping appears, then folds to the phone JID", () => {
  const { add, contacts, reads } = setUp();
  add(BEN_LID, "L1", 2, "by lid");
  expect(reads.readChatKeyOf()(BEN_LID)).toBe(BEN_LID);
  expect(reads.chatList(new Date(0)).map((c) => c.chat)).toEqual([BEN_LID]);
  contacts.run("insert into ZWAADDRESSBOOKCONTACT values (?, '+33600000001')", [
    BEN_LID,
  ]);
  expect(reads.readChatKeyOf()(BEN_LID)).toBe(BEN);
  expect(reads.chatList(new Date(0)).map((c) => c.chat)).toEqual([BEN]);
  expect(
    reads
      .chatList(new Date(0), undefined, { chats: [BEN_LID] })
      .map((c) => c.chat)
  ).toEqual([BEN]);
});

test("whatsapp-in-place-receipt: an unread count changed in place (and -1, marked unread) moves the chat's fingerprint", () => {
  const { reads, store } = setUp();
  const recent = toAppleS(T0);
  store.run("insert into ZWACHATSESSION values (1, ?, 0, 0, ?)", [BEN, recent]);
  store.run("insert into ZWAMESSAGE values (1, 1, 1, 5, ?)", [recent]);
  const first = reads.inPlace?.();
  expect(first).toBeDefined();
  expect([...(first?.keys() ?? [])]).toEqual([BEN]);
  expect(reads.inPlace?.()).toEqual(first);
  // Written through a connection held open, as the app writes it.
  store.run("update ZWACHATSESSION set ZUNREADCOUNT = -1");
  const marked = reads.inPlace?.();
  expect(marked?.get(BEN)).not.toBe(first?.get(BEN));
  expect(reads.readThrough([BEN]).get(BEN)?.network.markedUnread).toBe(true);
  store.run("update ZWAMESSAGE set ZMESSAGESTATUS = 6");
  expect(reads.inPlace?.().get(BEN)).not.toBe(marked?.get(BEN));
  // A chat quiet for more than 7 days has none.
  store.run("update ZWACHATSESSION set ZLASTMESSAGEDATE = ?", [
    toAppleS(T0 - 9 * 86_400_000),
  ]);
  expect(reads.inPlace?.().size).toBe(0);
});

test("read through: archived, and a mute until an instant or always; past mutes are none", () => {
  const { reads, store } = setUp();
  store.run(
    "insert into ZWACHATSESSION values (1, ?, 0, 1, 0), (2, ?, 0, 0, 0)",
    [BEN, GROUP]
  );
  store.run("insert into ZWACHATPUSHCONFIG values (?, ?), (?, ?)", [
    BEN,
    toAppleS(T0 + 8 * 3_600_000),
    GROUP,
    toAppleS(T0 + 40 * 365 * 86_400_000),
  ]);
  const through = reads.readThrough([BEN, GROUP, "nobody@s.whatsapp.net"]);
  expect(through.get(BEN)?.network).toEqual({
    archived: true,
    markedUnread: false,
    mutedUntil: new Date(T0 + 8 * 3_600_000).toISOString(),
    pinned: null,
  });
  expect(through.get(GROUP)?.network.mutedUntil).toBe("always");
  expect(through.get("nobody@s.whatsapp.net")?.unread).toBeNull();
});

test("a type-59 call is one call line with its length; kinds come from types; a link and a reply from the details", () => {
  const { add, archive, db, reads, whatsapp } = setUp();
  add(BEN, "Q1", 1, "where?");
  add(BEN, "C1", 2, "", { type: 59 });
  // 87.1: {3: 65 seconds, 1: video}
  db.run("insert into phone_calls values (?, 'C1', x'BA05060A0408011841', ?)", [
    BEN,
    at(2),
  ]);
  add(BEN, "S1", 3, "", { media: "s/a.webp", type: 15 });
  add(BEN, "S2", 4, "", { media: "s/b.was", type: 15 });
  add(BEN, "G1", 5, "", { media: "g.mp4", type: 11 });
  add(BEN, "V1", 6, "", { media: "v.opus", type: 3 });
  add(BEN, "K1", 7, "see https://example.com", { media: "k.jpg", type: 7 });
  add(BEN, "R1", 8, "here", { fromMe: 1 });
  add(BEN, "D1", 9, "report.pdf", { type: 8 });
  db.run(
    `insert into message_details (chat, id, stream, replyTo, preview, seenAt) values
      (?, 'K1', 7, null, '{"url":"https://example.com","title":"Example","description":null,"image":"k.jpg"}', ?),
      (?, 'R1', 8, 'Q1', null, ?)`,
    [BEN, at(7), BEN, at(8)]
  );
  const [doc, reply, link, voice, gif, lottie, sticker, call] = reads.page(
    BEN,
    {},
    20
  );
  expect(call).toMatchObject({
    call: { missed: false, seconds: 65, video: true },
    kind: "call",
  });
  expect(reads.page(BEN, {}, 20).filter((m) => m.kind === "call")).toHaveLength(
    1
  );
  expect([sticker?.sticker?.format, lottie?.sticker?.format]).toEqual([
    "image",
    "lottie",
  ]);
  expect([gif?.kind, voice?.kind]).toEqual(["gif", "voice"]);
  expect(link).toMatchObject({
    kind: "link",
    link: { hasImage: true, title: "Example", url: "https://example.com" },
  });
  expect(reply?.replyTo).toBe(id(BEN, "Q1"));
  expect(doc).toMatchObject({
    files: [{ name: "report.pdf" }],
    kind: "file",
    text: "",
  });
  // Byte for byte what `read` gives for each id.
  const read = new Map(
    readWhatsapp(new Date(0), undefined, { archive, whatsapp }).map((e) => [
      e.id,
      e.text,
    ])
  );
  for (const m of reads.page(BEN, {}, 20)) {
    expect(read.get(m.id)).toBe(m.text);
  }
});

test("a sticker is served only as its sticker part, never as a file", () => {
  const { add, reads } = setUp();
  add(BEN, "S1", 3, "", { media: "s/a.webp", type: 15 });
  expect(reads.fileOf(BEN, id(BEN, "S1"), { file: 0 })).toBeUndefined();
  expect(reads.fileOf(BEN, id(BEN, "S1"), "sticker")?.mime).toBe("image/webp");
});

test("versions: A→B→A is 3 texts oldest first; one seen within 20 minutes is exact, a late copy approximate; deleted by others keeps its text", () => {
  const { add, reads } = setUp();
  add(BEN, "E1", 0, "A");
  add(BEN, "E1", 0, "B", { seen: 5 });
  add(BEN, "E1", 0, "A", { seen: 10 });
  add(BEN, "E2", 1, "late");
  add(BEN, "E2", 1, "later", { seen: 600 });
  add(BEN, "X1", 2, "oops");
  add(BEN, "X9", 2, "", { seen: 3, type: 14 });
  expect(reads.versions(BEN, id(BEN, "E1"))).toEqual([
    { at: at(0), text: "A" },
    { at: at(5), text: "B" },
    { at: at(10), text: "A" },
  ]);
  const [deleted, late, exact] = reads.page(BEN, {}, 3);
  expect(exact?.edited).toEqual({
    approximate: false,
    at: at(10),
    versions: 3,
  });
  expect(late?.edited).toEqual({ approximate: true, at: at(600), versions: 2 });
  expect(deleted).toMatchObject({ deleted: { at: at(3) }, text: "oops" });
});

test("a portal room is its chat's canonical key; changed names the chats and messages past its cursor", () => {
  const { add, bridges, reads } = setUp();
  const bridge = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  bridge.run(
    "create table portal (id text, mxid text); create table whatsmeow_lid_map (lid text, pn text)"
  );
  bridge.run("insert into portal values (?, '!ben'), (?, '!group')", [
    BEN_LID,
    GROUP,
  ]);
  bridge.run(
    "insert into whatsmeow_lid_map values ('900000000001', '33600000001')"
  );
  bridge.close();
  expect(reads.chatOfRoom?.("!ben")).toBe(BEN);
  expect(reads.chatOfRoom?.("!group")).toBe(GROUP);
  expect(reads.chatOfRoom?.("!unknown")).toBeUndefined();
  add(BEN_LID, "L1", 1, "hi");
  const first = reads.changed({});
  expect(first).toMatchObject({
    chats: [BEN],
    messages: [{ chat: BEN, id: id(BEN_LID, "L1") }],
  });
  // Its end, read at once, is where draining it stops.
  expect(reads.end()).toEqual(first.to);
  expect(reads.changed(first.to)).toEqual({
    chats: [],
    messages: [],
    to: first.to,
  });
});

test("whatsapp-call-ends-changed: a call's length landing as a new phone_calls row names its chat and message", () => {
  const { add, db, reads } = setUp();
  add(BEN, "C1", 1, "", { type: 59 });
  const first = reads.changed({});
  db.run("insert into phone_calls values (?, 'C1', x'BA05060A0408011841', ?)", [
    BEN,
    at(2),
  ]);
  expect(reads.changed(first.to)).toMatchObject({
    chats: [BEN],
    messages: [{ chat: BEN, id: id(BEN, "C1") }],
  });
});

test("whatsapp-export-read-ids: an export row's id holds '/'; paging across a shared minute, around, versions and its file all find it", async () => {
  const { add, archive, reads } = setUp();
  const CHAT = "export:ab12";
  const row = (n: number) => `${CHAT}/${T0}/${n}`;
  for (const n of [1, 2, 3]) {
    add(CHAT, row(n), 0, `m${n}`);
  }
  add(CHAT, row(3), 0, "m3 edited", { seen: 5 });
  add(CHAT, row(4), 1, "report.pdf", { media: "report.pdf", type: 8 });
  await Bun.write(join(archive, "media", "report.pdf"), "%PDF");
  const seen: string[] = [];
  let before: { at: string; id: string } | undefined;
  for (;;) {
    const [one] = reads.page(CHAT, { before }, 1);
    if (!one) {
      break;
    }
    seen.push(one.id);
    before = { at: one.at, id: one.id };
  }
  expect(seen).toEqual([4, 3, 2, 1].map((n) => id(CHAT, row(n))));
  expect(
    reads.page(CHAT, { around: id(CHAT, row(2)) }, 3).map((m) => m.text)
  ).toContain("m2");
  expect(reads.versions(CHAT, id(CHAT, row(3))).map((v) => v.text)).toEqual([
    "m3",
    "m3 edited",
  ]);
  expect(reads.fileOf(CHAT, id(CHAT, row(4)), { file: 0 })?.name).toBe(
    "report.pdf"
  );
});

test("an archive not reopened since it learned message_details reads as if it had none", () => {
  const { add, db, reads } = setUp();
  add(BEN, "O1", 0, "old");
  db.run("drop table message_details");
  expect(reads.changed({}).messages.map((m) => m.id)).toEqual([id(BEN, "O1")]);
  expect(reads.page(BEN, {}, 5).map((m) => m.text)).toEqual(["old"]);
});

test("whatsapp-lid-one-phone: a @lid the bridge and the address book map to two phones is read under one, both directions agreeing", () => {
  const { bridges, contacts, reads, whatsapp } = setUp();
  const bridge = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  bridge.run("create table whatsmeow_lid_map (lid text, pn text)");
  bridge.run(
    "insert into whatsmeow_lid_map values ('900000000001', '33600000002')"
  );
  bridge.close();
  contacts.run("insert into ZWAADDRESSBOOKCONTACT values (?, '+33600000001')", [
    BEN_LID,
  ]);
  const OTHER = "33600000002@s.whatsapp.net";
  expect(reads.readChatKeyOf()(BEN_LID)).toBe(OTHER);
  const lids = readWhatsappLidPhones(bridges, whatsapp);
  for (const chat of [BEN, OTHER]) {
    for (const key of whatsappChatKeysOf(chat, bridges, whatsapp)) {
      expect(whatsappChatKeyOf(key, lids)).toBe(chat);
    }
  }
});

test("a WhatsApp group's own picture is its profile picture item's file, by its @g.us id; a person's or a pathless item gives none", () => {
  const source = mkdtempSync(join(tmpdir(), "wa-groups-"));
  const db = new Database(join(source, "ChatStorage.sqlite"));
  db.run(
    "create table ZWAPROFILEPICTUREITEM (Z_PK integer, ZJID text, ZPATH text)"
  );
  db.run(`insert into ZWAPROFILEPICTUREITEM values
    (1, '120@g.us', 'Media/Profile/120-1.thumb'),
    (2, '155@s.whatsapp.net', 'Media/Profile/155-1.thumb'),
    (3, '121@g.us', null),
    (4, '122@g.us', 'Media/Profile/122-1.thumb')`);
  db.close();
  mkdirSync(join(source, "Media/Profile"), { recursive: true });
  writeFileSync(join(source, "Media/Profile/120-1.thumb"), "group-image");
  writeFileSync(join(source, "Media/Profile/155-1.thumb"), "person-image");
  expect(
    readWhatsappChatPictures(source).map((p) => [
      p.chat,
      Buffer.from(p.bytes).toString(),
    ])
  ).toEqual([["120@g.us", "group-image"]]);
  rmSync(source, { force: true, recursive: true });
});

test("a chat opened by a phone is read under that phone and each @lid mapped to it; any other chat under its own key (#2514)", () => {
  const bridges = join(BRIDGES, "..", `wa-${crypto.randomUUID()}`);
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const db = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  db.run(
    "create table whatsmeow_lid_map (lid text primary key, pn text unique not null)"
  );
  db.run("insert into whatsmeow_lid_map values ('900', '155'), ('901', '156')");
  db.close();
  const nowhere = join(bridges, "no-app");
  expect(whatsappChatKeysOf("155@s.whatsapp.net", bridges, nowhere)).toEqual([
    "155@s.whatsapp.net",
    "900@lid",
  ]);
  expect(whatsappChatKeysOf("157@s.whatsapp.net", bridges, nowhere)).toEqual([
    "157@s.whatsapp.net",
  ]);
  expect(whatsappChatKeysOf("900@lid", bridges, nowhere)).toEqual(["900@lid"]);
  expect(whatsappChatKeysOf("120@g.us", bridges, nowhere)).toEqual([
    "120@g.us",
  ]);
});

test("a sender's push name is read by their handle: a phone as its JID or a @lid mapped to it, a @lid only as itself; none without the table", () => {
  const { source, wa } = whatsappFixture();
  expect(readWhatsappPushName("+33 6 00 00 00 08", source)).toBeUndefined();
  const contacts = new Database(join(source, "ContactsV2.sqlite"));
  contacts.run(
    "insert into ZWAADDRESSBOOKCONTACT values ('555@lid', '+33 6 00 00 00 09')"
  );
  contacts.close();
  wa.run("create table ZWAPROFILEPUSHNAME (ZJID text, ZPUSHNAME text)");
  wa.run(
    "insert into ZWAPROFILEPUSHNAME values ('33600000008@s.whatsapp.net', 'Ari'), ('777@lid', 'Bo'), ('888@lid', ''), ('555@lid', 'Cy'), ('777@s.whatsapp.net', 'Not Bo')"
  );
  expect(readWhatsappPushName("+33 6 00 00 00 08", source)).toBe("Ari");
  expect(readWhatsappPushName("777@lid", source)).toBe("Bo");
  expect(readWhatsappPushName("888@lid", source)).toBeUndefined();
  // Their name only under the @lid WhatsApp maps their phone to.
  expect(readWhatsappPushName("+33600000009", source)).toBe("Cy");
  // An unmapped @lid is never read as the phone its digits spell.
  expect(readWhatsappPushName("999@lid", source)).toBeUndefined();
});

test("whatsapp-lid-one-phone: a @lid only the bridge maps is that phone in the stored sender, the read sender, the push name and the chat keys", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  const bridges = join(dir, "bridges");
  wa.run("insert into ZWAGROUPMEMBER values (2, '888@lid', null)");
  wa.run("create table ZWAPROFILEPUSHNAME (ZJID text, ZPUSHNAME text)");
  wa.run("insert into ZWAPROFILEPUSHNAME values ('888@lid', 'Dee')");
  add(1, "S1", 0, "before the bridge");
  wa.run("update ZWAMESSAGE set ZGROUPMEMBER = 2");
  // No bridge yet: the copy stores the raw @lid, as every copy did before the bridge knew it.
  copyWhatsapp(source, dir, now, false, undefined, bridges);
  mkdirSync(join(bridges, "whatsapp"), { recursive: true });
  const bridge = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  bridge.run("create table whatsmeow_lid_map (lid text, pn text)");
  bridge.run("insert into whatsmeow_lid_map values ('888', '66600000009')");
  bridge.close();
  add(2, "S2", 0, "after", 30);
  wa.run("update ZWAMESSAGE set ZGROUPMEMBER = 2 where Z_PK = 2");
  add(3, "S3", 0, "from the address book's lid", 20);
  copyWhatsapp(source, dir, now + 5000, false, undefined, bridges);
  const stored = new Database(archiveDb("whatsapp", dir), { readonly: true });
  expect(
    stored.query("select id, sender from messages order by id").all()
  ).toEqual([
    { id: "S1", sender: "888@lid" },
    { id: "S2", sender: "+66600000009" },
    { id: "S3", sender: "+66600000001" },
  ]);
  stored.close();
  expect(
    readWhatsapp(new Date(now - 3_600_000), undefined, {
      archive: dir,
      bridges,
      whatsapp: source,
    }).map((e) => e.sender)
  ).toEqual(["+66600000009", "+66600000009", "+66600000001"]);
  expect(readWhatsappPushName("+66600000009", source, bridges)).toBe("Dee");
  expect(
    whatsappChatKeysOf("66600000009@s.whatsapp.net", bridges, source)
  ).toEqual(["66600000009@s.whatsapp.net", "888@lid"]);
  // What `who.ts` reads people by (`lidPhonesNow`) is this same map.
  expect(readWhatsappLidPhones(bridges, source)).toEqual(
    new Map([
      ["777@lid", "+66600000001"],
      ["888@lid", "+66600000009"],
    ])
  );
  wa.close();
});

test("whatsapp-last-incoming-tie: one-key queries retain the union's chat-key then insertion order", () => {
  const { add, contacts, reads } = setUp();
  contacts.run(
    "insert into ZWAADDRESSBOOKCONTACT values (?, '+33 6 00 00 00 01')",
    [BEN_LID]
  );
  add(BEN_LID, "L1", 2, "first tied incoming");
  add(BEN_LID, "L2", 2, "second tied incoming");
  const incoming = () =>
    reads.chatList(new Date(0), undefined, { chats: [BEN], only: true })[0]
      ?.lastIncoming?.id;
  expect(incoming()).toBe(id(BEN_LID, "L1"));
  add(BEN, "P1", 2, "same instant, earlier chat key");
  expect(incoming()).toBe(id(BEN, "P1"));
});

test("whatsapp-reaction-change: live reactions change and disappear without changing the archived message", () => {
  const { add, reads, store } = setUp();
  add(BEN, "PARENT", 1, "Lunch");
  store.run("alter table ZWAMESSAGE add column ZSTANZAID text");
  store.run("alter table ZWAMESSAGE add column ZTEXT text");
  store.run("alter table ZWAMESSAGE add column ZFROMJID text");
  store.run("alter table ZWAMESSAGE add column ZGROUPMEMBER integer");
  store.run("create table ZWAGROUPMEMBER (Z_PK integer, ZMEMBERJID text)");
  store.run(
    "create table ZWAMESSAGEINFO (ZMESSAGE integer, ZRECEIPTINFO blob)"
  );
  store.run("insert into ZWACHATSESSION values (1, ?, 0, 0, ?)", [
    BEN,
    toAppleS(T0),
  ]);
  store.run(
    "insert into ZWAMESSAGE values (1, 1, 0, 0, ?, 'PARENT', 'Lunch', null, null)",
    [toAppleS(T0)]
  );
  const change = (key: string) => {
    store.run("delete from ZWAMESSAGEINFO");
    store.run("insert into ZWAMESSAGEINFO values (1, ?)", [
      proto([
        7,
        proto([
          1,
          proto([1, "REACTION"], [2, BEN], [3, key], [4, T0 + 120_000]),
        ]),
      ]),
    ]);
  };
  const page = () => reads.page(BEN, {}, 10)[0];
  change("👍");
  const first = reads.inPlace?.().get(BEN);
  expect(page()?.reactions).toEqual([
    { fromMe: false, key: "👍", sender: "+33600000001" },
  ]);
  change("❤️");
  const second = reads.inPlace?.().get(BEN);
  expect(second).not.toBe(first);
  expect(page()?.reactions.map((r) => r.key)).toEqual(["❤️"]);
  change("");
  expect(reads.inPlace?.().get(BEN)).not.toBe(second);
  expect(page()?.reactions).toEqual([]);
  expect(page()?.text).toBe("Lunch");
});

test("bridge deletes only the target stanza even beside a same-second sibling", () => {
  const { archive, bridges, add, db } = setUp();
  add(BEN, "A", 1, "kept");
  add(BEN, "B", 1, "removed");
  const reads = whatsappMessaging({ archive, bridges });
  const cursor = reads.end();
  add(BEN, "bridge-delete:B", 1, "", { type: 14, seen: 3 });
  expect(reads.changed(cursor).messages).toEqual([
    { chat: BEN, id: id(BEN, "B") },
  ]);
  add(BEN, "bridge-delete:A", 2, "", { type: 14, seen: 5 });
  expect(
    db.query("select id,deletedSeenAt from deleted order by id").all()
  ).toEqual([
    { id: "A", deletedSeenAt: at(5) },
    { id: "B", deletedSeenAt: at(3) },
  ]);
  add(BEN, "C", 1, "sibling");
  expect(
    Object.fromEntries(reads.page(BEN, {}, 10).map((m) => [m.text, m.deleted]))
  ).toEqual({ kept: { at: at(5) }, removed: { at: at(3) }, sibling: null });
  expect(db.query("select count(*) n from deleted").get()).toEqual({ n: 2 });
});

test("whatsapp-single-tick: a linked 1:1 chat's read and delivered points come from its room's receipts and send statuses", () => {
  const { archive, bridges, add } = setUp();
  mkdirSync(join(BRIDGES, "whatsapp"), { recursive: true });
  writeFileSync(join(BRIDGES, "whatsapp", "config.yaml"), "appservice: {}\n");
  using bridge = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  bridge.run(`create table user_login(bridge_id,user_mxid,id);
 create table user_portal(bridge_id,user_mxid,login_id,portal_id,portal_receiver,last_read);
 create table portal(bridge_id,id,receiver,mxid,avatar_mxc,other_user_id);
 create table whatsmeow_lid_map(lid,pn);
 create table message(bridge_id,room_id,room_receiver,id,part_id,mxid);
 insert into user_login values ('','@owner:life.local','123');
 insert into whatsmeow_lid_map values ('900000000001','33600000001');
 insert into user_portal values ('','@owner:life.local','123','${BEN_LID}','123',null);
 insert into portal values ('','${BEN_LID}','123','!dm','','lid-900000000001');`);
  for (const [i, stanza] of ["one", "two", "three"].entries()) {
    add(BEN, stanza, i + 1, stanza, { fromMe: 1 });
    bridge.run("insert into message values ('',?,'123',?,'',?)", [
      BEN_LID,
      `${BEN_LID}:123@s.whatsapp.net:${stanza}`,
      `$${stanza}`,
    ]);
  }
  mkdirSync(join(bridges, "synapse"));
  using hs = new Database(join(bridges, "synapse", "homeserver.db"));
  hs.run(`create table events(event_id,room_id,type,stream_ordering);
 create table event_json(event_id,json);
 create table receipts_linearized(room_id,receipt_type,user_id,event_id);
 insert into receipts_linearized values
  ('!dm','m.read','@whatsapp_lid-900000000001:life.local','$one'),
  ('!dm','m.read','@owner:life.local','$three');`);
  const ghost = "@whatsapp_lid-900000000001:life.local";
  // A delivery told late never moves the point back, and sent alone is no delivery.
  for (const [i, [on, delivered]] of (
    [
      ["$two", [ghost]],
      ["$one", [ghost]],
      ["$three", []],
    ] as const
  ).entries()) {
    hs.run(
      "insert into events values (?,'!dm','com.beeper.message_send_status',?)",
      [`$s${i}`, i]
    );
    hs.run("insert into event_json values (?,?)", [
      `$s${i}`,
      JSON.stringify({
        content: {
          delivered_to_users: delivered,
          "m.relates_to": { event_id: on, rel_type: "m.reference" },
          status: "SUCCESS",
        },
      }),
    ]);
  }
  expect(
    whatsappMessaging({ archive, bridges }).readThrough([BEN]).get(BEN)
  ).toMatchObject({ delivered: id(BEN, "two"), theirs: id(BEN, "one") });
});

test("chat-row-reaction-to-him: the bridge's reaction of theirs on his message after the last one, while it stands", () => {
  const { archive, bridges, add } = setUp();
  add(BEN, "his", 1, "dinner at 8", { fromMe: 1 });
  add(BEN, "theirs", 3, "ok");
  using bridge = new Database(join(bridges, "whatsapp", "whatsapp.db"));
  bridge.run(`create table user_login(bridge_id,user_mxid,id);
 create table user_portal(bridge_id,user_mxid,login_id,portal_id,portal_receiver,last_read);
 create table portal(bridge_id,id,receiver,mxid,avatar_mxc,other_user_id);
 create table whatsmeow_lid_map(lid,pn);
 create table message(bridge_id,room_id,room_receiver,id,part_id,sender_id);
 create table reaction(bridge_id,room_id,room_receiver,message_id,message_part_id,sender_id,sender_mxid,emoji,mxid,timestamp);
 create table whatsmeow_chat_settings(our_jid,chat_jid,muted_until,pinned,archived);
 insert into user_login values ('','@owner:life.local','123');
 insert into whatsmeow_lid_map values ('900000000001','33600000001'),('999','123');
 insert into user_portal values ('','@owner:life.local','123','${BEN_LID}','123',null);
 insert into portal values ('','${BEN_LID}','123','!dm','','lid-900000000001');
 insert into message values ('','${BEN_LID}','123','${BEN}:123@s.whatsapp.net:his','',''),
  ('','${BEN_LID}','123','${BEN}:${BEN}:theirs','','')`);
  const reads = whatsappMessaging({
    archive,
    bridges,
    now: () => T0 + 3_600_000,
  });
  const author = `${BEN}:123@s.whatsapp.net:his`;
  /** The bridge keeps one row per person and message, its emoji the one that stands. */
  const stands = (
    rows: { by?: "me"; key: string; minutes: number; on?: string }[]
  ) => {
    bridge.run("delete from reaction");
    for (const { by, key, minutes, on = author } of rows) {
      const lid = by === "me" ? "lid-999" : "lid-900000000001";
      bridge.run(
        `insert into reaction values ('','${BEN_LID}','123',?,'',?,?,?,?,?)`,
        [
          on,
          lid,
          `@whatsapp_${lid}:life.local`,
          key,
          `$${minutes}`,
          (T0 + minutes * 60_000) * 1e6,
        ]
      );
    }
    return reads
      .chatList(new Date(0))
      .find((c) => c.chat === BEN)
      ?.reactionsToHim.map((r) => [r.at, r.key, r.on, r.sender]);
  };
  expect(stands([{ key: "👍", minutes: 2 }])).toEqual([]);
  expect(
    stands([
      { by: "me", key: "👍", minutes: 4 },
      { key: "👍", minutes: 5, on: `${BEN}:${BEN}:theirs` },
    ])
  ).toEqual([]);
  const none = reads.inPlace?.().get(BEN);
  expect(stands([{ key: "❤️", minutes: 6 }])).toEqual([
    [at(6), "❤️", id(BEN, "his"), "+33600000001"],
  ]);
  // Its fingerprint moves, so `chat-sync` tells the list.
  expect(reads.inPlace?.().get(BEN)).not.toBe(none);
  expect(stands([{ key: "🔥", minutes: 7 }])).toEqual([
    [at(7), "🔥", id(BEN, "his"), "+33600000001"],
  ]);
  expect(stands([])).toEqual([]);
});

test("linked rooms refresh active reactions, marks and local avatars without Desktop", () => {
  const { archive, bridges, add } = setUp();
  add(BEN, "target", 1, "hello");
  const file = join(bridges, "whatsapp", "whatsapp.db");
  using bridge = new Database(file);
  bridge.run(`create table user_login(bridge_id,user_mxid,id);
 create table user_portal(bridge_id,user_mxid,login_id,portal_id,portal_receiver,last_read);
 create table portal(bridge_id,id,receiver,mxid,avatar_mxc,other_user_id);
 create table whatsmeow_lid_map(lid,pn);
 create table message(bridge_id,room_id,room_receiver,id,part_id,sender_id);
 create table reaction(bridge_id,room_id,room_receiver,message_id,message_part_id,sender_id,sender_mxid,emoji,mxid,timestamp);
 create table ghost(bridge_id,id,avatar_mxc);
 create table whatsmeow_chat_settings(our_jid,chat_jid,muted_until,pinned,archived);
 insert into whatsmeow_chat_settings values ('123:2@s.whatsapp.net','${BEN}',${(T0 + 7_200_000) / 1000},1,0),
    ('123:2@s.whatsapp.net','${GROUP}',0,0,1);
 insert into user_login values ('','@owner:life.local','123');
 insert into whatsmeow_lid_map values ('900000000001','33600000001'),('999','123');
 insert into user_portal values ('','@owner:life.local','123','${BEN_LID}','123',null),
 ('','@owner:life.local','123','${GROUP}','',null);
 insert into portal values ('','${BEN_LID}','123','!dm','','lid-900000000001'),
 ('','${GROUP}','','!group','mxc://life.local/abcdef',null),
 ('','456@lid','456','!other','mxc://life.local/abcdef',null);
 insert into ghost values ('','lid-900000000001','mxc://life.local/abcdef'),('','lid-456','mxc://life.local/abcdef');
 insert into message values ('','${BEN_LID}','123','${BEN}:${BEN_LID}:target','','lid-900000000001');`);
  const media = join(bridges, "synapse/media_store/local_content/ab/cd");
  mkdirSync(media, { recursive: true });
  writeFileSync(join(media, "ef"), "avatar");
  expect(
    readWhatsappPictures(undefined, bridges).map((p) => p.chat ?? p.handles[0])
  ).toEqual([GROUP, "+33600000001"]);
  const reads = whatsappMessaging({
    archive,
    bridges,
    now: () => T0 + 3_600_000,
  });
  expect(reads.inPlaceFiles).toEqual([file, `${file}-wal`]);
  expect(reads.chatOfRoom?.("!other")).toBeUndefined();
  expect(reads.chatOfRoom?.("!dm")).toBe(BEN);
  const through = reads.readThrough([BEN, GROUP]);
  expect(through.get(BEN)).toMatchObject({
    unread: null,
    network: { pinned: 0, mutedUntil: at(120) },
  });
  expect(through.get(GROUP)?.network.archived).toBe(true);
  bridge.run(`delete from whatsmeow_chat_settings;
    insert into whatsmeow_chat_settings values ('123:2@s.whatsapp.net','${BEN}',-1,0,1),
      ('456:2@s.whatsapp.net','${BEN}',0,1,0)`);
  expect(reads.readThrough([BEN]).get(BEN)?.network).toMatchObject({
    mutedUntil: "always",
    pinned: null,
    archived: true,
  });
  const empty = reads.inPlace?.().get(BEN);
  bridge.run(`insert into reaction values ('','${BEN_LID}','123','${BEN}:${BEN_LID}:target','','lid-999','@whatsapp_lid-999:life.local','👍','$mine',${(T0 + 120_000) * 1e6}),
 ('','${GROUP}','','${BEN}:${BEN_LID}:target','','lid-999','','wrong','$other',${(T0 + 120_000) * 1e6})`);
  expect(reads.inPlace?.().get(BEN)).not.toBe(empty);
  expect(reads.page(BEN, {}, 1)[0]?.reactions).toEqual([
    { key: "👍", fromMe: true, sender: "me" },
  ]);
  expect(
    readWhatsapp(new Date(at(2)), new Date(at(3)), { archive, bridges })
  ).toMatchObject([
    { at: at(2), reaction: { onText: "hello", onId: id(BEN, "target") } },
  ]);
  bridge.run(
    "update reaction set sender_id='lid-900000000001' where mxid='$mine'"
  );
  expect(reads.page(BEN, {}, 1)[0]?.reactions).toEqual([]);
  bridge.run(
    "update reaction set sender_mxid='@whatsapp_lid-900000000001:life.local' where mxid='$mine'"
  );
  expect(reads.page(BEN, {}, 1)[0]?.reactions).toEqual([
    { key: "👍", fromMe: false, sender: "+33600000001" },
  ]);
  bridge.run("delete from reaction");
  expect(reads.inPlace?.().get(BEN)).toBe(empty);
  expect(reads.page(BEN, {}, 1)[0]?.reactions).toEqual([]);
  bridge.run("insert into user_login values ('','@owner:life.local','456')");
  expect(reads.chatOfRoom?.("!dm")).toBeUndefined();
  expect(readWhatsappPictures(undefined, bridges)).toEqual([]);
});

test("whatsapp-no-blank-message: WhatsApp's own local rows are hidden, and content Life can't show says so", () => {
  const { add, archive, reads } = setUp();
  mkdirSync(join(archive, "media"), { recursive: true });
  writeFileSync(join(archive, "media", "held.mp4"), "video");
  add(BEN, "T", 1, "hello");
  add(BEN, "HELD", 2, "", { media: "held.mp4", type: 54 });
  add(BEN, "GONE", 3, "", { media: "gone.jpg", type: 1 });
  add(BEN, "NEVER", 4, "", { type: 2 });
  add(BEN, "DOC", 5, "", { type: 8 });
  add(BEN, "PLACE", 6, "", { type: 5 });
  add(BEN, "WITHHELD", 7, "", { type: 12 });
  add(BEN, "OTHER", 8, "", { type: 46 });
  add(BEN, "STICKER", 9, "", { type: 15 });
  for (const [i, type] of [10, 51, 66].entries()) {
    add(BEN, `LOCAL${type}`, 20 + i, type === 10 ? BEN : "", { type });
    add(GROUP, `ONLY${type}`, 20 + i, "", { type });
  }
  const page = reads.page(BEN, {}, 50);
  expect(
    page.map((m) => [
      m.id.split("/")[1],
      m.kind,
      m.files.map((x) => x.present),
      m.unavailable,
    ])
  ).toEqual([
    ["STICKER", "sticker", [], { kind: "sticker", reason: "failed" }],
    ["OTHER", "text", [], { kind: "message", reason: "unsupported" }],
    ["WITHHELD", "text", [], { kind: "message", reason: "withheld" }],
    ["PLACE", "text", [], { kind: "location", reason: "unsupported" }],
    ["DOC", "file", [false], undefined],
    ["NEVER", "video", [false], undefined],
    ["GONE", "photo", [false], undefined],
    ["HELD", "video", [true], undefined],
    ["T", "text", [], undefined],
  ]);
  // A short page reads past the hidden rows, and a chat holding nothing else is no chat.
  expect(reads.page(BEN, {}, 1).map((m) => m.id)).toEqual([id(BEN, "STICKER")]);
  const list = reads.chatList(new Date(0));
  expect(list.map((c) => c.chat)).toEqual([BEN]);
  expect(list[0]?.lastIncoming?.id).toBe(id(BEN, "STICKER"));
  expect(reads.messagesById?.([{ chat: BEN, id: id(BEN, "LOCAL66") }])).toEqual(
    []
  );
});

test("whatsapp-forwarded-line: the line the bridge writes over a forwarded message is no words of it", () => {
  const { add, reads } = setUp();
  add(BEN, "WORDS", 1, "↷ Forwarded\n\nSee you there");
  add(BEN, "PHOTO", 2, "↷ Forwarded\n\n", { media: "gone.jpg", type: 1 });
  add(BEN, "SAID", 3, "Forwarded it");
  expect(reads.page(BEN, {}, 50).map((m) => m.text)).toEqual([
    "Forwarded it",
    "",
    "See you there",
  ]);
});
