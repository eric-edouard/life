import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ANA,
  lineHomeserver,
  ME,
} from "../../test-data/matrix-homeserver-fixture";
import { proto, whatsappFixture } from "../../test-data/store-fixtures";
import { archiveCheckpointPath, incomingArchived } from "../archive/archived";
import { copyBridged } from "../bridges/bridged-copy";
import { readBridged } from "../bridges/bridged-reads";
import { OWNER } from "../matrix/matrix-homeserver";
import { NETWORKS } from "../shared/networks";
import { readWhatsapp } from "../whatsapp/whatsapp";
import { incomingWhatsapp } from "../whatsapp/whatsapp-bridge";
import { copyWhatsapp } from "../whatsapp/whatsapp-copy";

// memory-reads-unchanged: reactions enter memory through read, while incoming and messages stay unchanged.
// Stickers stay in Messaging; chat rows alone wake no unit build. The nightly rebuild reads active reactions.

const rowsOf = (path: string) => {
  const db = new Database(path);
  try {
    return db.query("select rowid, * from messages order by rowid").all();
  } finally {
    db.close();
  }
};

const wipeChatRows = (path: string, tables: string[]) => {
  const db = new Database(path);
  db.run(tables.map((t) => `delete from ${t}`).join(";"));
  db.close();
};

test("memory-reads-unchanged: active reactions enter reads while arrivals and messages stay the same", () => {
  const { event, synapse } = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const store = join(archive, "line.sqlite");
  const line = NETWORKS.find((n) => n.name === "line");
  if (!line) {
    throw new Error("no line network");
  }
  const reads = () => ({
    incoming: incomingArchived("line", "eventId", undefined, archive),
    read: readBridged(line, new Date(0), undefined, { archive, synapse }),
  });
  const hi = event("m.room.message", ANA, {
    body: "dinner?",
    msgtype: "m.text",
  });
  event("m.room.message", ME, {
    body: "> dinner?\n\nyes",
    "m.relates_to": { "m.in_reply_to": { event_id: hi } },
    msgtype: "m.text",
  });
  copyBridged("line", archive, Date.now(), synapse);
  const before = reads();
  const rows = rowsOf(store);

  // A live copy carrying only a reaction and a sticker writes no message: the archive touches `MESSAGES_ARRIVED` only
  // for `messages` (host/processes/archive.test.ts, chats-changed-stamp), so no unit build wakes.
  event("m.reaction", ME, {
    "m.relates_to": { event_id: hi, key: "👍", rel_type: "m.annotation" },
  });
  event("m.sticker", ANA, { body: "😺", info: {}, url: "mxc://life.local/s" });
  expect(copyBridged("line", archive, Date.now(), synapse)).toEqual({
    chatRows: 2,
    messages: 0,
  });
  expect(reads().incoming).toEqual(before.incoming);
  expect(reads().read.filter((e) => !e.isReaction)).toEqual(before.read);
  expect(reads().read.filter((e) => e.isReaction)).toHaveLength(1);

  // The backfill, as on the first pass after chat rows existed.
  wipeChatRows(store, ["reactions", "stickers", "message_details"]);
  rmSync(archiveCheckpointPath("line-details", archive), { force: true });
  expect(copyBridged("line", archive, Date.now(), synapse)).toEqual({
    chatRows: 3,
    messages: 0,
  });
  expect(reads().incoming).toEqual(before.incoming);
  expect(reads().read.filter((e) => !e.isReaction)).toEqual(before.read);
  expect(reads().read.filter((e) => e.isReaction)).toHaveLength(1);
  expect(rowsOf(store)).toEqual(rows);
});

test("memory-reads-unchanged: his real-app message under double puppeting (sent as his own user) reads back as his ghost's did", () => {
  const { event, synapse } = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const line = NETWORKS.find((n) => n.name === "line");
  if (!line) {
    throw new Error("no line network");
  }
  event("m.room.message", ME, { body: "on my way", msgtype: "m.text" });
  event("m.room.message", OWNER, { body: "on my way", msgtype: "m.text" });
  copyBridged("line", archive, Date.now(), synapse);
  const [ghost, own] = readBridged(line, new Date(0), undefined, {
    archive,
    synapse,
  }).map(({ at: _at, id: _id, ...rest }) => rest);
  expect(own).toEqual(ghost);
  expect(own?.fromMe).toBe(true);
  // His own messages are no arrival, whichever user sent them.
  expect(incomingArchived("line", "eventId", undefined, archive).rows).toEqual(
    []
  );
});

test("memory-reads-unchanged: WhatsApp reads and arrivals are the same before and after its details and their fill", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  const store = join(dir, "whatsapp.sqlite");
  const reads = () => ({
    incoming: incomingWhatsapp(undefined, dir),
    read: readWhatsapp(new Date(0), undefined, {
      archive: dir,
      whatsapp: source,
    }),
  });
  add(1, "3EB0A1B2C3D4E5F6", 0, "dinner?", 30 * 24 * 3600);
  add(2, "3EB0FFFF00001111", 0, "yes", 60);
  wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (2, ?)", [
    proto([5, "3EB0A1B2C3D4E5F6"]),
  ]);
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 2 where Z_PK = 2");
  copyWhatsapp(source, dir, now);
  const before = reads();
  const rows = rowsOf(store);
  wipeChatRows(store, ["message_details"]);
  rmSync(archiveCheckpointPath("whatsapp-details", dir), { force: true });
  expect(copyWhatsapp(source, dir, now + 5000)).toEqual({
    chatRows: 1,
    messages: 0,
  });
  expect(reads()).toEqual(before);
  expect(rowsOf(store)).toEqual(rows);
});
