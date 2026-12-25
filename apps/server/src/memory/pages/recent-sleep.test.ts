import { expect, test } from "bun:test";

import { nightsOf } from "../../sources/health/apple-health";
import { NO_DELETIONS } from "../corrections/deletions";
import { dayUnitId } from "../units/unit-ids";
import { recentSleepOf } from "./recent-sleep";

const now = new Date("2024-02-02T15:00:00Z");
const sleep = (startAt: string, endAt: string) => {
  const [event] = nightsOf([
    { id: startAt, kind: "sleep", stage: "asleep", startAt, endAt },
  ]);
  if (!event) throw new Error("Missing sleep fixture");
  return event;
};
const night = sleep("2024-02-01T22:00:00Z", "2024-02-02T05:30:00Z");
test("a later nap leaves the night visible and neither proves a wake time", () => {
  const nap = sleep("2024-02-02T13:00:00Z", "2024-02-02T13:25:00Z");
  const text = recentSleepOf([night, nap], now, NO_DELETIONS);
  expect(text).toContain("slept 7 h 30 min");
  expect(text).toContain("slept 25 min");
  expect(text).toContain("wake unconfirmed");
});
test("no stale, future, unrelated or deleted measurements", () => {
  expect(
    recentSleepOf(
      [
        sleep("2024-01-31T23:00:00Z", "2024-02-01T06:00:00Z"),
        sleep("2024-02-02T14:00:00Z", "2024-02-02T16:00:00Z"),
        { ...night, id: "workout" },
      ],
      now,
      NO_DELETIONS
    )
  ).toBe("");
  for (const ref of [dayUnitId(night), night.id]) {
    expect(
      recentSleepOf([night], now, { ...NO_DELETIONS, refs: new Set([ref]) })
    ).toBe("");
  }
});
