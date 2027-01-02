import { expect, test } from "bun:test";

import {
  dueRingOf,
  nextRingOf,
  ReminderSchedule,
  zonedAt,
} from "./reminder-schedule";

// When a reminder rings: his wall times where he is, both clock changes, a trip the same day, a long sleep.

const PARIS = "Europe/Paris";
const BANGKOK = "Asia/Bangkok";
const at = (wall: string, zone = PARIS) =>
  Temporal.PlainDateTime.from(wall).toZonedDateTime(zone);
const ringAfter = (s: unknown, last: string, zone = PARIS, lastZone = zone) =>
  nextRingOf(ReminderSchedule.parse(s), zone, at(last, lastZone))
    ?.toPlainDateTime()
    .toString();
/** The next `n` rings, each after the one before. */
const run = (s: unknown, last: string, n: number, zone = PARIS) => {
  const out: string[] = [];
  let from = at(last, zone);
  for (let i = 0; i < n; i += 1) {
    const ring = nextRingOf(ReminderSchedule.parse(s), zone, from);
    if (!ring) break;
    out.push(ring.toString({ smallestUnit: "minute", timeZoneName: "never" }));
    from = ring;
  }
  return out;
};
const daily = (hm: string) => ({
  at: `2026-01-01T${hm}`,
  every: { n: 1, unit: "day" },
});

test("once, daily, on named days, every other week, the first Monday, the last day, twice a day", () => {
  expect(ringAfter({ at: "2026-12-24T09:00" }, "2026-12-23T10:00")).toBe(
    "2026-12-24T09:00:00"
  );
  expect(
    ringAfter({ at: "2026-12-24T09:00" }, "2026-12-24T09:00")
  ).toBeUndefined();
  expect(ringAfter(daily("09:00"), "2026-12-23T10:00")).toBe(
    "2026-12-24T09:00:00"
  );
  // Not on weekends: Friday's is followed by Monday's.
  expect(
    ringAfter(
      { ...daily("09:00"), days: ["mon", "tue", "wed", "thu", "fri"] },
      "2026-12-25T09:00"
    )
  ).toBe("2026-12-28T09:00:00");
  expect(
    run(
      {
        at: "2026-12-24T09:00",
        days: ["tue", "thu"],
        every: { n: 2, unit: "week" },
      },
      "2026-12-23T10:00",
      4
    ).map((r) => r.slice(0, 10))
  ).toEqual(["2026-12-24", "2027-01-05", "2027-01-07", "2027-01-19"]);
  expect(
    run(
      {
        at: "2026-12-01T09:00",
        days: ["mon"],
        every: { n: 1, unit: "month" },
        monthDays: [1, 2, 3, 4, 5, 6, 7],
      },
      "2026-12-23T10:00",
      2
    ).map((r) => r.slice(0, 10))
  ).toEqual(["2027-01-04", "2027-02-01"]);
  expect(
    ringAfter(
      {
        at: "2027-01-01T09:00",
        every: { n: 1, unit: "month" },
        monthDays: [-1],
      },
      "2027-02-01T10:00"
    )
  ).toBe("2027-02-28T09:00:00");
  expect(
    ringAfter(
      { at: "2027-01-31T09:00", every: { n: 1, unit: "month" } },
      "2027-02-01T10:00"
    )
  ).toBe("2027-02-28T09:00:00");
  expect(
    run({ ...daily("08:00"), times: ["21:00", "08:00"] }, "2026-12-23T10:00", 3)
  ).toEqual([
    "2026-12-23T21:00+01:00",
    "2026-12-24T08:00+01:00",
    "2026-12-24T21:00+01:00",
  ]);
  expect(
    ringAfter(
      { at: "2024-02-29T09:00", every: { n: 1, unit: "year" } },
      "2026-12-23T10:00"
    )
  ).toBe("2027-02-28T09:00:00");
});

test("every minute has no cap; between hours it starts again each day; it stops at its end", () => {
  const minute = {
    at: "2026-12-23T10:00:00Z",
    every: { n: 1, unit: "minute" },
  };
  expect(ringAfter(minute, "2026-12-23T11:00")).toBe("2026-12-23T11:01:00");
  const office = {
    at: "2026-12-23T00:00",
    between: { from: "09:00", to: "17:00" },
    days: ["mon", "tue", "wed", "thu", "fri"],
    every: { n: 3, unit: "hour" },
  };
  expect(run(office, "2026-12-25T11:00", 3)).toEqual([
    "2026-12-25T12:00+01:00",
    "2026-12-25T15:00+01:00",
    "2026-12-28T09:00+01:00",
  ]);
  expect(
    ringAfter(
      { ...daily("09:00"), until: "2026-12-24T23:59" },
      "2026-12-24T09:00:03"
    )
  ).toBeUndefined();
});

test("both clock changes: a 2:30 that does not exist rings once at 3:30, one that exists twice rings once, and nine stays nine", () => {
  // Paris, 28 Mar 2027: 2:00 becomes 3:00.
  expect(run(daily("02:30"), "2027-03-27T12:00", 2)).toEqual([
    "2027-03-28T03:30+02:00",
    "2027-03-29T02:30+02:00",
  ]);
  expect(
    run({ ...daily("02:30"), times: ["02:30", "03:15"] }, "2027-03-27T12:00", 3)
  ).toEqual([
    "2027-03-28T03:15+02:00",
    "2027-03-28T03:30+02:00",
    "2027-03-29T02:30+02:00",
  ]);
  expect(run(daily("09:00"), "2027-03-27T08:00", 2)).toEqual([
    "2027-03-27T09:00+01:00",
    "2027-03-28T09:00+02:00",
  ]);
  // Paris, 31 Oct 2027: 3:00 becomes 2:00 again.
  expect(run(daily("02:30"), "2027-10-30T12:00", 2)).toEqual([
    "2027-10-31T02:30+02:00",
    "2027-11-01T02:30+01:00",
  ]);
  // Hours count real time through it.
  expect(
    run(
      { at: "2027-10-31T00:30", every: { n: 1, unit: "hour" } },
      "2027-10-31T01:00",
      3
    )
  ).toEqual([
    "2027-10-31T01:30+02:00",
    "2027-10-31T02:30+02:00",
    "2027-10-31T02:30+01:00",
  ]);
  // "In 20 minutes", said in the hour that comes twice.
  expect(
    nextRingOf(
      { at: "2027-10-31T01:05:00.000Z" },
      PARIS,
      zonedAt("2027-10-31T00:45:00.000Z", PARIS)
    )?.toString({ smallestUnit: "minute", timeZoneName: "never" })
  ).toBe("2027-10-31T02:05+01:00");
});

test("a trip the same day: no second nine going west; a nine passed over going east is due at once; a duration does not move", () => {
  const nine = ReminderSchedule.parse(daily("09:00"));
  // Rang in Bangkok at 9; in Paris the same morning it is 4.
  const rang = at("2026-12-23T09:00:04", BANGKOK);
  const paris = zonedAt("2026-12-23T03:00:00Z", PARIS);
  expect(dueRingOf(nine, rang, paris)).toBeUndefined();
  expect(nextRingOf(nine, PARIS, rang)?.toString()).toBe(
    "2026-12-24T09:00:00+01:00[Europe/Paris]"
  );
  // Set in Paris at 1 in the morning, he lands where it is already 14:00.
  const landed = at("2026-12-23T14:00", BANGKOK);
  expect(dueRingOf(nine, at("2026-12-22T09:00:02"), landed)?.toString()).toBe(
    "2026-12-23T09:00:00+07:00[Asia/Bangkok]"
  );
  const inTwenty = { at: "2026-12-23T03:20:00.000Z" };
  expect(nextRingOf(inTwenty, BANGKOK, paris)?.toInstant().toString()).toBe(
    "2026-12-23T03:20:00Z"
  );
});

test("after a long sleep only the newest missed ring is due", () => {
  const woof = ReminderSchedule.parse({
    at: "2026-12-01T10:00:00Z",
    every: { n: 1, unit: "minute" },
  });
  const now = at("2026-12-23T10:00:30");
  const started = performance.now();
  expect(
    dueRingOf(woof, at("2026-12-01T12:00"), now)?.toPlainDateTime().toString()
  ).toBe("2026-12-23T10:00:00");
  expect(performance.now() - started).toBeLessThan(2000);
  expect(
    dueRingOf(
      ReminderSchedule.parse(daily("09:00")),
      at("2026-12-10T09:00"),
      now
    )
      ?.toPlainDate()
      .toString()
  ).toBe("2026-12-23");
});

test("a schedule that means nothing is refused; one that never rings has no next", () => {
  for (const bad of [
    { at: "2026-12-24T09:00+01:00" },
    { at: "2026-13-24T09:00" },
    { at: "2026-12-24T09:00", days: ["mon"] },
    { ...daily("09:00"), between: { from: "09:00", to: "17:00" } },
    {
      at: "2026-12-24T09:00",
      between: { from: "22:00", to: "06:00" },
      every: { n: 1, unit: "hour" },
    },
    { at: "2026-12-24T09:00:00Z", every: { n: 1, unit: "day" } },
  ]) {
    expect(ReminderSchedule.safeParse(bad).success).toBe(false);
  }
  expect(
    ringAfter(
      {
        at: "2026-02-01T09:00",
        every: { n: 12, unit: "month" },
        monthDays: [30],
      },
      "2026-12-23T10:00"
    )
  ).toBeUndefined();
});

// Regression case `reminder-skipped-hour-rang-twice`: 02:30 rang in Tokyo; in Paris that night 02:30 is skipped and falls at 03:30.
test("a time in spring's skipped hour rings once, whatever zone he lands in", () => {
  const rang = at("2027-03-28T02:30", "Asia/Tokyo");
  const once = ReminderSchedule.parse({ at: "2027-03-28T02:30" });
  expect(nextRingOf(once, PARIS, rang)).toBeUndefined();
  expect(
    nextRingOf(ReminderSchedule.parse(daily("02:30")), PARIS, rang)?.toString()
  ).toBe("2027-03-29T02:30:00+02:00[Europe/Paris]");
  // Never rung, it still rings an hour later than it says.
  const now = at("2027-03-28T03:31");
  expect(dueRingOf(once, at("2027-03-27T20:00"), now)?.toString()).toBe(
    "2027-03-28T03:30:00+02:00[Europe/Paris]"
  );
});

// Regression case `reminder-second-autumn-hour-rang-late`: the first 02:30 was already behind him when he set it.
test("set in autumn's second two o'clock, half past two is the one ahead", () => {
  const set = zonedAt("2027-10-31T01:05:00Z", PARIS);
  const ahead = "2027-10-31T02:30:00+01:00[Europe/Paris]";
  for (const s of [
    { ...daily("02:30"), at: "2027-10-31T02:30" },
    { ...daily("02:30"), at: "2027-10-31T00:00", times: ["02:30"] },
    { at: "2027-10-31T02:30" },
  ].map((x) => ReminderSchedule.parse(x))) {
    expect(dueRingOf(s, set, set)).toBeUndefined();
    expect(nextRingOf(s, PARIS, set)?.toString()).toBe(ahead);
    const rang = dueRingOf(s, set, set.add({ minutes: 26 }));
    expect(rang?.toString()).toBe(ahead);
  }
  // Rung at the first, the second is no new time.
  expect(
    nextRingOf(
      ReminderSchedule.parse(daily("02:30")),
      PARIS,
      zonedAt("2027-10-31T00:30:00Z", PARIS)
    )
      ?.toPlainDate()
      .toString()
  ).toBe("2027-11-01");
});

// Regression case `reminder-every-ten-minutes-skipped-in-autumn`: past the first 02:00 it started again from the second 02:30.
test("every ten minutes started on the clock-change night keeps its steps through the repeated hour", () => {
  const s = ReminderSchedule.parse({
    at: "2027-10-31T02:30",
    every: { n: 10, unit: "minute" },
  });
  let from = zonedAt("2027-10-31T00:50:00Z", PARIS);
  const out = Array.from({ length: 6 }, () => {
    from = nextRingOf(s, PARIS, from) ?? from;
    return from.toInstant().toString().slice(11, 16);
  });
  expect(out).toEqual(["01:00", "01:10", "01:20", "01:30", "01:40", "01:50"]);
});
