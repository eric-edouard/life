import { Database } from "bun:sqlite";
import { expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, HOUR } from "../../core/clock";
import { APP_DATA } from "../../core/platform";
import * as sqlite from "../../core/sqlite";
import { SourceEvent } from "../../records/source";
import { openPhone } from "../../sources/archive/archive-store";
import { writtenContactKeyOf } from "../../sources/contacts/contacts";
import {
  isPhoneGroup,
  readEndedPhoneCalls,
  readPhone,
  readPhoneCallAt,
  readPhoneCallsWith,
} from "../../sources/phone/phone";
import { copyPhone } from "../../sources/phone/phone-copy";
import { toAppleS } from "../../sources/shared/normalize";
import { chatDays } from "../../test-data/closeness-oracle";
import * as corrections from "../corrections/corrections";
import { messageRefOf, NO_DELETIONS } from "../corrections/deletions";
import { findMessageIn } from "../units/message-by-id";
import { chatPerson, textOf } from "../units/units";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "life-phone-"));
  const source = join(dir, "CallHistory.storedata");
  const db = new Database(source);
  db.run(`create table ZCALLRECORD (Z_PK integer primary key, ZUNIQUE_ID text, ZDATE real,
    ZADDRESS text, ZORIGINATED integer, ZANSWERED integer, ZDURATION real,
    ZCALLTYPE integer, ZSERVICE_PROVIDER text, ZPARTICIPANTGROUPUUID text);
    create table ZHANDLE (Z_PK integer, ZVALUE text);
    create table Z_2REMOTEPARTICIPANTHANDLES (Z_2REMOTEPARTICIPANTCALLS integer, Z_4REMOTEPARTICIPANTHANDLES integer)`);
  const at = "2026-10-01T23:30:00.250Z";
  const add = (
    id: number,
    duration: number | null = 12.6,
    answered = 0,
    type = 1,
    provider: string | null = "com.apple.Telephony",
    fromMe = 1
  ) =>
    db.run("insert into ZCALLRECORD values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [
      id,
      `call-${id}`,
      toAppleS(Date.parse(at)),
      "+15550000001",
      fromMe,
      answered,
      duration,
      type,
      provider,
      "uuid-even-for-one",
    ]);
  return { add, at, db, dir, source };
}
const since = new Date("2026-01-01T00:00:00Z");

test("phone archives versions once, rescans old calls, and survives Apple pruning", () => {
  const { add, at, db, dir, source } = fixture();
  try {
    add(1, null);
    expect(copyPhone(source, dir)).toBe(1);
    expect(copyPhone(source, dir)).toBe(0);
    const [before] = readPhone(since, undefined, { contacts: new Map(), dir });
    expect(before?.phoneCall?.seconds).toBeUndefined();
    db.run("update ZCALLRECORD set ZDURATION = 12.6");
    expect(copyPhone(source, dir)).toBe(1);
    add(2);
    expect(copyPhone(source, dir)).toBe(1);
    db.run("delete from ZCALLRECORD");
    expect(copyPhone(source, dir)).toBe(0);
    const calls = readPhone(since, undefined, { contacts: new Map(), dir });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      at,
      chat: "+15550000001",
      fromMe: true,
      phoneCall: { seconds: 13, video: false },
      sender: "me",
      text: "",
    });
    expect(calls[0]?.id).toBe(before?.id);
    const days = chatDays(calls, (s) =>
      s === "+15550000001" ? "person:friend" : null
    );
    // The synthetic owner is in Jakarta (UTC+7) on this date: a late UTC call belongs to the next local day.
    expect([...(days.get("person:friend")?.keys() ?? [])]).toEqual([
      "2026-10-02",
    ]);
    expect(SourceEvent.safeParse(calls[0]).success).toBe(true);
    expect(
      readPhone(new Date("2026-10-02T00:00:00Z"), undefined, {
        contacts: new Map(),
        dir,
      })
    ).toEqual([]);
    // The end is exclusive: a history month never takes the next month's calls.
    expect(
      readPhone(since, new Date(calls[0]?.at ?? ""), {
        contacts: new Map(),
        dir,
      })
    ).toEqual([]);
    const [firstCall] = calls;
    if (!firstCall) {
      throw new Error("expected call event");
    }
    expect(textOf(firstCall)).toContain("13 s");
    expect(
      chatPerson(calls, (s) => (s === "+15550000001" ? "person:friend" : null))
    ).toBe("person:friend");
  } finally {
    db.close();
  }
});

test("a call opens by its id, and no longer once deleted", () => {
  const { add, db, dir, source } = fixture();
  try {
    add(1);
    copyPhone(source, dir);
    const contacts = new Map<string, string>();
    const phone = {
      kind: "chat" as const,
      label: "Phone & FaceTime",
      messageAt: (id: string) => readPhoneCallAt(id, dir),
      name: "phone",
      read: (from: Date, before?: Date) =>
        readPhone(from, before, { contacts, dir }),
    };
    const id = "phone:+15550000001/call-1";
    const opened = findMessageIn(phone, id);
    expect(opened.found && opened.event).toMatchObject({
      id,
      phoneCall: { seconds: 13 },
    });
    expect(findMessageIn(phone, "phone:+15550000001/none").found).toBe(false);
    spyOn(corrections, "deletionsNow").mockReturnValue({
      ...NO_DELETIONS,
      refs: new Set([messageRefOf("phone", id)]),
    });
    expect(findMessageIn(phone, id).found).toBe(false);
  } finally {
    mock.restore();
    db.close();
  }
});

test("a long FaceTime call reads by its latest hangup", () => {
  const { add, at, db, dir, source } = fixture();
  try {
    const seconds = (26 * HOUR) / 1000 + 1;
    add(1, seconds - 0.4, 1, 8, "com.apple.FaceTime");
    add(2, seconds);
    copyPhone(source, dir);
    // An older version of call 2 would qualify; its latest version no longer does.
    db.run("update ZCALLRECORD set ZDURATION = 1 where Z_PK = 2");
    copyPhone(source, dir);
    const readEnded = (from: Date, through: Date) =>
      readEndedPhoneCalls(from, through, dir, new Map());
    const hangup = Date.parse(at) + Math.round((seconds - 0.4) * 1000);
    const end = new Date(hangup);
    expect(readEnded(end, end).map((e) => e.id)).toEqual([
      "phone:+15550000001/call-1",
    ]);
    expect(readEnded(new Date(hangup + 1), new Date(hangup + DAY))).toEqual([]);
    expect(readEnded(new Date(hangup - DAY), new Date(hangup - 1))).toEqual([]);
  } finally {
    db.close();
  }
});

test("a call returning to an earlier payload still becomes the latest version", () => {
  const { add, db, dir, source } = fixture();
  try {
    add(1, 0);
    expect(copyPhone(source, dir)).toBe(1);
    db.run("update ZCALLRECORD set ZDURATION = 60");
    expect(copyPhone(source, dir)).toBe(1);
    db.run("update ZCALLRECORD set ZDURATION = 0");
    expect(copyPhone(source, dir)).toBe(1);
    expect(copyPhone(source, dir)).toBe(0);
    expect(
      readPhone(since, undefined, { contacts: new Map(), dir })[0]?.phoneCall
        ?.seconds
    ).toBe(0);
    const archive = new Database(join(dir, "phone.sqlite"), { readonly: true });
    expect(archive.query("select count(*) as n from calls").get()).toEqual({
      n: 3,
    });
    archive.close();
  } finally {
    db.close();
  }
});

test("capture-atomic-media-recopy: phone copy rolls back on mid-transaction failure and retries cleanly without duplicates", () => {
  const { add, db, dir, source } = fixture();
  try {
    add(1, 30);
    add(2, 45);
    const archive = openPhone(dir);
    archive.run(
      "create trigger fail_second before insert on calls when (select count(*) from calls) = 1 begin select raise(abort, 'simulated crash'); end"
    );
    archive.close();
    expect(() => copyPhone(source, dir)).toThrow("simulated crash");
    const afterFail = openPhone(dir);
    expect(
      afterFail
        .query<{ n: number }, []>("select count(*) as n from calls")
        .get()
    ).toEqual({ n: 0 });
    afterFail.run("drop trigger fail_second");
    afterFail.close();
    expect(copyPhone(source, dir)).toBe(2);
    expect(copyPhone(source, dir)).toBe(0);
  } finally {
    db.close();
  }
});

test("phone providers, call types, missing ends and fractional seconds keep their meanings", () => {
  const { add, db, dir, source } = fixture();
  try {
    add(1, 0, 0, 1, "com.apple.Telephony", 0);
    add(2, 0, 1, 16, "com.apple.FaceTime", 0);
    add(3, 0.2, 0, 8, "com.apple.FaceTime");
    add(4, null);
    add(5, 60, 1, 0, "net.whatsapp.WhatsApp");
    add(6, 60, 1, 1, "unknown");
    add(7, 60, 1, 1, null);
    copyPhone(source, dir);
    const calls = readPhone(since, undefined, { contacts: new Map(), dir });
    expect(calls.map((e) => e.phoneCall)).toEqual([
      { seconds: 0, video: false },
      { video: false },
      { seconds: 1, until: "2026-10-01T23:30:00.450Z", video: true },
      { video: false },
    ]);
    expect(calls[0]?.sender).toBe("+15550000001");
  } finally {
    db.close();
  }
});

test("joined participants define groups, Contacts only name handles, unresolved calls stay unresolved", () => {
  const { add, db, dir, source } = fixture();
  try {
    add(1);
    add(2);
    add(3);
    db.run(`insert into ZHANDLE values (1, '+15550000001'), (2, 'friend@example.test');
      insert into Z_2REMOTEPARTICIPANTHANDLES values (2, 2), (2, 1), (2, 1);
      update ZCALLRECORD set ZADDRESS = null where Z_PK = 3`);
    copyPhone(source, dir);
    const [one, group, unknown] = readPhone(since, undefined, {
      contacts: new Map([["550000001", "Friend"]]),
      dir,
    });
    expect(one?.chatName).toBe("Friend");
    expect(isPhoneGroup(one?.chat ?? "")).toBe(false);
    expect(isPhoneGroup(group?.chat ?? "")).toBe(true);
    expect(group?.chat).toBe('group:["+15550000001","friend@example.test"]');
    expect(unknown?.chat).toBe("unknown:call-3");
    if (!(one && group)) {
      throw new Error("expected call events");
    }
    expect(
      chatPerson([one], (s) => (s === "Friend" ? "person:wrong" : null))
    ).toBeNull();
    expect(chatDays([group], () => "person:friend").size).toBe(0);
  } finally {
    db.close();
  }
});

test("callsWith: a 1:1 call whose handle has the contact key asked, however the key's number was written; none for another", () => {
  const { add, dir, source } = fixture();
  add(1);
  copyPhone(source, dir);
  const read = (keys: string[]) =>
    readPhoneCallsWith(keys, since, new Date("2027-01-01T00:00:00Z"), {
      contacts: new Map(),
      dir,
    }).map((c) => c.chat);
  // `+1 555 000 0001` keys by its last digits, as an iMessage chat written that way does.
  expect(read([writtenContactKeyOf("+1 555 000 0001") ?? ""])).toEqual([
    "+15550000001",
  ]);
  expect(
    read(["ana@example.com", writtenContactKeyOf("+15550000002") ?? ""])
  ).toEqual([]);
});

test("capture-phone-calls-with-same-rows-windowed: callsWith reads only its window, with what was just copied", () => {
  const { add, dir, source } = fixture();
  add(1);
  copyPhone(source, dir);
  const key = writtenContactKeyOf("+15550000001");
  if (typeof key !== "string" || key === "") {
    throw new Error("missing contact key");
  }
  const read = () =>
    readPhoneCallsWith([key], since, new Date("2027-01-01T00:00:00Z"), { dir });
  expect(read()).toHaveLength(1);
  add(2);
  copyPhone(source, dir);
  expect(read()).toHaveLength(2);
  expect(
    readPhoneCallsWith([key], since, new Date("2026-10-01T23:30:00Z"), { dir })
  ).toEqual([]);
});

test("phone-calls-without-contacts-permission: a refused Contacts stamp leaves calls readable", () => {
  const { add, dir, source } = fixture();
  add(1);
  copyPhone(source, dir);
  const contactDir = join(APP_DATA, "AddressBook");
  mkdirSync(contactDir, { recursive: true });
  const file = join(contactDir, "AddressBook-v22.abcddb");
  const contacts = new Database(file);
  contacts.close();
  const readStamp = sqlite.readStoreStamp;
  const denied = spyOn(sqlite, "readStoreStamp").mockImplementation((path) => {
    if (path === file) {
      throw Object.assign(new Error("permission denied"), { code: "EACCES" });
    }
    return readStamp(path);
  });
  try {
    const key = writtenContactKeyOf("+15550000001");
    if (typeof key !== "string" || key === "") {
      throw new Error("missing contact key");
    }
    expect(
      readPhoneCallsWith([key], since, new Date("2027-01-01T00:00:00Z"), {
        dir,
      })
    ).toHaveLength(1);
  } finally {
    denied.mockRestore();
    rmSync(file, { force: true });
  }
});
