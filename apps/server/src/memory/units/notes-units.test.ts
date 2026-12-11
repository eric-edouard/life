import { expect, test } from "bun:test";
import { DAY, daysBefore, HOUR } from "../../core/clock";
import { readAppleNotes } from "../../sources/notes/notes";
import { copyNotes } from "../../sources/notes/notes-copy";
import {
  noteData,
  notesFixture,
  runFixture,
} from "../../test-data/store-fixtures";
import { dayStart, localDate } from "../time/zone-store";
import { messageUnits } from "./build-units";
import { showFiles } from "./message-files";
import { applyRules } from "./unit-rules";
import { chatLines } from "./unit-words";

/** The units of the notes copied to `dir`, read since `since`, their files shown. */
const notesUnits = (since: Date, archive: string) =>
  messageUnits(
    showFiles(readAppleNotes(since, undefined, { archive }), new Map()),
    () => null
  );

test("two saves in a day are one unit of two lines, the same read from its start; files only where added, Apple's text of a table", () => {
  const { db, dir, now, save, source } = notesFixture();
  db.run(`insert into ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZTYPEUTI, ZMEDIA, ZSUMMARY) values
    (20, 5, 'A1', 'public.jpeg', 21, null), (22, 5, 'T1', 'com.apple.notes.table', null, 'Day Cost Mon 12')`);
  db.run(`insert into ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZFILENAME, ZACCOUNT6) values
    (21, 11, 'M1', 'IMG_1.jpeg', 103)`);
  const yesterday = dayStart(
    daysBefore(localDate(new Date(now).toISOString()), 1)
  );
  const agoS = (hour: number) =>
    (now - yesterday.getTime()) / 1000 - hour * 3600;
  const body = (text: string) =>
    noteData(`${text}\n￼￼`, [
      runFixture(text.length + 1),
      runFixture(1, { attachment: "A1" }),
      runFixture(1, { attachment: "T1" }),
    ]);
  save(1, body("Budget"), { agoS: agoS(10) });
  copyNotes(source, dir, now);
  save(1, body("Budget\nRent paid"), { agoS: agoS(11) });
  copyNotes(source, dir, now);
  const events = readAppleNotes(yesterday, undefined, { archive: dir });
  expect(events.map((e) => e.files)).toEqual([
    [{ mime: "image/jpeg", name: "IMG_1.jpeg", ref: "notes:A1" }],
    [],
  ]);
  const built = notesUnits(yesterday, dir);
  expect(built.map((b) => b.messages.map((m) => m.text))).toEqual([
    [
      "Budget\n[attachment: Day Cost Mon 12]\n[photo IMG_1.jpeg, not on this Mac]",
      "+ Rent paid",
    ],
  ]);
  const unit = built.map((b) => b.unit);
  expect(
    notesUnits(new Date(unit[0]?.start ?? ""), dir).map((b) => b.unit)
  ).toEqual(unit);
});

test("deletions on two days are two units, and a restore is dated when seen and read against the last live text", () => {
  const { db, dir, now, save, source } = notesFixture();
  for (const pk of [1, 2, 3]) {
    save(pk, noteData(`Note text ${pk}`), { agoS: 5 * 86_400 });
  }
  copyNotes(source, dir, now - 3 * DAY);
  db.run("delete from ZICCLOUDSYNCINGOBJECT where Z_PK = 1");
  copyNotes(source, dir, now - 2 * DAY);
  db.run("delete from ZICCLOUDSYNCINGOBJECT where Z_PK = 2");
  copyNotes(source, dir, now - DAY);
  save(1, noteData("Note text 1\nback"), { agoS: 5 * 86_400 });
  copyNotes(source, dir, now);
  const built = applyRules(notesUnits(new Date(now - 2.5 * DAY), dir));
  expect(built.map((b) => [b.unit.drop, b.messages[0]?.text])).toEqual([
    [undefined, "[deleted the note Note 1]"],
    [undefined, "[deleted the note Note 2]"],
    [undefined, "[restored the note Note 1]\n+ back"],
  ]);
  expect(built.at(-1)?.unit.start).toBe(new Date(now).toISOString());
});

test("two notes restored unchanged on two days are two units", () => {
  const { db, dir, now, save, source } = notesFixture();
  for (const pk of [1, 2, 3]) {
    save(pk, noteData(`Note text ${pk}`), { agoS: 5 * 86_400 });
  }
  copyNotes(source, dir, now - 4 * DAY);
  db.run("delete from ZICCLOUDSYNCINGOBJECT where Z_PK in (1, 2)");
  copyNotes(source, dir, now - 3 * DAY);
  save(1, noteData("Note text 1"), { agoS: 5 * 86_400 });
  copyNotes(source, dir, now - 2 * DAY);
  save(2, noteData("Note text 2"), { agoS: 5 * 86_400 });
  copyNotes(source, dir, now - DAY);
  const built = applyRules(notesUnits(new Date(now - 2.5 * DAY), dir));
  expect(built.map((b) => [b.unit.drop, b.messages[0]?.text])).toEqual([
    [undefined, "[restored the note Note 1]"],
    [undefined, "[restored the note Note 2]"],
  ]);
});

test("a shared note's lines are never his: extract reads them as an unknown speaker", () => {
  const { dir, now, save, source } = notesFixture();
  save(1, noteData("Groceries for the flat"), { shared: true });
  copyNotes(source, dir, now);
  const [unit] = messageUnits(
    readAppleNotes(new Date(now - HOUR), undefined, { archive: dir }),
    () => null
  );
  expect(unit && chatLines(unit, () => null).map((l) => l.speaker)).toEqual([
    "unknown:shared note",
  ]);
  expect(unit?.unit.stats.fromMe).toBe(0);
});
