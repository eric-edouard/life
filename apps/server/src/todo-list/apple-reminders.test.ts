import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import {
  alarmAt,
  buildEventKitFields,
  parseRecurrence,
  reminders,
  unshared,
  validReminderId,
} from "./apple-reminders";
import {
  effectiveSectionMemberships,
  findNumericIdByUuid,
  findSectionUuid,
  readDeletedByUuids,
  readItems,
  readListSharing,
  readLists,
  readReminderInfo,
  readSections,
  resolveReminderUuid,
} from "./apple-reminders-store";

function makeFakeRemindersDb(): Database {
  const db = new Database(":memory:");
  db.run(`
    CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME TEXT);
    INSERT INTO Z_PRIMARYKEY (Z_ENT, Z_NAME)
    VALUES (1, 'REMCDAlarm'), (2, 'REMCDSharee'), (3, 'REMCDList'), (4, 'REMCDRecurrenceRule');

    CREATE TABLE ZREMCDBASELIST (
      Z_PK INTEGER PRIMARY KEY,
      Z_ENT INTEGER,
      ZNAME TEXT,
      ZCKIDENTIFIER TEXT,
      ZMARKEDFORDELETION INTEGER DEFAULT 0,
      ZISGROUP INTEGER DEFAULT 0,
      ZSHARINGSTATUS INTEGER DEFAULT 0,
      ZMEMBERSHIPSOFREMINDERSINSECTIONSASDATA TEXT
    );
    CREATE TABLE ZREMCDBASESECTION (
      Z_PK INTEGER PRIMARY KEY,
      ZDISPLAYNAME TEXT,
      ZLIST INTEGER,
      ZCKIDENTIFIER TEXT,
      ZMARKEDFORDELETION INTEGER DEFAULT 0
    );
    CREATE TABLE ZREMCDREMINDER (
      Z_PK INTEGER PRIMARY KEY,
      ZTITLE TEXT,
      ZNOTES TEXT,
      ZCOMPLETED INTEGER DEFAULT 0,
      ZFLAGGED INTEGER DEFAULT 0,
      ZPRIORITY INTEGER DEFAULT 0,
      ZISURGENTSTATEENABLEDFORCURRENTUSER INTEGER DEFAULT 0,
      ZDUEDATE REAL,
      ZDISPLAYDATEDATE REAL,
      ZALLDAY INTEGER DEFAULT 0,
      ZCREATIONDATE REAL,
      ZPARENTREMINDER INTEGER,
      ZLIST INTEGER,
      ZCKIDENTIFIER TEXT,
      ZMARKEDFORDELETION INTEGER DEFAULT 0,
      ZACCOUNT INTEGER DEFAULT 1
    );
    CREATE TABLE ZREMCDOBJECT (
      Z_PK INTEGER PRIMARY KEY,
      Z_ENT INTEGER,
      ZMARKEDFORDELETION INTEGER DEFAULT 0,
      ZLIST INTEGER,
      ZREMINDER INTEGER,
      ZREMINDER4 INTEGER,
      ZTRIGGER INTEGER
    );
  `);

  const memberships = JSON.stringify({
    memberships: [
      {
        groupID: "SEC-UUID-1",
        isObsolete: false,
        memberID: "2B4D9F1E-6A7C-4E8B-9D21-3C5E7F9A1B2C",
        modifiedOn: 100,
      },
    ],
  });
  db.run(
    `INSERT INTO ZREMCDBASELIST (Z_PK, Z_ENT, ZNAME, ZCKIDENTIFIER, ZISGROUP, ZSHARINGSTATUS, ZMEMBERSHIPSOFREMINDERSINSECTIONSASDATA)
     VALUES (1, 3, 'Errands', 'LIST-UUID-1', 0, 0, ?),
            (2, 3, 'Shared', 'LIST-UUID-2', 0, 0, NULL),
            (3, 3, 'Shared', 'GRP-UUID-1', 1, 0, NULL),
            (4, 3, 'StatusShared', 'LIST-UUID-4', 0, 2, NULL),
            (5, 3, 'Dup', 'LIST-UUID-5', 0, 0, NULL),
            (6, 3, 'Dup', 'LIST-UUID-6', 0, 0, NULL)`,
    [memberships]
  );
  db.run(
    `INSERT INTO ZREMCDBASESECTION (Z_PK, ZDISPLAYNAME, ZLIST, ZCKIDENTIFIER)
     VALUES (10, 'Today', 1, 'SEC-UUID-1')`
  );
  db.run(
    `INSERT INTO ZREMCDREMINDER (Z_PK, ZTITLE, ZNOTES, ZCOMPLETED, ZPRIORITY, ZISURGENTSTATEENABLEDFORCURRENTUSER, ZDUEDATE, ZALLDAY, ZLIST, ZCKIDENTIFIER, ZMARKEDFORDELETION)
     VALUES (412, 'Buy a lamp', 'the blue one', 0, 1, 1, 814352400, 0, 1, '2B4D9F1E-6A7C-4E8B-9D21-3C5E7F9A1B2C', 0),
            (413, 'Old task', NULL, 1, 0, 0, NULL, 0, 1, '3C5E7F9A-1B2C-4E8B-9D21-2B4D9F1E6A7C', 0),
            (414, 'Deleted task', NULL, 0, 0, 0, NULL, 0, 1, '4D6F8A0B-2C3D-4E8B-9D21-2B4D9F1E6A7C', 1)`
  );
  // One alarm + recurrence on #412, one sharee on list #2.
  db.run(
    `INSERT INTO ZREMCDOBJECT (Z_PK, Z_ENT, ZREMINDER, ZREMINDER4, ZLIST)
     VALUES (100, 1, 412, NULL, NULL), (101, 2, NULL, NULL, 2), (102, 4, NULL, 412, NULL)`
  );
  return db;
}

test("buildEventKitFields maps public fields, timed alarm, recurrence, and null clears", () => {
  expect(
    buildEventKitFields({
      due: "2026-10-16",
      notes: "-- n",
      priority: "high",
      recurrence: "monthly 6",
    })
  ).toEqual({
    allDay: true,
    due: "2026-10-16",
    notes: "-- n",
    priority: 1,
    recurrence: { daysOfMonth: [6], frequency: "monthly", interval: 1 },
  });
  expect(buildEventKitFields({ due: "2026-10-18 08:30" })).toEqual({
    alarm: "2026-10-18 08:30",
    allDay: false,
    due: "2026-10-18 08:30",
  });
  // Existing alarms stay untouched on edit.
  expect(buildEventKitFields({ due: "2026-10-18 08:30" }, true)).toEqual({
    allDay: false,
    due: "2026-10-18 08:30",
  });
  expect(
    buildEventKitFields({ due: null, notes: null, recurrence: "clear" })
  ).toEqual({
    clearDue: true,
    clearRecurrence: true,
    notes: "",
  });
  expect(alarmAt("2026-10-18 08:30")).toBe("2026-10-18 08:30");
  expect(alarmAt("2026-10-18")).toBeUndefined();
});

test("parseRecurrence handles Life's shorthand and JSON syntax", () => {
  expect(parseRecurrence("daily")).toEqual({ frequency: "daily", interval: 1 });
  expect(parseRecurrence("daily x2")).toEqual({
    frequency: "daily",
    interval: 2,
  });
  expect(parseRecurrence("weekly mon,wed")).toEqual({
    daysOfWeek: [2, 4],
    frequency: "weekly",
    interval: 1,
  });
  expect(parseRecurrence("monthly last-fri")).toEqual({
    daysOfWeek: [6],
    frequency: "monthly",
    interval: 1,
    weekNumbers: [-1],
  });
  expect(parseRecurrence("clear")).toBe("clear");
  expect(
    parseRecurrence(
      '{"frequency":"daily","interval":1,"end":"2026-10-23T23:59"}'
    )
  ).toEqual({ end: "2026-10-23T23:59", frequency: "daily", interval: 1 });
});

test("his list is watched on Reminders' store and its write-ahead log, never its shared memory file", () => {
  const named = reminders.watched?.named ?? (() => false);
  expect(named("Data-EED09E20-5169-48B0-924B-253EC8D0CA85.sqlite")).toBe(true);
  expect(named("Data-EED09E20-5169-48B0-924B-253EC8D0CA85.sqlite-wal")).toBe(
    true
  );
  expect(named("Data-EED09E20-5169-48B0-924B-253EC8D0CA85.sqlite-shm")).toBe(
    false
  );
  expect(named(".Data-EED09E20-5169-48B0-924B-253EC8D0CA85_SUPPORT")).toBe(
    false
  );
});

test("validReminderId accepts numeric ids and UUIDs and rejects flags or arbitrary strings", () => {
  expect(validReminderId("42")).toBe("42");
  expect(validReminderId("2B4D9F1E-6A7C-4E8B-9D21-3C5E7F9A1B2C")).toBe(
    "2B4D9F1E-6A7C-4E8B-9D21-3C5E7F9A1B2C"
  );
  for (const bad of ["--all", "12 --force", "list/task"]) {
    expect(() => validReminderId(bad)).toThrow("is not a Reminders id");
  }
});

test("a missing Reminders list entity is not a successful empty read", () => {
  const db = makeFakeRemindersDb();
  try {
    db.run("DELETE FROM ZREMCDBASELIST");
    expect(readLists(db)).toEqual([]);
    db.run("DELETE FROM Z_PRIMARYKEY WHERE Z_NAME = 'REMCDList'");
    expect(() => readLists(db)).toThrow("Missing Reminders list metadata");
  } finally {
    db.close();
  }
});

test("SQLite store reads lists, sections, sharing, items, info, and deleted reminders", () => {
  const db = makeFakeRemindersDb();
  try {
    expect(readLists(db).map((l) => ({ id: l.id, title: l.title }))).toEqual([
      { id: "5", title: "Dup" },
      { id: "6", title: "Dup" },
      { id: "1", title: "Errands" },
      { id: "2", title: "Shared" },
      { id: "4", title: "StatusShared" },
    ]);
    expect(readSections(db)).toEqual({ Errands: ["Today"] });
    expect(findSectionUuid(db, "Errands", "today")).toBe("SEC-UUID-1");

    const errandsSharing = readListSharing(db, "Errands");
    const sharedSharing = readListSharing(db, "Shared");
    const statusShared = readListSharing(db, "StatusShared");
    expect(errandsSharing && unshared(errandsSharing)).toBe(true);
    // Folder named 'Shared' is ignored; the real shared list is detected.
    expect(sharedSharing && unshared(sharedSharing)).toBe(false);
    // ZSHARINGSTATUS != 0 counts as shared even with zero sharee rows.
    expect(statusShared && unshared(statusShared)).toBe(false);
    // Duplicate list names fail closed.
    expect(readListSharing(db, "Dup")).toBeUndefined();
    expect(readListSharing(db, "Unknown")).toBeUndefined();

    const open = readItems(db, "1", false);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      completed: false,
      id: "412",
      list: "Errands",
      notes: "the blue one",
      priority: "high",
      recurrence: true,
      section: "Today",
      title: "Buy a lamp",
      urgent: true,
    });
    expect(readItems(db, "1", true)).toHaveLength(2);

    expect(readReminderInfo(db, "412")).toMatchObject({
      alarms: 1,
      completed: false,
      id: 412,
      list: "Errands",
      section: "Today",
      title: "Buy a lamp",
      urgent: true,
    });
    expect(resolveReminderUuid(db, "412")).toEqual({
      list: "Errands",
      uuid: "2B4D9F1E-6A7C-4E8B-9D21-3C5E7F9A1B2C",
    });
    expect(
      findNumericIdByUuid(db, "2B4D9F1E-6A7C-4E8B-9D21-3C5E7F9A1B2C")
    ).toBe(412);
    expect(
      readDeletedByUuids(db, ["4D6F8A0B-2C3D-4E8B-9D21-2B4D9F1E6A7C"]).map(
        (i) => ({ deleted: i.deleted, id: i.id, title: i.title })
      )
    ).toEqual([{ deleted: true, id: "414", title: "Deleted task" }]);
  } finally {
    db.close();
  }
});

test("effectiveSectionMemberships prefers newest non-obsolete entry", () => {
  expect(
    effectiveSectionMemberships({
      memberships: [
        { groupID: "old", isObsolete: false, memberID: "M1", modifiedOn: 10 },
        { groupID: "new", isObsolete: false, memberID: "M1", modifiedOn: 20 },
        { groupID: "gone", isObsolete: true, memberID: "M2", modifiedOn: 30 },
      ],
    })
  ).toEqual({ m1: "new" });
});
