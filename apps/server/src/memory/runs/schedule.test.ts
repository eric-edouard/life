import { expect, test } from "bun:test";
import {
  existsSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { settings, setSettings } from "../../core/settings";
import { LOCK, locked } from "../store/memory-lock";
import { OUT } from "../store/memory-paths";
import { localTime } from "../time/zone-store";
import type { JobState } from "./schedule";
import {
  afterNightDue,
  arrivalsGate,
  decide,
  headroomEveryFiveMinutes,
  mayAskEngine,
  nextNight,
  readHeadroom,
  quotaLine,
  readState,
  recordState,
  reserved,
  scheduleAt,
} from "./schedule";

test("a missing provider cannot take the hourly reserve exception", async () => {
  const saved = settings();
  try {
    setSettings({ engine: "missing-plugin" });
    const read = headroomEveryFiveMinutes();
    expect(await read()).toBe("over");
    expect(await mayAskEngine("missing-plugin")).toBe(false);
    expect(await arrivalsGate(readHeadroom)()).toBe(false);
    setSettings({ engine: "openrouter" });
    expect(await read()).toBe("spare");
  } finally {
    setSettings({ engine: saved.engine ?? null });
  }
});

const day = "2026-10-15";
const tick = (h: number, m = 0, d = 15) =>
  scheduleAt(new Date(Date.UTC(2026, 9, d, h, m)), "UTC");
const st = (status: "ok" | "failed", attempts = 1, date = day): JobState => ({
  attempts,
  date,
  lastAt: `${date}T05:00:00.000Z`,
  status,
});

test("the guard runs only after 05:00, once a day, three tries at most", () => {
  expect(decide(tick(4), undefined)).toBe("skip");
  expect(decide(tick(5), undefined)).toBe("run");
  expect(decide(tick(5), st("ok"))).toBe("skip");
  expect(decide(tick(6), st("failed", 2))).toBe("skip"); // a failed try waits an hour per try used
  expect(decide(tick(7), st("failed", 2))).toBe("run");
  expect(decide(tick(8), st("failed", 3))).toBe("skip");
  expect(decide(tick(8), st("ok", 0, "2026-10-14"))).toBe("run");
  // a try that ran two hours before it failed waits from its failure, not its start
  const long = { ...st("failed", 1), failedAt: `${day}T07:00:00.000Z` };
  expect(decide(tick(7, 30), long)).toBe("skip");
  expect(decide(tick(8), long)).toBe("run");
  expect(nextNight(tick(7, 30), long).earliest).toBe(`${day}T08:00:00.000Z`);
  // a late failure whose wait crosses midnight: tomorrow's first hour, when `decide` runs again
  const late = { ...st("failed", 2), failedAt: `${day}T22:30:00.000Z` };
  expect(decide(tick(23, 30), late)).toBe("skip");
  expect(nextNight(tick(23, 30), late).earliest).toBe(
    "2026-10-16T05:00:00.000Z"
  );
  expect(decide(tick(5, 0, 16), late)).toBe("run");
});

test("the backup is due once the night is done for the day or from 09:00, once a day, three tries at most", () => {
  expect(afterNightDue(tick(4), undefined, undefined)).toBe(false);
  expect(afterNightDue(tick(6), undefined, undefined)).toBe(false); // the night has not run
  expect(afterNightDue(tick(6), st("failed", 1), undefined)).toBe(false); // the night retries first
  expect(afterNightDue(tick(5, 30), st("failed", 1), undefined)).toBe(false); // a try waiting its turn is not a night done
  expect(afterNightDue(tick(8), undefined, undefined)).toBe(false);
  expect(afterNightDue(tick(9), undefined, undefined)).toBe(true); // the night never finished: back up anyway
  expect(afterNightDue(tick(6), st("ok"), undefined)).toBe(true);
  expect(afterNightDue(tick(6), st("failed", 3), undefined)).toBe(true); // the night gave up: back up anyway
  expect(afterNightDue(tick(6), st("ok"), st("ok"))).toBe(false);
  expect(afterNightDue(tick(7), st("ok"), st("failed", 2))).toBe(true);
  expect(afterNightDue(tick(7), st("ok"), st("failed", 3))).toBe(false);
  expect(afterNightDue(tick(6), st("ok"), st("ok", 0, "2026-10-14"))).toBe(
    true
  );
});

test("the next windows: earliest and expected by the next tick, with why", () => {
  expect(nextNight(tick(1), undefined)).toMatchObject({
    earliest: "2026-10-15T05:00:00.000Z",
    latest: "2026-10-15T05:30:00.000Z",
    why: "waits for 05:00",
  });
  expect(nextNight(tick(8), st("failed", 2)).why).toBe(
    "retry 3 of 3 after a failure"
  );
  expect(nextNight(tick(6), st("failed", 2)).earliest).toBe(
    "2026-10-15T07:00:00.000Z"
  );
  expect(nextNight(tick(8), st("failed", 3))).toMatchObject({
    earliest: "2026-10-16T05:00:00.000Z",
    why: "3 failures today: no more tries until tomorrow",
  });
  expect(nextNight(tick(8), st("ok")).earliest).toBe(
    "2026-10-16T05:00:00.000Z"
  );
});

test("an owner's date rollover cannot run the Mac's daily jobs twice, including older guards", () => {
  const zone = "America/Los_Angeles";
  const first = scheduleAt(new Date("2026-11-30T13:30:00Z"), zone);
  const after = scheduleAt(new Date("2026-11-30T17:15:00Z"), zone);
  expect(first).toMatchObject({ date: "2026-11-30", hour: 5 });
  expect(after).toMatchObject({ date: "2026-11-30", hour: 9 });
  expect(scheduleAt(after.now, "Asia/Bangkok").date).toBe("2026-12-01");

  const path = join(OUT, "nightly.json");
  const saved = existsSync(path) ? readFileSync(path) : undefined;
  try {
    const legacy = {
      ...st("ok", 1, "2026-12-01"),
      lastAt: "2026-11-30T17:05:00Z",
    };
    writeJson(path, legacy);
    const state = readState(after);
    expect(state?.date).toBe(first.date);
    expect(decide(after, state)).toBe("skip");
    expect(afterNightDue(after, state, state)).toBe(false);
    expect(nextNight(after, state).earliest).toBe("2026-12-01T13:00:00.000Z");
    expect(readState(scheduleAt(after.now, "Asia/Bangkok"))?.date).toBe(
      "2026-12-01"
    );

    const last = recordState(after, false);
    expect(last).toMatchObject({
      attempts: 2,
      date: after.date,
      lastAt: after.now.toISOString(),
    });
    const tomorrow = scheduleAt(new Date("2026-12-01T13:00:00Z"), zone);
    expect(recordState(tomorrow, false).attempts).toBe(1);
  } finally {
    if (saved) {
      writeFileSync(path, saved);
    } else {
      rmSync(path, { force: true });
    }
  }
});

test("tomorrow's forecast follows the host clock on the fall DST transition", () => {
  const today = scheduleAt(
    new Date("2026-10-31T12:00:00Z"),
    "America/Los_Angeles"
  );
  const next = nextNight(today, st("ok", 1, today.date));
  expect(next.earliest).toBe("2026-11-01T13:00:00.000Z");
  expect(
    decide(scheduleAt(new Date(next.earliest), today.zone), undefined)
  ).toBe("run");
});

test("two runs at once: exactly one takes the lock, the other gets null without running", async () => {
  const run = () => locked(() => Bun.sleep(20).then(() => "ran"));
  const got = await Promise.all([run(), run()]);
  expect(got.filter((g) => g === null)).toHaveLength(1);
  expect(got).toContain("ran");
});

test("a lock left by a dead pid, or from before the boot (its pid reused), is taken over", async () => {
  writeFileSync(LOCK, "999999"); // above macOS's highest pid: never alive
  expect(await locked(() => Promise.resolve("ran"))).toBe("ran");
  writeFileSync(LOCK, String(process.pid)); // alive, but written before the boot
  utimesSync(LOCK, new Date(0), new Date(0));
  expect(await locked(() => Promise.resolve("ran"))).toBe("ran");
});

test("over 75% of his Codex quota what can wait waits, until the quota resets", () => {
  const at = (h: number, d = 21) => new Date(2026, 9, d, h, 30);
  const quota = (used: number) => ({
    resetsAt: at(7, 27).toISOString(),
    used,
  });
  expect(reserved(quota(80), at(14).getTime())).toBe(true);
  expect(reserved(quota(75), at(14).getTime())).toBe(false);
  expect(reserved(undefined)).toBe(false); // unread: nothing waits
  // A reading from before its reset holds nothing.
  expect(reserved(quota(99), at(14, 28).getTime())).toBe(false);
  // At the tick's own time, never the test's: the reset is a fixed date that the real clock passes.
  expect(quotaLine(quota(80), at(14).getTime(), "codex")).toBe(
    `Codex quota: 80% used, resets ${localTime(at(7, 27).toISOString())}: over 75%, imports and evaluations using this provider wait`
  );
  expect(quotaLine({ resetsAt: null, used: 12 }, undefined, "codex")).toBe(
    "Codex quota: 12% used"
  );
  expect(quotaLine(undefined, undefined, "codex")).toBe(
    "Codex quota: not read"
  );
});

test("arrivals-over-reserve: one chunk an hour while over, all once spare or unread, one reading each five minutes", async () => {
  let now = new Date(`${day}T10:00:00.000Z`);
  let headroom: "over" | "spare" | "unknown" = "spare";
  let reads = 0;
  const may = arrivalsGate(
    headroomEveryFiveMinutes(
      () => {
        reads += 1;
        return Promise.resolve(headroom);
      },
      () => now
    ),
    () => now
  );
  const after = (minutes: number) => {
    now = new Date(now.getTime() + minutes * 60_000);
  };
  expect(await may()).toBe(true);
  expect(await may()).toBe(true);
  expect(reads).toBe(1);
  headroom = "over";
  after(5);
  expect(await may()).toBe(true);
  expect(await may()).toBe(false);
  after(59);
  expect(await may()).toBe(false);
  after(1);
  expect(await may()).toBe(true);
  headroom = "unknown";
  after(5);
  expect(await may()).toBe(true);
  expect(await may()).toBe(true);
});
