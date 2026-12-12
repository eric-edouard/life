import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { clock, HOUR, iso } from "../../core/clock";
import { writeWhole } from "../../core/files";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { HOME_ARRIVAL, isHomeLaterOf } from "../../memory/intake/arrival-home";
import { laterUntilOf } from "../../memory/owner-requests/defer-owner-request";
import { CORRECTIONS, ZONES } from "../../memory/store/memory-paths";
import { noteZones } from "../../memory/time/note-zones";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as voiceServerCall from "../../sources/voice-server/voice-server-call";
// biome-ignore lint/performance/noNamespaceImport: a test spies on its functions
import * as voiceServerPlaces from "../../sources/voice-server/voice-server-places";
import { recordArrivalHome } from "./later-home";

// Made-up places throughout.
const home = { latitude: 48.85, longitude: 2.35 };
const cafe = { latitude: 48.86, longitude: 2.37 };
const stay = (p: typeof home, arrivedAt: string) => ({
  ...p,
  arrivedAt,
  leftAt: null,
  place: null,
});

afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(HOME_ARRIVAL, { force: true });
});

test("a home Later is the home effect as written, never a mention", () => {
  expect(isHomeLaterOf("when I'm home")).toBe(true);
  expect(isHomeLaterOf("once I get back home")).toBe(true);
  expect(isHomeLaterOf("not when I'm home")).toBe(false);
  expect(isHomeLaterOf("about the home insurance")).toBe(false);
});

test("a Later that waits for home ends when read once he arrived home, not elsewhere; nothing of his is written", async () => {
  const start = clock();
  const later = (h: number) => new Date(start.getTime() + h * HOUR);
  spyOn(voiceServerCall, "voiceServerMissing").mockReturnValue(undefined);
  spyOn(voiceServerPlaces, "whereAt").mockResolvedValue([stay(home, iso(0))]);
  const seen = spyOn(voiceServerPlaces, "visits");
  await recordCorrection({
    home: true,
    kind: "deferred",
    ref: "dec_home",
    until: iso(later(24).getTime()),
  });
  const lines = () =>
    readFileSync(CORRECTIONS, "utf8").trim().split("\n").length;
  seen.mockResolvedValue([stay(cafe, iso(later(1).getTime()))]);
  await recordArrivalHome(later(2));
  expect(laterUntilOf("dec_home", later(2))).toBeDefined();
  seen.mockResolvedValue([
    stay(home, iso(later(3).getTime())),
    stay(cafe, iso(later(1).getTime())),
  ]);
  await recordArrivalHome(later(4));
  expect(laterUntilOf("dec_home", later(4))).toBeUndefined();
  expect(lines()).toBe(1);
  // Nothing waits any more: the voice server is not asked again.
  seen.mockClear();
  await recordArrivalHome(later(5));
  expect(seen).not.toHaveBeenCalled();
});

test("before 04:00 on the spring DST day, use yesterday's local 04:00 for home", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const now = new Date("2027-03-28T01:30:00.000Z");
  setSystemTime(now);
  const where = spyOn(voiceServerPlaces, "whereAt").mockResolvedValue([]);
  const configured = spyOn(
    voiceServerCall,
    "voiceServerMissing"
  ).mockReturnValue(undefined);
  try {
    noteZones([{ from: "2027-03-01T00:00:00.000Z", tz: "Europe/Berlin" }]);
    await recordCorrection({
      home: true,
      kind: "deferred",
      ref: "dec_home",
      until: "2027-03-29T01:30:00.000Z",
    });
    where.mockClear();
    await recordArrivalHome(now);
    expect(where).toHaveBeenCalledWith("2027-03-27T03:00:00.000Z");
  } finally {
    setSystemTime();
    where.mockRestore();
    configured.mockRestore();
    writeWhole(ZONES, saved);
  }
});
