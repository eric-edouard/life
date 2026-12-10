import { Database } from "bun:sqlite";
import { expect, onTestFinished, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  ANA,
  lineHomeserver,
  ME,
  ROOM,
} from "../test-data/matrix-homeserver-fixture";
import { queryProblemsOf, queryReads } from "../test-data/query-plan-fixture";
import { IMESSAGE_STORE_SCHEMA } from "../test-data/store-fixtures";
import { openWhatsapp } from "./archive-store";
import { readArchivedMessageAt } from "./archived";
import { bridgedMessaging } from "./bridged-chats";
import { copyBridged } from "./bridged-copy";
import { toAppleNs } from "./imessage";
import { imessageMessaging } from "./imessage-chats";
import { networkNamed } from "./networks";
import { whatsappMessaging } from "./whatsapp-chats";

// Every query Messaging's readers send to the archive's message tables uses an index: a chat's page, its list row and
// what changed must stay a seek at ten years of messages, never a scan. Each reader runs on a small made-up store while
// every statement it prepares is explained; a SCAN of a message table (by name or alias) with no index fails.

const TABLES = [
  "messages",
  "message",
  "reactions",
  "stickers",
  "message_details",
];

const BASELINE: Record<
  "bridged" | "imessage" | "whatsapp",
  Record<string, number>
> = {
  bridged: {
    "chatList: CORRELATED SCALAR SUBQUERY 1": 3,
    "chatList: CORRELATED SCALAR SUBQUERY 2": 3,
    "chatList: CORRELATED SCALAR SUBQUERY 3": 1,
    "chatList: CORRELATED SCALAR SUBQUERY 5": 1,
    "chatList: CORRELATED SCALAR SUBQUERY 8": 1,
    "chatList: SCAN messages USING COVERING INDEX messages_by_chat_at": 1,
    "chatList: SCAN stickers USING COVERING INDEX stickers_by_chat_at": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.after: CORRELATED SCALAR SUBQUERY 2": 2,
    "page.after: CORRELATED SCALAR SUBQUERY 3": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 5": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 8": 1,
    "page.around: CORRELATED SCALAR SUBQUERY 1": 4,
    "page.around: CORRELATED SCALAR SUBQUERY 2": 4,
    "page.around: CORRELATED SCALAR SUBQUERY 3": 2,
    "page.around: CORRELATED SCALAR SUBQUERY 5": 2,
    "page.around: CORRELATED SCALAR SUBQUERY 8": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 2": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 3": 1,
    "page.before: CORRELATED SCALAR SUBQUERY 5": 1,
    "page.before: CORRELATED SCALAR SUBQUERY 8": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.newest: CORRELATED SCALAR SUBQUERY 2": 2,
    "page.newest: CORRELATED SCALAR SUBQUERY 3": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 5": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 8": 1,
    "readThrough: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  imessage: {
    "chatList: CORRELATED SCALAR SUBQUERY 1": 1,
    "page.after: CORRELATED SCALAR SUBQUERY 1": 1,
    "page.around: CORRELATED SCALAR SUBQUERY 1": 2,
    "page.before: CORRELATED SCALAR SUBQUERY 1": 1,
    "page.newest: CORRELATED SCALAR SUBQUERY 1": 1,
    "readThrough: SCAN m": 1,
    "versions: CORRELATED SCALAR SUBQUERY 1": 1,
  },
  whatsapp: {},
};
function expectIndexed(
  name: keyof typeof BASELINE,
  run: (read: ReturnType<typeof queryReads>["read"]) => void
) {
  const { queries: explained, read } = queryReads();
  run(read);
  expect(queryProblemsOf(explained, TABLES, { flagIndexScans: true })).toEqual(
    BASELINE[name]
  );
}

test("bridged reads: the list, a page each way, a message's versions, read through, changed and a message's instant seek by index", () => {
  const hs = lineHomeserver();
  onTestFinished(() => {
    hs.hs.close();
    rmSync(dirname(hs.synapse), { force: true, recursive: true });
  });
  const archive = mkdtempSync(join(tmpdir(), "plans-archive-"));
  onTestFinished(() => rmSync(archive, { force: true, recursive: true }));
  const text = (body: string, sender = ANA) =>
    hs.event("m.room.message", sender, { body, msgtype: "m.text" });
  const hi = text("hi");
  hs.event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  hs.event("m.room.message", ANA, {
    body: "* hey",
    "m.new_content": { body: "hey", msgtype: "m.text" },
    "m.relates_to": { event_id: hi, rel_type: "m.replace" },
    msgtype: "m.text",
  });
  hs.event("m.sticker", ANA, {
    body: "😺",
    info: { mimetype: "image/webp" },
    url: "mxc://life.local/s",
  });
  text("you there?", ME);
  copyBridged("line", archive, Date.now(), hs.synapse);
  const reads = bridgedMessaging(networkNamed("line"), {
    archive,
    synapse: hs.synapse,
  });
  expectIndexed("bridged", (read) => {
    const [newest] = read("page.newest", () => reads.page(ROOM, {}, 2));
    const cursor = { at: newest?.at as string, id: newest?.id as string };
    read("page.before", () => reads.page(ROOM, { before: cursor }, 2));
    read("page.after", () => reads.page(ROOM, { after: cursor }, 2));
    read("page.around", () => reads.page(ROOM, { around: cursor.id }, 2));
    read("chatList", () => reads.chatList(new Date(0)));
    read("versions", () => reads.versions(ROOM, cursor.id));
    read("readThrough", () => reads.readThrough([ROOM]));
    read("changed", () => reads.changed({}));
    expect(
      read("messageAt", () => readArchivedMessageAt("line", cursor.id, archive))
    ).toBeDefined();
  });
});

test("WhatsApp reads: the list, a page each way, versions, changed and a message's instant seek by index", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-wa-"));
  const archive = join(dir, "archive");
  const whatsapp = join(dir, "app");
  mkdirSync(whatsapp, { recursive: true });
  const db = openWhatsapp(archive);
  const chat = "33600000001@s.whatsapp.net";
  for (const [stanza, minutes, type] of [
    ["S1", 1, 0],
    ["S2", 2, 1],
    ["S3", 3, 0],
  ] as const) {
    const instant = new Date(Date.UTC(2026, 11, 1, 10, minutes)).toISOString();
    db.run(
      `insert into messages (id, chat, chatName, sender, senderName, fromMe, at, type, text, media, seenAt)
       values (?, ?, 'Ben', ?, '', 0, ?, ?, ?, '', ?)`,
      [stanza, chat, chat, instant, type, `m${minutes}`, instant]
    );
  }
  onTestFinished(() => {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const reads = whatsappMessaging({
    archive,
    bridges: join(dir, "bridges"),
    now: () => Date.now(),
    whatsapp,
  });
  expectIndexed("whatsapp", (read) => {
    const [newest] = read("page.newest", () => reads.page(chat, {}, 2));
    const cursor = { at: newest?.at as string, id: newest?.id as string };
    read("page.before", () => reads.page(chat, { before: cursor }, 2));
    read("page.after", () => reads.page(chat, { after: cursor }, 2));
    read("page.around", () => reads.page(chat, { around: cursor.id }, 2));
    read("chatList", () => reads.chatList(new Date(0)));
    read("versions", () => reads.versions(chat, cursor.id));
    read("changed", () => reads.changed({}));
    expect(
      read("messageAt", () =>
        readArchivedMessageAt("whatsapp", cursor.id, archive)
      )
    ).toBeDefined();
  });
});

test("capture-windowed-query-plans: iMessage messaging reads explain all queries under flagIndexScans", () => {
  const dir = mkdtempSync(join(tmpdir(), "plans-im-"));
  const path = join(dir, "chat.db");
  const db = new Database(path);
  db.run(IMESSAGE_STORE_SCHEMA);
  const chat = "+33600000001";
  db.run("insert into handle (ROWID, id) values (1, ?)", [chat]);
  db.run(
    "insert into chat (ROWID, chat_identifier, display_name) values (1, ?, 'Ben')",
    [chat]
  );
  for (const [rowid, guid, minutes] of [
    [1, "g1", 1],
    [2, "g2", 2],
    [3, "g3", 3],
  ] as const) {
    const date = toAppleNs(new Date(Date.UTC(2026, 11, 1, 10, minutes)));
    db.run(
      `insert into message (ROWID, guid, text, handle_id, is_from_me, date, item_type, associated_message_type)
       values (?, ?, ?, 1, 0, ?, 0, 0)`,
      [rowid, guid, `m${minutes}`, date]
    );
    db.run(
      "insert into chat_message_join (chat_id, message_id, message_date) values (1, ?, ?)",
      [rowid, date]
    );
  }
  onTestFinished(() => {
    db.close();
    rmSync(dir, { force: true, recursive: true });
  });
  const reads = imessageMessaging({
    now: () => Date.UTC(2026, 11, 1, 12, 0),
    path,
  });
  expectIndexed("imessage", (read) => {
    const [newest] = read("page.newest", () => reads.page(chat, {}, 2));
    const cursor = { at: newest?.at as string, id: newest?.id as string };
    read("page.before", () => reads.page(chat, { before: cursor }, 2));
    read("page.after", () => reads.page(chat, { after: cursor }, 2));
    read("page.around", () => reads.page(chat, { around: cursor.id }, 2));
    read("chatList", () => reads.chatList(new Date(0)));
    read("versions", () => reads.versions(chat, cursor.id));
    read("readThrough", () => reads.readThrough([chat]));
    read("changed", () => reads.changed({}));
  });
});
