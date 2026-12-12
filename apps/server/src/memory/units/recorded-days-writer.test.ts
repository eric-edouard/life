import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, DAY, iso } from "../../core/clock";
// biome-ignore lint/performance/noNamespaceImport: test spies on voiceServerMissing
import * as voiceServerCall from "../../sources/voice-server/voice-server-call";
import { RECORDED_DAYS } from "../store/memory-paths";
import { readRecordedDays, recordedDaysOf } from "./read-recorded-days";
import { writeRecordedDays } from "./recorded-days-writer";

test("the recorded days are the local days the stretches touch: one over midnight gives both, each day once", () => {
  expect(
    recordedDaysOf([
      {
        endAt: "2026-11-10T07:00:00.000Z",
        startAt: "2026-11-10T06:00:00.000Z",
      },
      {
        endAt: "2026-11-10T09:00:00.000Z",
        startAt: "2026-11-10T08:00:00.000Z",
      },
      // Two days on, from one noon to the next: both days, in any zone.
      {
        endAt: "2026-11-13T12:00:00.000Z",
        startAt: "2026-11-12T12:00:00.000Z",
      },
    ])
  ).toEqual(["2026-11-10", "2026-11-12", "2026-11-13"]);
});

test("recorded-days-keeps-closed-months: a night asks the voice server only from the month before the last night's, the closed months kept", async () => {
  const asked: string[] = [];
  const now = clock().getTime();
  const ask = (from: string, until: string) => {
    asked.push(from);
    return Promise.resolve({
      since: iso(now - 400 * DAY),
      stretches: [
        {
          endAt: iso(Date.parse(until) - 1000),
          startAt: iso(Date.parse(until) - 2000),
        },
      ],
    });
  };
  const set = spyOn(voiceServerCall, "voiceServerMissing").mockReturnValue(
    undefined
  );
  try {
    rmSync(RECORDED_DAYS, { force: true });
    await writeRecordedDays(ask);
    const first = asked.length;
    expect(first).toBeGreaterThan(12);
    const whole = readRecordedDays()?.days ?? [];
    asked.length = 0;
    await writeRecordedDays(ask);
    // About two months asked again, never the whole history; the older days kept as stored.
    expect(asked.length).toBeLessThanOrEqual(3);
    expect(readRecordedDays()?.days).toEqual(whole);
  } finally {
    set.mockRestore();
    rmSync(RECORDED_DAYS, { force: true });
  }
});
