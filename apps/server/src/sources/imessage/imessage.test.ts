import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR } from "../../core/clock";
import { imessageFixture } from "../../test-data/store-fixtures";
import { handleKey } from "../contacts/contacts";
import {
  fromAppleNs,
  imessageLinkOf,
  incomingImessage,
  readImessage,
  readImessageChatPictures,
  textFromAttributedBody,
  toAppleNs,
} from "./imessage";

test("Apple nanosecond dates round-trip", () => {
  const d = new Date("2026-10-10T12:00:00.000Z");
  expect(fromAppleNs(toAppleNs(d)).toISOString()).toBe(d.toISOString());
});

test("text is recovered from an archived attributed string", () => {
  const head = Buffer.from(
    "streamtyped\u0081è\u0003\u0084\u0001@\u0084\u0084\u0084\u0012NSAttributedString\u0000\u0084\u0084\u0008NSObject\u0000\u0085\u0092\u0084\u0084\u0084\u0008NSString",
    "latin1"
  );
  const body = Buffer.from("Ça marche, à demain", "utf8");
  const blob = Buffer.concat([
    head,
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b, body.length]),
    body,
    Buffer.from([0x86]),
  ]);
  expect(textFromAttributedBody(blob)).toBe("Ça marche, à demain");
});

test("textFromAttributedBody handles 0x82 65KB+ strings and returns empty on truncated 0x81/0x82 blobs", () => {
  const prefix = Buffer.concat([
    Buffer.from("NSString", "latin1"),
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
  ]);
  // Truncated before length, after 0x81 (0 or 1 byte), and after 0x82 (0..3 bytes).
  expect(textFromAttributedBody(prefix)).toBe("");
  expect(
    textFromAttributedBody(Buffer.concat([prefix, Buffer.from([0x81])]))
  ).toBe("");
  expect(
    textFromAttributedBody(Buffer.concat([prefix, Buffer.from([0x81, 0x10])]))
  ).toBe("");
  expect(
    textFromAttributedBody(Buffer.concat([prefix, Buffer.from([0x82])]))
  ).toBe("");
  expect(
    textFromAttributedBody(
      Buffer.concat([prefix, Buffer.from([0x82, 0x01, 0x02, 0x03])])
    )
  ).toBe("");

  // Valid 65KB+ 0x82 message (32-bit LE length).
  const longText = "a".repeat(66_000);
  const longBody = Buffer.from(longText, "utf8");
  const len4 = Buffer.alloc(4);
  len4.writeUInt32LE(longBody.length, 0);
  const longBlob = Buffer.concat([
    prefix,
    Buffer.from([0x82]),
    len4,
    longBody,
    Buffer.from([0x86]),
  ]);
  expect(textFromAttributedBody(longBlob)).toBe(longText);
});

test("his Contacts name a 1:1 chat Messages knows only by its number (an empty name is none)", () => {
  const db = imessageFixture("salut");
  const since = new Date(Date.now() - HOUR);
  // Contacts write the number their own way: the key is its last digits.
  const names = new Map([[handleKey("06 11 11 11 11"), "Claire Dupont"]]);
  expect(readImessage(since, undefined, { names, path: db })[0]?.chatName).toBe(
    "Claire Dupont"
  );
  expect(
    readImessage(since, undefined, { names: new Map(), path: db })[0]?.chatName
  ).toBeUndefined();
  // A group (its identifier `chat…`) is never named after a contact, whatever its digits.
  const group = new Database(db);
  group.run("update chat set chat_identifier = 'chat611111111'");
  group.close();
  expect(
    readImessage(since, undefined, { names, path: db })[0]?.chatName
  ).toBeUndefined();
});

test("incoming: the messages Messages stored from a row on, with readImessage's ids", () => {
  const db = imessageFixture("salut");
  const fresh = incomingImessage(1, db);
  expect(fresh.end).toBe(2);
  expect(fresh.rows.map((r) => [r.row, r.id])).toEqual(
    readImessage(new Date(0), undefined, { names: new Map(), path: db }).map(
      (e) => [1, e.id]
    )
  );
  expect(incomingImessage(fresh.end, db).rows).toEqual([]);
});

test("a source range excludes its end instant", () => {
  const path = imessageFixture("hello");
  const [event] = readImessage(new Date(0), undefined, {
    names: new Map(),
    path,
  });
  expect(event).toBeDefined();
  expect(
    readImessage(new Date(0), new Date(event?.at ?? ""), {
      names: new Map(),
      path,
    })
  ).toEqual([]);
});

test("a Messages link keeps an address's dots and drops a number's spacing", () => {
  expect(imessageLinkOf("ann.smith@example.test")).toBe(
    "sms:ann.smith@example.test"
  );
  expect(imessageLinkOf("+33 6 00-00.00.01")).toBe("sms:+33600000001");
});

test("a read a millisecond wide holds the message at its start: the bounds keep their milliseconds", () => {
  const path = imessageFixture("hello");
  const at = new Date("2026-10-10T12:00:00.500Z");
  const db = new Database(path);
  db.run("update message set date = ?", [toAppleNs(at) + 123_456n]);
  db.close();
  const read = readImessage(at, new Date(at.getTime() + 1), {
    names: new Map(),
    path,
  });
  expect(read.map((e) => e.text)).toEqual(["hello"]);
});

test("a group's photo is its properties' groupPhotoGuid attachment, by its chat key; a 1:1, a photoless group or a missing file gives none", () => {
  const dir = mkdtempSync(join(tmpdir(), "imessage-groups-"));
  const path = join(dir, "chat.db");
  expect(readImessageChatPictures(path)).toEqual([]);
  writeFileSync(join(dir, "photo.jpg"), "group-photo");
  // A made-up `chat.properties`, written by `plutil -convert binary1`: {groupPhotoGuid: "at_0_GROUP-PHOTO"}.
  const properties = Buffer.from(
    "YnBsaXN0MDDRAQJeZ3JvdXBQaG90b0d1aWRfEBBhdF8wX0dST1VQLVBIT1RPCAsaAAAAAAAAAQEAAAAAAAAAAwAAAAAAAAAAAAAAAAAAAC0=",
    "base64"
  );
  const db = new Database(path);
  db.run(
    "create table chat (ROWID integer primary key, chat_identifier text, style integer, properties blob)"
  );
  db.run("create table attachment (guid text, filename text)");
  const chat = db.query(
    "insert into chat (chat_identifier, style, properties) values (?, ?, ?)"
  );
  chat.run("chat100", 43, properties);
  chat.run("+15550001111", 45, properties);
  chat.run("chat200", 43, null);
  chat.run("chat300", 43, Buffer.from("not a plist"));
  db.run("insert into attachment values ('at_0_GROUP-PHOTO', ?)", [
    join(dir, "photo.jpg"),
  ]);
  db.close();
  expect(
    readImessageChatPictures(path).map((p) => [
      p.chat,
      Buffer.from(p.bytes).toString(),
    ])
  ).toEqual([["chat100", "group-photo"]]);
  rmSync(join(dir, "photo.jpg"));
  expect(readImessageChatPictures(path)).toEqual([]);
  rmSync(dir, { force: true, recursive: true });
});

test("imessage-tapbacks-as-reactions: a tapback stays readable for the send guard but never arrives as a message", () => {
  const path = imessageFixture("Liked “Lunch”");
  const db = new Database(path);
  db.run("update message set associated_message_type = 2001");
  db.close();
  expect(
    readImessage(new Date(0), undefined, { names: new Map(), path })[0]
      ?.isReaction
  ).toBe(true);
  expect(incomingImessage(1, path)).toEqual({ end: 2, rows: [] });
});
