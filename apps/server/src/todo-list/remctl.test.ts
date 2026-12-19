import { expect, test } from "bun:test";

import { alarmArgs, reminderArgs, reminders, restoreArgs } from "./remctl";

test("public fields go through EventKit, a timed reminder alerts at its time; section, urgent, subtasks and the link through the private helper", () => {
  expect(
    reminderArgs({ due: "2026-10-16", notes: "-- n", priority: "high" })
  ).toEqual({
    priv: [],
    pub: ["--notes=-- n", "--due=2026-10-16", "--priority=high"],
  });
  expect(reminderArgs({ recurrence: "monthly 6" }).pub).toEqual([
    "--recurrence=monthly 6",
  ]);
  // null clears the field (an edit); a missing field leaves it alone.
  expect(reminderArgs({ due: null, notes: null }).pub).toEqual([
    "--notes=",
    "--due=clear",
  ]);
  expect(reminderArgs({}).pub).toEqual([]);
  expect(
    reminderArgs({
      prompt: "Plan a trip & more",
      section: "Travel",
      subtasks: [
        { title: "Call" },
        { due: "2026-10-22", title: "Relancer si pas de réponse" },
        { due: "2026-10-22 09:00", title: "Rappeler" },
      ],
      urgent: true,
    }).priv
  ).toEqual([
    "--private",
    "--section=Travel",
    "--urgent",
    "--url=https://claude.ai/new?q=Plan%20a%20trip%20%26%20more",
    '--subtask={"title":"Call"}',
    '--subtask={"due":"2026-10-22","title":"Relancer si pas de réponse"}',
    '--subtask={"due":"2026-10-22 09:00","title":"Rappeler","alarm":"2026-10-22 09:00"}',
  ]);
});

test("a timed due alerts at its time, unless the reminder already has alarms (remctl moves those, his own stay)", () => {
  expect(alarmArgs("2026-10-18 08:30")).toEqual(["--alarm=2026-10-18 08:30"]);
  expect(alarmArgs("2026-10-18 08:30", true)).toEqual([]);
  expect(alarmArgs("2026-10-18")).toEqual([]);
  expect(alarmArgs(null)).toEqual([]);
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

test("restore passes --list only when a list is provided and rejects invalid ids", () => {
  expect(restoreArgs("42", "Work")).toEqual([
    "restore",
    "--private",
    "--list=Work",
    "--",
    "42",
  ]);
  expect(restoreArgs("42")).toEqual(["restore", "--private", "--", "42"]);
  expect(() => restoreArgs("--all", "Work")).toThrow("is not a Reminders id");
});
