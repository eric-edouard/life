import { Database } from "bun:sqlite";
import { describe, expect, it, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { parseJsonWith } from "../../core/json";
import {
  noteData,
  notesFixture,
  whatsappFixture,
} from "../../test-data/store-fixtures";
import { archiveCheckpointPath, archiveDb } from "../archive/archived";
import { copyNotes } from "../notes/notes-copy";
import { copyPhone } from "../phone/phone-copy";
import { toAppleS } from "../shared/normalize";
import { copyWhatsapp } from "../whatsapp/whatsapp-copy";

// One bounded slice a copier pass (F6), fresh rows first, a lap a changed store opens continued until it wraps, and an
// unchanged store with nothing open never opened. Made-up stores; slices of 4.

const callDurationSchema = z.object({ duration: z.number() });
const checkpointLapSchema = z.object({ lap: z.unknown().optional() });
const readLap = (path: string) =>
  parseJsonWith(readFileSync(path, "utf8"), checkpointLapSchema, "checkpoint")
    .lap;

const SLICE = 4;
const AT = Date.parse("2026-10-01T23:30:00Z");
const pksTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

/** A phone store (CallHistory) and the archive beside it: `add` a call by `Z_PK`, `edit` its duration. */
function phoneFixture() {
  const root = mkdtempSync(join(tmpdir(), "life-copier-"));
  const source = join(root, "CallHistory.storedata");
  const db = new Database(source);
  db.run(`create table ZCALLRECORD (Z_PK integer primary key, ZUNIQUE_ID text, ZDATE real, ZADDRESS text,
      ZORIGINATED integer, ZANSWERED integer, ZDURATION real, ZCALLTYPE integer, ZSERVICE_PROVIDER text);
    create table ZHANDLE (Z_PK integer, ZVALUE text);
    create table Z_2REMOTEPARTICIPANTHANDLES (Z_2REMOTEPARTICIPANTCALLS integer, Z_4REMOTEPARTICIPANTHANDLES integer)`);
  const add = (pk: number, atMs = AT + pk * 60_000) =>
    db.run(
      "insert into ZCALLRECORD values (?, ?, ?, '+15550000001', 1, 1, 10, 1, 'com.apple.Telephony')",
      [pk, `call-${pk}`, toAppleS(atMs)]
    );
  const edit = (pk: number, duration: number) =>
    db.run("update ZCALLRECORD set ZDURATION = ? where Z_PK = ?", [
      duration,
      pk,
    ]);
  const dir = join(root, "archive");
  const copy = () => copyPhone(source, dir, new Date(AT), SLICE);
  const versions = () => {
    const archive = new Database(archiveDb("phone", dir), { readonly: true });
    try {
      return archive
        .query<{ id: string; payload: string }, []>(
          "select id, payload from calls order by rowid"
        )
        .all()
        .map((r) => [
          r.id,
          parseJsonWith(r.payload, callDurationSchema, "phone call payload")
            .duration,
        ]);
    } finally {
      archive.close();
    }
  };
  return { add, copy, db, dir, edit, source, versions };
}

test("capture-copier-one-slice-per-pass: a backlog of 3 slices takes 3 passes, one slice each, then nothing", () => {
  const phone = phoneFixture();
  for (const pk of pksTo(3 * SLICE)) {
    phone.add(pk);
  }
  expect([phone.copy(), phone.copy(), phone.copy(), phone.copy()]).toEqual([
    SLICE,
    SLICE,
    SLICE,
    0,
  ]);
  const notes = notesFixture();
  for (const pk of pksTo(3 * SLICE)) {
    notes.save(pk, noteData(`note ${pk}`));
  }
  const copyNote = () => copyNotes(notes.source, notes.dir, notes.now, SLICE);
  expect([copyNote(), copyNote(), copyNote(), copyNote()]).toEqual([
    SLICE,
    SLICE,
    SLICE,
    0,
  ]);
});

test("capture-unchanged-poll-opens-no-store: once nothing is open, an unchanged store is never opened again", () => {
  const phone = phoneFixture();
  phone.add(1);
  expect(phone.copy()).toBe(1);
  chmodSync(phone.source, 0o000);
  try {
    expect(phone.copy()).toBe(0);
  } finally {
    chmodSync(phone.source, 0o644);
  }
  // The rejecting case: a changed store is opened, and its refusal shows.
  phone.add(2);
  chmodSync(phone.source, 0o000);
  try {
    expect(() => phone.copy()).toThrow();
  } finally {
    chmodSync(phone.source, 0o644);
  }
});

test("capture-phone-late-synced-and-old-edit-archived: a call synced late with an old date lands; an edit to an old call lands within one lap", () => {
  const phone = phoneFixture();
  for (const pk of pksTo(2 * SLICE)) {
    phone.add(pk);
  }
  phone.copy();
  phone.copy();
  phone.add(100, AT - 365 * 86_400_000);
  expect(phone.copy()).toBe(1);
  // The lap the edit opens reads the store a slice a pass, whatever the stamp does meanwhile.
  phone.edit(2 * SLICE, 99);
  expect(phone.copy()).toBe(0);
  expect(phone.copy()).toBe(1);
  expect(phone.versions().at(-1)).toEqual([`call-${2 * SLICE}`, 99]);
});

test("capture-open-lap-continues-without-stamp-change: an unchanged stamp never hides an open lap", () => {
  const phone = phoneFixture();
  for (const pk of pksTo(3 * SLICE)) {
    phone.add(pk);
  }
  for (const _ of [1, 2, 3]) {
    phone.copy();
  }
  phone.edit(3 * SLICE, 42);
  const checkpoint = archiveCheckpointPath("phone", phone.dir);
  // Pass 1 opens the lap; passes 2 and 3 see the same stamp and still read on.
  expect([phone.copy(), phone.copy(), phone.copy()]).toEqual([0, 0, 1]);
  expect(readLap(checkpoint)).toBeDefined();
  // A full last slice leaves it open one more pass, which wraps it.
  expect(phone.copy()).toBe(0);
  expect(readLap(checkpoint)).toBeUndefined();
});

test("capture-notes-old-edit-time-and-delete-flip-archived: a note arriving with an old edit time, and a deletion with no edit, are archived", () => {
  const notes = notesFixture();
  const copy = () => copyNotes(notes.source, notes.dir, notes.now, SLICE);
  notes.save(1, noteData("first"));
  expect(copy()).toBe(1);
  notes.save(2, noteData("synced late"), { agoS: 365 * 86_400 });
  expect(copy()).toBe(1);
  notes.db.run(
    "update ZICCLOUDSYNCINGOBJECT set ZMARKEDFORDELETION = 1 where Z_PK = 1"
  );
  expect(copy()).toBe(1);
});

test("capture-whatsapp-fresh-row-first-pass: a message arriving behind a 3-slice lap lands in the very next pass", () => {
  const { add, dir, now, source } = whatsappFixture();
  const bridges = join(source, "no-bridges");
  const copy = (ms: number) =>
    copyWhatsapp(
      source,
      dir,
      now + ms,
      false,
      archiveCheckpointPath("whatsapp", dir),
      bridges,
      SLICE
    ).messages;
  for (const pk of pksTo(3 * SLICE)) {
    add(pk, `m${pk}`, 0, `text ${pk}`, 600 - pk);
  }
  for (const pass of [0, 1, 2, 3]) {
    copy(pass);
  }
  // The new message changes the store, which opens a 3-slice overlap lap: fresh rows still go first.
  add(100, "fresh", 0, "new", 5);
  expect(copy(5000)).toBe(1);
  expect(readLap(archiveCheckpointPath("whatsapp", dir))).toBeDefined();
});

test("two copiers sharing one archive both move in one round, one with a backlog", () => {
  const phone = phoneFixture();
  for (const pk of pksTo(3 * SLICE)) {
    phone.add(pk);
  }
  const notes = notesFixture();
  notes.save(1, noteData("one"));
  expect([
    phone.copy(),
    copyNotes(notes.source, phone.dir, notes.now, SLICE),
  ]).toEqual([SLICE, 1]);
});

/** Makes every insert into `table` of the archive store at `path` abort until the returned function lifts it. */
function abortInserts(path: string, table: string) {
  const db = new Database(path);
  db.run(
    `create trigger crash before insert on ${table} begin select raise(abort, 'crash'); end`
  );
  return () => {
    db.run("drop trigger crash");
    db.close();
  };
}

test("capture-copier-resumes-after-crash-without-replay: a pass that dies mid-slice commits nothing, and the next re-reads only that slice", () => {
  const phone = phoneFixture();
  for (const pk of pksTo(2 * SLICE)) {
    phone.add(pk);
  }
  expect(phone.copy()).toBe(SLICE);
  const lift = abortInserts(archiveDb("phone", phone.dir), "calls");
  expect(() => phone.copy()).toThrow("crash");
  lift();
  expect([phone.copy(), phone.copy()]).toEqual([SLICE, 0]);
  expect(new Set(phone.versions().map(([id]) => id)).size).toBe(2 * SLICE);
  expect(phone.versions()).toHaveLength(2 * SLICE);

  const { add, dir, now, source } = whatsappFixture();
  const copy = (ms: number) =>
    copyWhatsapp(
      source,
      dir,
      now + ms,
      false,
      archiveCheckpointPath("whatsapp", dir),
      join(source, "no-bridges"),
      SLICE
    ).messages;
  for (const pk of pksTo(2 * SLICE)) {
    add(pk, `m${pk}`, 0, `text ${pk}`, 600 - pk);
  }
  expect(copy(0)).toBe(SLICE);
  const liftWhatsapp = abortInserts(archiveDb("whatsapp", dir), "messages");
  expect(() => copy(1)).toThrow("crash");
  liftWhatsapp();
  expect([copy(2), copy(3), copy(4)]).toEqual([SLICE, 0, 0]);
});

const malformedPhoneFixture = (): ReturnType<typeof phoneFixture> => {
  const phone = phoneFixture();
  const pks = pksTo(2 * SLICE);
  for (const pk of pks) {
    phone.add(pk);
  }
  phone.db.run(
    "update ZCALLRECORD set ZUNIQUE_ID = '' where Z_PK = 1; update ZCALLRECORD set ZUNIQUE_ID = null where Z_PK = 2; update ZCALLRECORD set ZDURATION = -1 where Z_PK = 3"
  );
  return phone;
};

describe("malformed phone rows", () => {
  it("capture-phone-malformed-rows-advance: invalid ids and durations never poison either slice", () => {
    const phone = malformedPhoneFixture();
    const last = 2 * SLICE;
    const editedDuration = 22;
    expect([phone.copy(), phone.copy(), phone.copy()]).toStrictEqual([
      1,
      SLICE,
      0,
    ]);
    expect(phone.versions().map(([id]) => id)).toStrictEqual(
      pksTo(last)
        .slice(SLICE - 1)
        .map((pk) => `call-${pk}`)
    );
    phone.edit(last, editedDuration);
    expect([phone.copy(), phone.copy(), phone.copy()]).toStrictEqual([0, 1, 0]);
    expect(phone.versions().at(-1)).toStrictEqual([
      `call-${last}`,
      editedDuration,
    ]);
    phone.db.close();
  });
});
