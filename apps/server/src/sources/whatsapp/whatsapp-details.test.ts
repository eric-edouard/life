import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";

import { proto, whatsappFixture } from "../../test-data/store-fixtures";
import { openWhatsapp } from "../archive/archive-store";
import { archiveCheckpointPath } from "../archive/archived";
import { toAppleS } from "../shared/normalize";
import { phoneCallOf } from "./whatsapp";
import { copyWhatsapp } from "./whatsapp-copy";

// WhatsApp's message details (sources/whatsapp/whatsapp-details.ts) on a made-up ChatStorage.

const PARENT = "3EB0A1B2C3D4E5F6";

function setUp() {
  const f = whatsappFixture();
  /** A media item `pk` for message `pk`, with a link's title and url, or a reply's metadata. */
  const item = (
    pk: number,
    over: {
      media?: string;
      metadata?: Uint8Array;
      title?: string;
      url?: string;
    }
  ) =>
    f.wa.run(
      "insert into ZWAMEDIAITEM (Z_PK, ZMEDIALOCALPATH, ZMETADATA, ZTITLE, ZMEDIAURL) values (?, ?, ?, ?, ?)",
      [
        pk,
        over.media ?? null,
        over.metadata ?? null,
        over.title ?? null,
        over.url ?? null,
      ]
    );
  const details = () => {
    const db = new Database(join(f.dir, "whatsapp.sqlite"));
    try {
      return db
        .query<
          {
            chat: string | null;
            id: string;
            preview: string | null;
            replyTo: string | null;
            stream: number;
          },
          []
        >(
          "select chat, id, stream, replyTo, preview from message_details order by rowid"
        )
        .all();
    } finally {
      db.close();
    }
  };
  const count = (table: string) => {
    const db = new Database(join(f.dir, "whatsapp.sqlite"));
    try {
      return db
        .query<{ n: number }, []>(`select count(*) as n from ${table}`)
        .get()?.n;
    } finally {
      db.close();
    }
  };
  const copy = (ms = 0) => copyWhatsapp(f.source, f.dir, f.now + ms);
  return { ...f, copy, count, details, item };
}

/** A message whose media item is `pk` too (what `add` gives a message with a file, here set by hand). */
const withItem = (wa: Database, pk: number) =>
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = ? where Z_PK = ?", [pk, pk]);

test("details per type: a link's preview (7); a sticker (15), GIF (11) and voice note (3) none, their kind is their type", () => {
  const { add, copy, details, item, wa } = setUp();
  add(1, "L1", 7, "https://example.com/a");
  item(1, {
    media: "Media/thumb.mmsthumb",
    title: "Example",
    url: "https://example.com/a",
  });
  withItem(wa, 1);
  add(2, "S1", 15, null, 60, "Media/s.webp");
  add(3, "G1", 11, null, 60, "Media/g.mp4");
  add(4, "V1", 3, null, 60, "Media/v.opus");
  expect(copy()).toEqual({ chatRows: 1, messages: 4 });
  expect(details()).toEqual([
    {
      chat: "120@g.us",
      id: "L1",
      preview: JSON.stringify({
        description: null,
        image: "Media/thumb.mmsthumb",
        title: "Example",
        url: "https://example.com/a",
      }),
      replyTo: null,
      stream: 1,
    },
  ]);
});

test("a reply names the stanza it quotes; metadata naming no message of its chat gives no quote, and nothing fails", () => {
  const { add, copy, details, item, wa } = setUp();
  add(1, PARENT, 0, "dinner at 8?", 120);
  add(2, "3EB0FFFF00001111", 0, "yes", 60);
  item(2, { metadata: proto([5, PARENT], [2, "777@lid"]) });
  withItem(wa, 2);
  add(3, "3EB0FFFF00002222", 0, "no quote", 30);
  item(3, { metadata: proto([5, "3EB0NOTHERE00000"], [6, PARENT]) });
  withItem(wa, 3);
  // Regression (`whatsapp-details-truncated-protobuf`): non-protobuf nested bytes ending in wire=1 (< 8 bytes left) never crash the pass.
  add(4, "3EB0FFFF00003333", 0, "binary metadata", 20);
  item(4, {
    metadata: proto([2, new Uint8Array([0x09, 1, 2, 3])]),
  });
  withItem(wa, 4);
  expect(copy()).toEqual({ chatRows: 1, messages: 4 });
  expect(details().map((d) => [d.id, d.replyTo, d.stream])).toEqual([
    ["3EB0FFFF00001111", PARENT, 2],
  ]);
});

test("two passes over a null-chat row add one details row (`chat is`)", () => {
  const { copy, count, details, item, now, wa } = setUp();
  wa.run(
    "insert into ZWAMESSAGE values (9, 'N1', 7, 0, ?, 'https://example.com/n', 9, null, null, null, null)",
    [toAppleS(now) - 60]
  );
  item(9, { title: "N", url: "https://example.com/n" });
  expect(copy().chatRows).toBe(1);
  expect(copy(5000).chatRows).toBe(0);
  expect(details().map((d) => [d.chat, d.id])).toEqual([[null, "N1"]]);
  expect(count("message_details")).toBe(1);
});

test("one-time fill: details of messages older than the copy's window, on its own cursor, once", () => {
  const { add, copy, count, details, dir, item, wa } = setUp();
  const MONTH_S = 30 * 24 * 3600;
  add(1, "OLD1", 7, "https://example.com/old", MONTH_S);
  item(1, { title: "Old", url: "https://example.com/old" });
  withItem(wa, 1);
  copy();
  // As before details existed: none kept, no fill yet; the routine window (7 days) never reads the old message again.
  const db = new Database(join(dir, "whatsapp.sqlite"));
  db.run("delete from message_details");
  db.close();
  rmSync(archiveCheckpointPath("whatsapp-details", dir), { force: true });
  add(2, "NEW1", 0, "hello", 60);
  expect(copy(5000)).toEqual({ chatRows: 1, messages: 1 });
  expect(details().map((d) => [d.id, d.stream])).toEqual([["OLD1", 1]]);
  expect(copy(10_000)).toEqual({ chatRows: 0, messages: 0 });
  rmSync(archiveCheckpointPath("whatsapp-details", dir), { force: true });
  expect(copy(15_000)).toEqual({ chatRows: 0, messages: 0 });
  expect([count("messages"), count("message_details")]).toEqual([2, 1]);
});

test("phoneCallOf reads 87.1 call records and leaves blobs without 87.1 without a duration", () => {
  expect(phoneCallOf(proto([87, proto([1, new Uint8Array()])]))).toEqual({
    seconds: 0,
    video: false,
  });
  expect(phoneCallOf(proto([1, 1]))).toEqual({ video: false });
});

test("capture-details-crash-mid-slice: a pass whose details insert dies keeps no half, and the next pass adds each detail once", () => {
  const { add, copy, count, dir, item, wa } = setUp();
  for (const pk of [1, 2, 3]) {
    add(pk, `L${pk}`, 7, `https://example.com/${pk}`, 120 - pk);
    item(pk, { title: `T${pk}`, url: `https://example.com/${pk}` });
    withItem(wa, pk);
  }
  openWhatsapp(dir).close();
  const db = new Database(join(dir, "whatsapp.sqlite"));
  db.run(
    "create trigger crash before insert on message_details begin select raise(abort, 'crash'); end"
  );
  expect(() => copy()).toThrow("crash");
  expect(count("message_details")).toBe(0);
  db.run("drop trigger crash");
  db.close();
  copy(5000);
  copy(10_000);
  expect(count("message_details")).toBe(3);
  expect(count("messages")).toBe(3);
});
