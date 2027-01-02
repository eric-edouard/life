import { Database } from "bun:sqlite";
import { describe, expect, it, test } from "bun:test";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { HOUR } from "../../core/clock";
import {
  noteData,
  notesFixture,
  runFixture,
} from "../../test-data/store-fixtures";
import { readAppleNotes } from "./notes";
import { copyNotes, listNotes, NOTES_PAGE, noteBody } from "./notes-copy";

const versions = (dir: string) =>
  new Database(join(dir, "notes.sqlite"))
    .query<{ deleted: number; note: string; text: string }, []>(
      "select note, text, deleted from versions order by rowid"
    )
    .all();

test("a body is read from gzip and old zlib, checklist lines marked by UTF-16 runs, attachments by id", () => {
  const text = "Shop 🛒\nMilk\nEggs\n￼\nend";
  const runs = [
    runFixture(8),
    runFixture(5, { done: 1 }),
    runFixture(5, { done: 0 }),
    runFixture(1, { attachment: "A1" }),
    runFixture(5),
  ];
  const body = {
    attachments: ["A1"],
    text: "Shop 🛒\n[x] Milk\n[ ] Eggs\n\nend",
  };
  expect(noteBody(noteData(text, runs))).toStrictEqual(body);
  expect(noteBody(noteData(text, runs, deflateSync))).toStrictEqual(body);
});

test("a new note, an edit, a tick and a save that changes nothing each make the versions they should", () => {
  const { dir, now, save, source } = notesFixture();
  save(
    1,
    noteData("Plan\nCall Ana", [runFixture(5), runFixture(8, { done: 0 })])
  );
  expect(copyNotes(source, dir, now)).toBe(1);
  expect(copyNotes(source, dir, now + 5000)).toBe(0);
  save(
    1,
    noteData("Plan\nCall Ana", [runFixture(5), runFixture(8, { done: 1 })]),
    {
      agoS: 300,
    }
  );
  expect(copyNotes(source, dir, now + 10_000)).toBe(1);
  // A pin or a move changes the edit time, not the text.
  save(
    1,
    noteData("Plan\nCall Ana", [runFixture(5), runFixture(8, { done: 1 })]),
    {
      agoS: 200,
    }
  );
  expect(copyNotes(source, dir, now + 15_000)).toBe(0);
  save(1, noteData("Plan\nCall Ana\nBook flight"), { agoS: 180 });
  expect(copyNotes(source, dir, now + 20_000)).toBe(1);
  expect(versions(dir).map((v) => v.text)).toStrictEqual([
    "Plan\n[ ] Call Ana",
    "Plan\n[x] Call Ana",
    "Plan\nCall Ana\nBook flight",
  ]);
});

test("a note being typed is archived once it has been quiet for 2 minutes", () => {
  const { dir, now, save, source } = notesFixture();
  save(1, noteData("Draft"), { agoS: 30 });
  expect(copyNotes(source, dir, now)).toBe(0);
  expect(copyNotes(source, dir, now + 89_000)).toBe(0);
  expect(copyNotes(source, dir, now + 91_000)).toBe(1);
});

test("locked and not-downloaded notes leave nothing in the archive and are never taken for deleted", () => {
  const { db, dir, now, save, source } = notesFixture();
  save(1, noteData("Bank codes"), { locked: 1 });
  save(2, null);
  db.run(
    "update ZICCLOUDSYNCINGOBJECT set ZNEEDSINITIALFETCHFROMCLOUD = 1, ZMODIFICATIONDATE1 = null where Z_PK = 2"
  );
  save(3, noteData("Groceries"), { shared: true });
  expect(copyNotes(source, dir, now)).toBe(1);
  save(3, noteData("Groceries"), { locked: 1, shared: true });
  expect(copyNotes(source, dir, now + 5000)).toBe(0);
  expect(
    new Database(join(dir, "notes.sqlite"))
      .query("select note, shared, deleted from versions")
      .all()
  ).toStrictEqual([{ deleted: 0, note: "N3", shared: 1 }]);
});

test("a note moved to Recently Deleted, restored, then purged is deleted twice and keeps its last text", () => {
  const { db, dir, now, save, source } = notesFixture();
  save(1, noteData("Old flat keys"));
  save(2, noteData("Already binned"), { binned: true });
  expect(copyNotes(source, dir, now)).toBe(3);
  // Moving a note keeps its edit time.
  db.run("update ZICCLOUDSYNCINGOBJECT set ZFOLDER = 102 where Z_PK = 1");
  expect(copyNotes(source, dir, now + 5000)).toBe(1);
  db.run("update ZICCLOUDSYNCINGOBJECT set ZFOLDER = 101 where Z_PK = 1");
  expect(copyNotes(source, dir, now + 10_000)).toBe(1);
  db.run("delete from ZICCLOUDSYNCINGOBJECT where Z_PK = 1");
  expect(copyNotes(source, dir, now + 15_000)).toBe(1);
  expect(copyNotes(source, dir, now + 20_000)).toBe(0);
  expect(versions(dir)).toStrictEqual([
    { deleted: 0, note: "N1", text: "Old flat keys" },
    { deleted: 0, note: "N2", text: "Already binned" },
    { deleted: 1, note: "N2", text: "" },
    { deleted: 1, note: "N1", text: "" },
    { deleted: 0, note: "N1", text: "Old flat keys" },
    { deleted: 1, note: "N1", text: "" },
  ]);
  expect(
    new Database(join(dir, "notes.sqlite"))
      .query("select note, text from deleted order by deletedSeenAt")
      .all()
  ).toStrictEqual([
    { note: "N2", text: "Already binned" },
    { note: "N1", text: "Old flat keys" },
    { note: "N1", text: "Old flat keys" },
  ]);
});

test("more than 20 notes gone at once is a sign-out, not deletions: none is marked", () => {
  const { db, dir, now, save, source } = notesFixture();
  for (let pk = 10; pk < 31; pk += 1) {
    save(pk, noteData(`Note ${pk}`));
  }
  expect(copyNotes(source, dir, now)).toBe(21);
  db.run("delete from ZICCLOUDSYNCINGOBJECT where Z_ENT = 12");
  expect(copyNotes(source, dir, now + 5000)).toBe(0);
  save(10, noteData("Note 10"));
  // 20 gone is a few deletions.
  expect(copyNotes(source, dir, now + 10_000)).toBe(20);
});

test("an attachment is kept as its id, type, file in Notes' Media folder and Apple's text of it", () => {
  const { db, dir, now, save, source } = notesFixture();
  db.run(`insert into ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZTYPEUTI, ZMEDIA, ZOCRSUMMARY) values
    (20, 5, 'A1', 'public.jpeg', 21, 'RECEIPT 12 EUR')`);
  db.run(`insert into ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZFILENAME, ZGENERATION1, ZACCOUNT6) values
    (21, 11, 'M1', 'IMG_1.jpeg', '1_G', 103)`);
  save(
    1,
    noteData("Receipt\n￼", [runFixture(8), runFixture(1, { attachment: "A1" })])
  );
  copyNotes(source, dir, now);
  const [row] = new Database(join(dir, "notes.sqlite"))
    .query<{ files: string; text: string }, []>(
      "select text, files from versions"
    )
    .all();
  expect(row?.text).toBe("Receipt\n");
  expect(JSON.parse(row?.files ?? "")).toStrictEqual([
    {
      id: "A1",
      name: "IMG_1.jpeg",
      path: join(source, "Accounts/ACC/Media/M1/1_G/IMG_1.jpeg"),
      text: "RECEIPT 12 EUR",
      type: "public.jpeg",
    },
  ]);
});

test("a note gone from the store that comes back unchanged is live again", () => {
  const { db, dir, now, save, source } = notesFixture();
  save(1, noteData("Keys"));
  save(2, noteData("Other"));
  copyNotes(source, dir, now);
  db.run("delete from ZICCLOUDSYNCINGOBJECT where Z_PK = 1");
  expect(copyNotes(source, dir, now + 5000)).toBe(1);
  save(1, noteData("Keys"));
  expect(copyNotes(source, dir, now + 10_000)).toBe(1);
  expect(versions(dir).map((v) => v.deleted)).toStrictEqual([0, 0, 1, 0]);
});

test("an edit made just before the note goes to Recently Deleted is kept", () => {
  const { db, dir, now, save, source } = notesFixture();
  save(1, noteData("v1"));
  copyNotes(source, dir, now);
  save(1, noteData("v2 important"), { agoS: 30 });
  db.run("update ZICCLOUDSYNCINGOBJECT set ZFOLDER = 102 where Z_PK = 1");
  expect(copyNotes(source, dir, now + 200_000)).toBe(2);
  expect(versions(dir).map((v) => [v.text, v.deleted])).toStrictEqual([
    ["v1", 0],
    ["v2 important", 0],
    ["", 1],
  ]);
});

test("a version reads as what it changed: the first whole, an edit and a tick as − and + lines, a deletion, a long one whole, a shared one not his, the base from before the window", () => {
  const { db, dir, now, save, source } = notesFixture();
  const old = { agoS: 3 * 86_400 };
  save(
    1,
    noteData("Trip\nPassport\nTickets", [
      runFixture(5),
      runFixture(9, { done: 0 }),
      runFixture(7, { done: 0 }),
    ]),
    old
  );
  save(2, noteData("Shared list"), { ...old, shared: true });
  save(3, noteData("x".repeat(9000)), old);
  copyNotes(source, dir, now);
  save(
    1,
    noteData("Trip\nPassport\nTickets\nHotel", [
      runFixture(5),
      runFixture(9, { done: 1 }),
      runFixture(8, { done: 0 }),
      runFixture(5),
    ])
  );
  copyNotes(source, dir, now);
  db.run("update ZICCLOUDSYNCINGOBJECT set ZFOLDER = 102 where Z_PK = 1");
  copyNotes(source, dir, now + 5000);
  const shown = (since: number) =>
    readAppleNotes(new Date(since), undefined, { archive: dir }).map((e) => [
      e.chatName,
      e.text.length > 100 ? e.text.length : e.text,
      e.deleted === true ? "deleted" : e.sender,
    ]);
  expect(shown(0)).toStrictEqual([
    ["Note 1", "Trip\n[ ] Passport\n[ ] Tickets", "me"],
    ["Note 2 (shared)", "Shared list", "shared note"],
    ["Note 3", 9000, "me"],
    ["Note 1", "− [ ] Passport\n+ [x] Passport\n+ Hotel", "me"],
    ["Note 1", "[deleted the note Note 1]", "deleted"],
  ]);
  expect(shown(now - HOUR)).toStrictEqual(shown(0).slice(3));
});

test("a failed insert does not mark the note checked, so the next poll archives its version", () => {
  const { dir, now, save, source } = notesFixture();
  save(1, noteData("v1"));
  expect(copyNotes(source, dir, now)).toBe(1);
  save(1, noteData("v2 after retry"), { agoS: 300 });
  const archive = new Database(join(dir, "notes.sqlite"));
  try {
    archive.run(
      "create trigger block_version before insert on versions begin select raise(abort, 'synthetic note insert failure'); end"
    );
    expect(() => copyNotes(source, dir, now + 5000)).toThrow(
      "synthetic note insert failure"
    );
    archive.run("drop trigger block_version");
  } finally {
    archive.close();
  }
  expect(copyNotes(source, dir, now + 10_000)).toBe(1);
  expect(versions(dir).map((v) => v.text)).toStrictEqual([
    "v1",
    "v2 after retry",
  ]);
});

const EXTRA_NOTES = 3;

const pagedNotesFixture = (): ReturnType<typeof notesFixture> => {
  const fixture = notesFixture();
  for (let pk = 1; pk <= NOTES_PAGE + 2; pk += 1) {
    fixture.save(pk, noteData("locked"), { locked: 1 });
  }
  return fixture;
};
describe("capture-bounded-ingest", () => {
  it("notes release primary-key pages and sees a later page inserted while iterating", () => {
    const { source, save } = pagedNotesFixture();
    const db = new Database(join(source, "NoteStore.sqlite"));
    const notes = listNotes(db);
    try {
      const first = notes.next();
      expect(first.done === false ? first.value.pk : undefined).toBe(1);
      save(NOTES_PAGE + EXTRA_NOTES, noteData("locked"), { locked: 1 });
      const ids = Array.from(notes, (n) => n.pk);
      expect(ids).toHaveLength(NOTES_PAGE + EXTRA_NOTES - 1);
      expect(ids.at(-1)).toBe(NOTES_PAGE + EXTRA_NOTES);
    } finally {
      db.close();
    }
  });
});
