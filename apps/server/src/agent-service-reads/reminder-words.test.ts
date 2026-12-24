import { expect, test } from "bun:test";

import { ReminderSchedule } from "./reminder-schedule";
import { repeatWordsOf } from "./reminder-words";

// What his phone says a repeating reminder does.

const at = "2026-12-24T09:00";
const every = (unit: string, n = 1) => ({ at, every: { n, unit } });
const days = (first: number) => Array.from({ length: 7 }, (_, i) => first + i);

test.each([
  [every("day"), "Every day at {09:00}"],
  [
    { ...every("day"), days: ["fri", "mon", "tue", "wed", "thu"] },
    "Weekdays at {09:00}",
  ],
  [{ ...every("day"), days: ["sun", "sat"] }, "Weekends at {09:00}"],
  [every("day", 2), "Every other day at {09:00}"],
  [every("day", 10), "Every 10 days at {09:00}"],
  [
    { ...every("day"), times: ["21:00", "09:00"] },
    "Every day at {09:00} and {21:00}",
  ],
  [every("week"), "Every Thursday at {09:00}"],
  [every("week", 2), "Every other week on Thursday at {09:00}"],
  [
    { ...every("week"), days: ["thu", "mon"] },
    "Every Monday and Thursday at {09:00}",
  ],
  [
    { ...every("week", 2), days: ["mon"] },
    "Every other week on Monday at {09:00}",
  ],
  [every("month"), "Every month on the 24th at {09:00}"],
  [
    { ...every("month"), monthDays: [-1] },
    "Every month on the last day at {09:00}",
  ],
  [
    { ...every("day"), monthDays: [1, 15] },
    "Every month on the 1st and 15th at {09:00}",
  ],
  [
    { ...every("month"), days: ["mon"], monthDays: days(1) },
    "Every month on the first Monday at {09:00}",
  ],
  [
    { ...every("month"), days: ["fri"], monthDays: days(-7) },
    "Every month on the last Friday at {09:00}",
  ],
  [every("year"), "Every year on 24 December at {09:00}"],
  [every("minute"), "Every minute"],
  [every("minute", 20), "Every 20 minutes"],
  [
    {
      at: "2026-12-24T09:00:00Z",
      between: { from: "09:00", to: "18:00" },
      days: ["mon", "tue"],
      every: { n: 2, unit: "hour" },
    },
    "Every 2 hours, Monday and Tuesday from {09:00} to {18:00}",
  ],
  [
    { ...every("day"), until: "2027-01-05T00:00" },
    "Every day at {09:00}, until 5 Jan",
  ],
  [{ at }, undefined],
])("%j", (schedule, words) => {
  const said = repeatWordsOf(ReminderSchedule.parse(schedule), null);
  expect([said]).toEqual([words]);
});

test("a time that belongs to a place names it", () => {
  expect(
    repeatWordsOf(ReminderSchedule.parse(every("day")), "America/New_York")
  ).toBe("Every day at {09:00}, New York time");
});
