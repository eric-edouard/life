import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { DAY, HOUR } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { proto, whatsappFixture } from "../../test-data/store-fixtures";
import { openWhatsapp } from "../archive/archive-store";
import {
  archiveCheckpointPath,
  readArchivedMessageAt,
} from "../archive/archived";
import { BRIDGES } from "../matrix/matrix-homeserver";
import { toAppleS } from "../shared/normalize";
import { phoneCallOf, readEndedWhatsappCalls, readWhatsapp } from "./whatsapp";
import {
  incomingWhatsapp,
  whatsappEventOf,
  whatsappGhostOf,
  whatsappHandleOf,
  whatsappIdOf,
  whatsappRoomOf,
} from "./whatsapp-bridge";
import { copyWhatsapp } from "./whatsapp-copy";
import { WHATSAPP } from "./whatsapp-lids";

/** WhatsApp's reader over the archive in `archive` and the store in `whatsapp`. */
const readIn = (
  archive: string,
  whatsapp: string,
  since: Date,
  before?: Date
) => readWhatsapp(since, before, { archive, whatsapp });

test("the archive reads deleted and edited messages by their last text, with senders resolved to phones", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "S1", 0, "pay the carpenter");
  add(2, "S2", 0, "meet at 9");
  add(3, "S3", 6, '{"author":"777@lid"}');
  copyWhatsapp(source, dir, now);
  // S1 is deleted for everyone: its text is wiped and a placeholder added. S2 is edited.
  wa.run("update ZWAMESSAGE set ZTEXT = null where ZSTANZAID = 'S1'");
  wa.run("update ZWAMESSAGE set ZTEXT = 'meet at 10' where ZSTANZAID = 'S2'");
  add(4, "S4", 14, null);
  copyWhatsapp(source, dir, now + 5000);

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
});

test("an edit reverted (A -> B -> A) reads as A, and a repeat pass adds nothing (#1928)", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "S1", 0, "OK");
  copyWhatsapp(source, dir, now);
  wa.run("update ZWAMESSAGE set ZTEXT = 'No' where ZSTANZAID = 'S1'");
  expect(copyWhatsapp(source, dir, now + 5000).messages).toBe(1);
  wa.run("update ZWAMESSAGE set ZTEXT = 'OK' where ZSTANZAID = 'S1'");
  expect(copyWhatsapp(source, dir, now + 10_000).messages).toBe(1);
  expect(copyWhatsapp(source, dir, now + 15_000).messages).toBe(0);
  expect(readIn(dir, source, new Date(now - HOUR)).map((e) => e.text)).toEqual([
    "OK",
  ]);
  // Two store rows under one id and type never add versions pass after pass.
  add(2, "S2", 0, "first");
  add(3, "S2", 0, "second");
  expect(copyWhatsapp(source, dir, now + 20_000).messages).toBe(2);
  expect(copyWhatsapp(source, dir, now + 25_000).messages).toBe(0);
  // A file WhatsApp cleared from the phone is no new version.
  add(4, "S4", 1, "caption", 60, "Media/a.jpg");
  copyWhatsapp(source, dir, now + 30_000);
  wa.run("update ZWAMEDIAITEM set ZMEDIALOCALPATH = null");
  expect(copyWhatsapp(source, dir, now + 35_000).messages).toBe(0);
});

// #2671: until 10 Nov the copier deduped by the archive's unique key alone, and SQLite's unique key treats every null as
// distinct, so a null-chat row came back on each 5 s pass while it stayed in the 7-day window (13,059 copies).
test("whatsapp-null-chat-copied-once: a row with no chat is copied once, pass after pass, routine or full, alone or sharing its id", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "N1", 12, "no chat");
  wa.run("update ZWAMESSAGE set ZCHATSESSION = null");
  add(2, "C1", 0, "in a chat");
  expect(copyWhatsapp(source, dir, now).messages).toBe(2);
  expect(copyWhatsapp(source, dir, now + 5000).messages).toBe(0);
  expect(copyWhatsapp(source, dir, now + 10_000).messages).toBe(0);
  expect(copyWhatsapp(source, dir, now + 15_000, true).messages).toBe(0);
  // A second store row under its id and type (the `shared` path) is one more version, then none.
  add(3, "N1", 12, "no chat again");
  wa.run("update ZWAMESSAGE set ZCHATSESSION = null where Z_PK = 3");
  expect(copyWhatsapp(source, dir, now + 20_000).messages).toBe(1);
  expect(copyWhatsapp(source, dir, now + 25_000).messages).toBe(0);
  const archive = new Database(join(dir, "whatsapp.sqlite"), {
    readonly: true,
  });
  expect(
    archive.query("select count(*) as n from messages where chat is null").get()
  ).toEqual({ n: 2 });
  archive.close();
});

test("a call is a message of its chat: its details copied as they change, read as its length and kind", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  wa.run("update ZWACHATSESSION set ZCONTACTJID = '777@lid'");
  const details = (seconds: number, video: number) =>
    proto([87, proto([1, proto([1, video], [2, 0], [3, seconds])])]);
  add(1, "C1", 59, null);
  wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, ?)", [
    details(0, 1),
  ]);
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 1 where Z_PK = 1");
  copyWhatsapp(source, dir, now);
  // The call ends: WhatsApp writes its length.
  wa.run("update ZWAMEDIAITEM set ZMETADATA = ? where Z_PK = 1", [
    details(412, 1),
  ]);
  copyWhatsapp(source, dir, now + 5000);

  const [call] = readIn(dir, source, new Date(now - HOUR));
  expect(call?.phoneCall).toEqual({ history: null, seconds: 412, video: true });
  expect(call?.chat).toBe("777@lid");
  expect(call?.id).toBe("whatsapp:777@lid/C1");
  const history = new Database(join(source, "CallHistory.sqlite"));
  history.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  history.run("insert into ZWACDCALLEVENT values ('C1', 0, 412)");
  const readCall = () =>
    readIn(dir, source, new Date(now - HOUR))[0]?.phoneCall;
  expect(readCall()?.history).toEqual({
    at: "2001-01-01T00:00:00.000Z",
    seconds: 412,
  });
  history.run("insert into ZWACDCALLEVENT values ('C1', 1, 412)");
  expect(readCall()?.history).toBeNull();
  history.close();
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
});

test("a call with no length here (missed, or picked up on his phone) is recovered at its ring", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "rang", 59, null, 90);
  wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, ?)", [
    proto([87, proto([1, proto([2, 4], [3, 0])])]),
  ]);
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 1 where Z_PK = 1");
  copyWhatsapp(source, dir, now);
  wa.close();
  const history = new Database(join(source, "CallHistory.sqlite"));
  history.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  history.run("insert into ZWACDCALLEVENT values ('rang', ?, 0)", [
    toAppleS(now) - 90,
  ]);
  history.close();
  expect(
    readEndedWhatsappCalls(new Date(now - DAY), new Date(now), dir, source).map(
      (e) => e.phoneCall
    )
  ).toMatchObject([
    { answeredElsewhere: true, history: { seconds: 0 }, seconds: 0 },
  ]);
});

test("hangup recovery reads one archived call and bounded participant context in its chat", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  wa.run("insert into ZWACHATSESSION values (2, '130@g.us', 'Other team')");
  add(1, "call", 59, null);
  add(2, "recent", 0, "body");
  add(3, "old", 0, "older body", (9 * DAY) / 1000);
  add(4, "future", 0, "future body", -60);
  add(5, "unrelated", 0, "another chat");
  add(7, "incoming-call", 59, null, 90);
  wa.run("update ZWAMESSAGE set ZCHATSESSION = 2 where Z_PK = 5");
  wa.run("update ZWAMESSAGE set ZISFROMME = 1 where Z_PK in (1, 2)");
  const details = proto([87, proto([1, proto([3, 30])])]);
  wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, ?)", [details]);
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 1 where Z_PK = 1");
  wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (7, ?)", [
    proto([87, proto([1, proto([3, 0])])]),
  ]);
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 7 where Z_PK = 7");
  copyWhatsapp(source, dir, now);
  const history = new Database(join(source, "CallHistory.sqlite"));
  history.run(
    "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
  );
  history.run("insert into ZWACDCALLEVENT values ('call', ?, 30)", [
    toAppleS(now) - 60,
  ]);
  history.close();
  const read = () =>
    readEndedWhatsappCalls(new Date(now - 7 * DAY), new Date(now), dir, source);
  expect(
    read()
      .map((e) => [e.id, e.text] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  ).toEqual([
    ["whatsapp:120@g.us/call", ""],
    ["whatsapp:120@g.us/incoming-call", ""],
    ["whatsapp:120@g.us/recent", ""],
  ]);
  expect(read().filter((e) => !e.fromMe)).toMatchObject([
    { id: "whatsapp:120@g.us/incoming-call", sender: "+66600000001" },
  ]);
  // A context call row has no details here: its second record is missing (null), so its line stays "timing unverified".
  expect(
    read().find((e) => e.id === "whatsapp:120@g.us/incoming-call")?.phoneCall
  ).toEqual({ history: null, video: false });

  // A copy in a second chat without a phone_calls blob makes the native id ambiguous in both readers.
  add(6, "call", 59, null, (2 * 365 * DAY) / 1000);
  wa.run("update ZWAMESSAGE set ZCHATSESSION = 2 where Z_PK = 6");
  copyWhatsapp(source, dir, now, true);
  expect(read()).toEqual([]);
  const narrow = readIn(dir, source, new Date(now - HOUR));
  expect(
    narrow.find((e) => e.id === "whatsapp:120@g.us/call")?.phoneCall?.history
  ).toBeNull();
  // With a phone_calls blob on the second chat as well, both readers still reject the native id.
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 1 where Z_PK = 6");
  copyWhatsapp(source, dir, now, true);
  expect(read()).toEqual([]);
  expect(
    readIn(dir, source, new Date(now - HOUR)).find(
      (e) => e.id === "whatsapp:120@g.us/call"
    )?.phoneCall?.history
  ).toBeNull();
  wa.close();
});

test("one malformed WhatsApp call protobuf leaves valid candidates readable in both readers", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  try {
    add(1, "bad", 59, null, 120);
    add(2, "good", 59, null, 60);
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, x'09')");
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (2, ?)", [
      proto([87, proto([1, proto([3, 30])])]),
    ]);
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = Z_PK where Z_PK in (1, 2)");
    copyWhatsapp(source, dir, now);
    const history = new Database(join(source, "CallHistory.sqlite"));
    history.run(
      "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
    );
    history.run("insert into ZWACDCALLEVENT values ('bad', ?, 30)", [
      toAppleS(now) - 120,
    ]);
    history.run("insert into ZWACDCALLEVENT values ('good', ?, 30)", [
      toAppleS(now) - 60,
    ]);
    history.close();
    const byRange = readIn(dir, source, new Date(now - HOUR));
    expect(
      byRange.find((e) => e.id === "whatsapp:120@g.us/bad")?.phoneCall?.seconds
    ).toBeUndefined();
    expect(
      byRange.find((e) => e.id === "whatsapp:120@g.us/good")?.phoneCall?.seconds
    ).toBe(30);
    const ended = readEndedWhatsappCalls(
      new Date(now - 7 * DAY),
      new Date(now),
      dir,
      source
    );
    expect(
      ended.find((e) => e.id === "whatsapp:120@g.us/good")?.phoneCall?.seconds
    ).toBe(30);
    // Older archives created before the phone_calls table still read cleanly without throwing.
    const archivedDb = new Database(join(dir, "whatsapp.sqlite"));
    archivedDb.run("drop table phone_calls");
    archivedDb.close();
    expect(
      readEndedWhatsappCalls(
        new Date(now - 7 * DAY),
        new Date(now),
        dir,
        source
      ).find((e) => e.id === "whatsapp:120@g.us/good")?.phoneCall
    ).toMatchObject({ history: { seconds: 30 }, video: false });
  } finally {
    wa.close();
  }
});

test("routine copy after downtime captures final metadata of a 26-hour call started over seven days ago", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  try {
    // Seed an existing archive so routine copy uses its 7-day window rather than full copy.
    add(1, "seed", 59, null, 60);
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (1, ?)", [
      proto([87, proto([1, proto([3, 10])])]),
    ]);
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = 1 where Z_PK = 1");
    copyWhatsapp(source, dir, now - 8 * DAY);

    // 26h call started 7.5 days ago (outside 7d start window) and hung up 6.4 days ago (inside 7d window).
    const durationS = 26 * 3600;
    const startAgoS = Math.round(7.5 * 86_400);
    add(2, "downtime-long", 59, null, startAgoS);
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (2, ?)", [
      proto([87, proto([1, proto([3, durationS])])]),
    ]);
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = 2 where Z_PK = 2");
    const history = new Database(join(source, "CallHistory.sqlite"));
    history.run(
      "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
    );
    history.run("insert into ZWACDCALLEVENT values ('downtime-long', ?, ?)", [
      toAppleS(now) - startAgoS,
      durationS,
    ]);
    history.close();

    // First ordinary routine poll (isFull = false) after downtime recovers it.
    copyWhatsapp(source, dir, now, false);
    const ended = readEndedWhatsappCalls(
      new Date(now - 7 * DAY),
      new Date(now),
      dir,
      source
    );
    expect(
      ended.find((e) => e.id === "whatsapp:120@g.us/downtime-long")?.phoneCall
    ).toMatchObject({
      history: { seconds: durationS },
      seconds: durationS,
    });
  } finally {
    wa.close();
  }
});

test("incoming: an edit or a delete is a later row of the same message, never a new one", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "S1", 0, "meet at 9");
  copyWhatsapp(source, dir, now);
  wa.run("update ZWAMESSAGE set ZTEXT = 'meet at 10' where ZSTANZAID = 'S1'");
  add(2, "S2", 0, "on my way");
  copyWhatsapp(source, dir, now + 5000);
  const ids = readIn(dir, source, new Date(now - HOUR)).map((e) => e.id);
  const fresh = incomingWhatsapp(1, dir);
  expect(fresh.rows.map((r) => r.id).sort()).toEqual(ids.sort());
  expect(incomingWhatsapp(fresh.end, dir).rows).toEqual([]);
});

test("an archived source range excludes its end instant", () => {
  const { add, dir, now, source } = whatsappFixture();
  add(1, "bounded", 0, "a made-up message");
  copyWhatsapp(source, dir, now);
  const [event] = readIn(dir, source, new Date(0));
  expect(event).toBeDefined();
  expect(readIn(dir, source, new Date(0), new Date(event?.at ?? ""))).toEqual(
    []
  );
});

test("a full older-store copy is append-only and repeatable, including missing media and orphan calls", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "recent", 0, "already archived");
  expect(copyWhatsapp(source, dir, now).messages).toBe(1);
  const archive = new Database(join(dir, "whatsapp.sqlite"));
  try {
    const original = archive.query("select rowid, * from messages").all();
    const details = proto([87, proto([1, proto([3, 120])])]);
    // An existing call table must not restrict the explicit full copy to a week.
    archive.run(
      "insert into phone_calls values ('120@g.us', 'existing', ?, ?)",
      [details, "2026-01-01T00:00:00Z"]
    );
    const originalCalls = archive
      .query("select rowid, * from phone_calls")
      .all();
    add(
      2,
      "old-photo",
      1,
      "old caption",
      (4000 * DAY) / 1000,
      "Media/missing.jpg"
    );
    add(3, "old-call", 59, null, (4000 * DAY) / 1000);
    add(4, "orphan-call", 59, null, (4000 * DAY) / 1000);
    wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (3, ?), (4, ?)", [
      details,
      details,
    ]);
    wa.run("update ZWAMESSAGE set ZMEDIAITEM = Z_PK where Z_PK in (3, 4)");
    wa.run("update ZWAMESSAGE set ZCHATSESSION = null where Z_PK = 4");
    rmSync(join(source, "Message"), { recursive: true });
    // New rows by Z_PK land whatever their date; the full copy then fills no gap.
    expect(copyWhatsapp(source, dir, now + 5000).messages).toBe(3);
    expect(copyWhatsapp(source, dir, now + 10_000, true).messages).toBe(0);
    expect(
      archive.query("select rowid, * from messages where id = 'recent'").all()
    ).toEqual(original);
    expect(
      archive
        .query("select rowid, * from phone_calls where id = 'existing'")
        .all()
    ).toEqual(originalCalls);
    const messages = archive
      .query("select rowid, * from messages order by rowid")
      .all();
    const calls = archive
      .query("select rowid, * from phone_calls order by rowid")
      .all();
    expect(calls).toHaveLength(3);
    expect(copyWhatsapp(source, dir, now + 15_000, true).messages).toBe(0);
    expect(
      archive.query("select rowid, * from messages order by rowid").all()
    ).toEqual(messages);
    expect(
      archive.query("select rowid, * from phone_calls order by rowid").all()
    ).toEqual(calls);
    const photo = readIn(dir, dir, new Date(0)).find((e) =>
      e.id.endsWith("/old-photo")
    );
    expect(photo).toMatchObject({
      sender: "+66600000001",
      text: "old caption",
    });
    expect(photo?.files?.[0]).toMatchObject({
      mime: "image/jpeg",
      ref: "whatsapp:120@g.us/old-photo",
    });
    expect(photo?.files?.[0]?.path).toBeUndefined();
    expect(
      archive.query("select media from messages where id = 'old-photo'").get()
    ).toEqual({ media: "Media/missing.jpg" });
    expect(existsSync(join(dir, "media/Media/missing.jpg"))).toBe(false);
  } finally {
    archive.close();
    wa.close();
  }
});

test("a backup without ContactsV2 preserves sender LIDs without reading another account’s contacts", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  // WHATSAPP is inside the test's isolated home, never the owner's app folder.
  mkdirSync(WHATSAPP, { recursive: true });
  const contacts = join(WHATSAPP, "ContactsV2.sqlite");
  copyFileSync(join(source, "ContactsV2.sqlite"), contacts);
  rmSync(join(source, "ContactsV2.sqlite"));
  try {
    add(1, "backup", 0, "a made-up message");
    expect(copyWhatsapp(source, dir, now, true).messages).toBe(1);
    expect(readIn(dir, dir, new Date(0))[0]?.sender).toBe("777@lid");
  } finally {
    rmSync(contacts);
    wa.close();
  }
});

test("an older snapshot fills missing identities without replacing archived messages or calls", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  const details = (seconds: number) =>
    proto([87, proto([1, proto([3, seconds])])]);
  add(1, "edited", 0, "latest text");
  add(2, "empty", 0, "");
  add(3, "call", 59, null);
  wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (3, ?)", [
    details(412),
  ]);
  wa.run("update ZWAMESSAGE set ZMEDIAITEM = 3 where Z_PK = 3");
  copyWhatsapp(source, dir, now);
  const archive = new Database(join(dir, "whatsapp.sqlite"));
  try {
    const original = archive
      .query("select rowid, * from messages order by rowid")
      .all();
    const originalCalls = archive
      .query("select rowid, * from phone_calls order by rowid")
      .all();
    wa.run("update ZWAMESSAGE set ZTEXT = 'old text' where Z_PK in (1, 2)");
    wa.run("update ZWAMEDIAITEM set ZMETADATA = ? where Z_PK = 3", [
      details(0),
    ]);
    add(4, "missing", 0, "only in snapshot");
    expect(copyWhatsapp(source, dir, now + 5000, true).messages).toBe(1);
    expect(
      archive
        .query(
          "select rowid, * from messages where id <> 'missing' order by rowid"
        )
        .all()
    ).toEqual(original);
    expect(
      archive.query("select rowid, * from phone_calls order by rowid").all()
    ).toEqual(originalCalls);
    const events = readIn(dir, source, new Date(0));
    expect(events.find((e) => e.id.endsWith("/edited"))?.text).toBe(
      "latest text"
    );
    expect(events.find((e) => e.id.endsWith("/empty"))?.text).toBe("");
    expect(events.find((e) => e.id.endsWith("/call"))?.phoneCall?.seconds).toBe(
      412
    );
    expect(events.find((e) => e.id.endsWith("/missing"))?.text).toBe(
      "only in snapshot"
    );
    wa.run("update ZWAMESSAGE set ZTEXT = 'live edit' where Z_PK = 4");
    copyWhatsapp(source, dir, now + 10_000);
    expect(
      readIn(dir, source, new Date(0)).find((e) => e.id.endsWith("/missing"))
        ?.text
    ).toBe("live edit");
  } finally {
    archive.close();
    wa.close();
  }
});

test("an older deletion placeholder cannot delete an archived live message with a different id", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "live", 0, "current message");
  copyWhatsapp(source, dir, now);
  const before = readIn(dir, source, new Date(0));
  add(2, "old-deletion", 14, null);
  try {
    copyWhatsapp(source, dir, now + 5000, true);
    expect(readIn(dir, source, new Date(0))).toEqual(before);
    expect(copyWhatsapp(source, dir, now + 10_000).messages).toBe(1);
    expect(readIn(dir, source, new Date(0))[0]?.deleted).toBe(true);
  } finally {
    wa.close();
  }
});

test("a full copy keeps a deletion its own store holds beside the message", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "message", 0, "a made-up message");
  add(2, "deletion", 14, null);
  try {
    copyWhatsapp(source, dir, now, true);
    expect(readIn(dir, source, new Date(0))[0]?.deleted).toBe(true);
  } finally {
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
  const { add, dir, now, source, wa } = whatsappFixture();
  add(1, "S1", 0, "pay the carpenter", 400 * 86_400);
  copyWhatsapp(source, dir, now);
  wa.run(
    "update ZWAMESSAGE set ZTEXT = 'pay the plumber' where ZSTANZAID = 'S1'"
  );
  copyWhatsapp(source, dir, now + 5000);
  const [event] = readIn(dir, source, new Date(0));
  const at = readArchivedMessageAt("whatsapp", event?.id ?? "", dir);
  expect(at?.first).toBe(event?.at);
  expect(readArchivedMessageAt("whatsapp", "whatsapp:120@g.us/S9", dir)).toBe(
    undefined
  );
  expect(readArchivedMessageAt("line", event?.id ?? "", dir)).toBe(undefined);
});

test("imported export rows never make native WhatsApp setup look complete", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  try {
    const db = openWhatsapp(dir);
    db.run(
      "insert into messages values ('export:abc123/1/1', 'export:abc123', 'Jane Doe', 'Jane Doe', 'Jane Doe', 0, '2025-03-10T09:00:00.000Z', 0, 'imported', '', '2026-01-01T00:00:00.000Z')"
    );
    db.close();
    add(1, "old-native", 0, "thirty days ago", 30 * 86_400);
    add(2, "recent-native", 0, "one minute ago", 60);

    expect(copyWhatsapp(source, dir, now).messages).toBe(2);
    expect(
      readIn(dir, source, new Date(0))
        .map((e) => e.text)
        .sort()
    ).toEqual(["imported", "one minute ago", "thirty days ago"]);
  } finally {
    wa.close();
  }
});

test("an offline gap over 7 days catches up every new row by Z_PK, whatever its date, from the LIFE_STATE_DIR checkpoint", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  try {
    // Seed a completed native poll 20 days before `now`.
    add(1, "seed", 0, "before offline", 20 * 86_400 + 60);
    expect(copyWhatsapp(source, dir, now - 20 * DAY).messages).toBe(1);
    expect(existsSync(archiveCheckpointPath("whatsapp", dir))).toBe(true);
    expect(readdirSync(dir).some((f) => f.endsWith(".json"))).toBe(false);

    // Messages arriving during the 20-day gap (>7d ago) and inside the 7-day overlap before the checkpoint.
    add(2, "mid-gap", 0, "twelve days ago", 12 * 86_400);
    add(3, "overlap", 0, "twenty-two days ago", 22 * 86_400);
    add(4, "too-old", 0, "forty days ago", 40 * 86_400);

    // An explicit full backup copy does not overwrite the routine checkpoint.
    const backup = whatsappFixture();
    try {
      expect(copyWhatsapp(backup.source, dir, now, true).messages).toBe(0);
    } finally {
      backup.wa.close();
    }

    // A failed routine insert must not advance the checkpoint either.
    const db = new Database(join(dir, "whatsapp.sqlite"));
    try {
      db.run(
        "create trigger block_wa_msg before insert on messages begin select raise(abort, 'synthetic wa insert failure'); end"
      );
      expect(() => copyWhatsapp(source, dir, now)).toThrow(
        "synthetic wa insert failure"
      );
      db.run("drop trigger block_wa_msg");
    } finally {
      db.close();
    }

    // Next routine copy resumes past the checkpoint's last Z_PK: a row synced late with an old date lands too.
    expect(copyWhatsapp(source, dir, now).messages).toBe(3);
    expect(
      readIn(dir, source, new Date(0))
        .map((e) => e.text)
        .sort()
    ).toEqual([
      "before offline",
      "forty days ago",
      "twelve days ago",
      "twenty-two days ago",
    ]);
  } finally {
    wa.close();
  }
});

test("a pre-checkpoint WhatsApp archive persists its baseline before inserts so a mid-media failure retries older files", () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  try {
    // Seed a native archive at now - 20d, then remove the checkpoint file to simulate a pre-checkpoint upgrade.
    add(1, "seed", 0, "before upgrade", 20 * 86_400 + 60);
    expect(copyWhatsapp(source, dir, now - 20 * DAY).messages).toBe(1);
    const checkpoint = archiveCheckpointPath("whatsapp", dir);
    rmSync(checkpoint, { force: true });
    expect(existsSync(checkpoint)).toBe(false);

    // Recent message (1m ago) whose media copy will fail first, plus an older mid-gap message (12d ago) with media.
    add(2, "recent-photo", 1, "recent", 60, "Media/recent.jpg");
    add(3, "gap-photo", 1, "mid-gap", 12 * 86_400, "Media/gap.jpg");
    writeFileSync(join(source, "Message/Media/gap.jpg"), "gap-bytes");
    // Replace the fixture file with a directory so copyFileSync throws before either row can claim a file.
    rmSync(join(source, "Message/Media/recent.jpg"), { force: true });
    mkdirSync(join(source, "Message/Media/recent.jpg"), { recursive: true });

    expect(() => copyWhatsapp(source, dir, now)).toThrow();
    // The pre-upgrade anchor was kept before inserts, not advanced to `now` or `recent-photo`.
    expect(
      parseJsonWith(
        readFileSync(checkpoint, "utf8"),
        z.object({ completedAt: z.number() }),
        "checkpoint"
      )
    ).toEqual({ completedAt: now - 20 * DAY - 60_000 });
    expect(existsSync(join(dir, "media/Media/gap.jpg"))).toBe(false);

    // Fix the media file and retry: still queries from the 20-day baseline and clones `gap.jpg` too.
    rmSync(join(source, "Message/Media/recent.jpg"), { recursive: true });
    writeFileSync(join(source, "Message/Media/recent.jpg"), "recent-bytes");
    expect(copyWhatsapp(source, dir, now + 5000).messages).toBe(2);
    expect(copyWhatsapp(source, dir, now + 10000).messages).toBe(0);
    expect(readFileSync(join(dir, "media/Media/recent.jpg"), "utf8")).toBe(
      "recent-bytes"
    );
    expect(readFileSync(join(dir, "media/Media/gap.jpg"), "utf8")).toBe(
      "gap-bytes"
    );
  } finally {
    wa.close();
  }
});
