import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { writeWhole } from "../../core/files";
import { readPhoneZone } from "../../sources/voice-server/voice-server-status";
import { voiceServer } from "../../test-data/store-fixtures";
import { ZONES } from "../store/memory-paths";
import {
  cutAt,
  dayRanges,
  dayStart,
  lastDays,
  legacyWallStart,
  noteZone,
  noteZones,
  readZoneHere,
  wallClockAt,
  wallInstants,
  wallMinuteRanges,
  zoneAt,
  zoneNow,
} from "./zone-store";

test("a window is whole local days where he was, today included", () => {
  // 11 Oct in Berlin; 5 Oct began in Jakarta (UTC+7).
  const w = lastDays(new Date("2026-10-11T12:30:00Z"), 7);
  expect(w).toEqual({ from: "2026-10-05", to: "2026-10-11" });
  expect(dayStart(w.from).toISOString()).toBe("2026-10-04T17:00:00.000Z");
});

test("his zone at an instant is the latest record before it, the first one before them all, in time order", () => {
  // Lisbon from 2019 is the file's last line: his past, told after the newer records.
  expect(zoneAt("2018-01-01T00:00:00Z")).toBe("Europe/Lisbon");
  expect(zoneAt("2020-01-01T00:00:00Z")).toBe("Europe/Lisbon");
  expect(zoneAt("2026-08-02T00:00:00Z")).toBe("Asia/Jakarta");
  expect(zoneAt("2026-10-06T16:59:59Z")).toBe("Asia/Jakarta");
  expect(zoneAt("2026-10-06T17:00:00Z")).toBe("Europe/Berlin");
  expect(zoneAt("2030-01-01T00:00:00Z")).not.toBe("Asia/Jakarta");
  // The day he flew to Germany lasts until Berlin midnight: no hour of it is lost.
  expect(dayStart("2026-10-06").toISOString()).toBe("2026-10-05T17:00:00.000Z");
  expect(dayStart("2026-10-07").toISOString()).toBe("2026-10-06T22:00:00.000Z");
});

test("an export's wall clock is the zone of when it was copied, whatever the day it names", () => {
  // Copied in Berlin: a time of a day he spent in Jakarta is still Berlin's (summer, then winter).
  const atWall = wallClockAt("2026-10-08T12:00:00Z");
  expect(atWall("2026-08-02", "09:00")).toBe("2026-08-02T07:00:00.000Z");
  expect(atWall("2026-12-01", "09:00")).toBe("2026-12-01T08:00:00.000Z");
});

test("where he is now: the phone's latest zone, whatever its age; the Mac's only when no phone said one; lifelog unreadable, no change", async () => {
  const mac = () => "Europe/Berlin";
  const phone = (tz: string | null) => () => Promise.resolve(tz);
  // The Life server may run anywhere: the phone says where he is.
  expect(await readZoneHere({ mac, phone: phone("Asia/Jakarta") })).toBe(
    "Asia/Jakarta"
  );
  // No phone ever named a zone (the voice server not set up, or no heartbeat with one): the Mac's.
  expect(await readZoneHere({ mac, phone: phone(null) })).toBe("Europe/Berlin");
  // The voice server set up but unreadable: nothing to record, so the last zone (the phone's) stands; never the server's.
  expect(
    await readZoneHere({
      mac,
      phone: () => Promise.reject(new Error("lifelog down")),
    })
  ).toBeUndefined();
  // The same through the voice server's real status read: a failed request (no route, 404) and an answer it can't read.
  const failing: Record<string, () => unknown>[] = [
    {},
    { "/status/live": () => ({ phoneHeartbeat: "not a heartbeat" }) },
  ];
  for (const routes of failing) {
    const server = voiceServer(routes);
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one fake voice server at a time, each sets the settings it is read by
      expect(await readZoneHere({ mac, phone: readPhoneZone })).toBeUndefined();
    } finally {
      server.close();
    }
  }
});

test("a zone noticed is recorded once, from when `cutAt` says; none or the same, nothing", async () => {
  const was = readFileSync(ZONES, "utf8");
  // The fixture's latest move: Lagos from 19 Oct.
  const noon = new Date("2026-11-02T10:00:00.000Z");
  try {
    await noteZone(undefined, noon);
    await noteZone("Africa/Lagos", noon);
    expect(readFileSync(ZONES, "utf8")).toBe(was);
    await noteZone("Asia/Jakarta", noon);
    await noteZone("Asia/Jakarta", noon);
    expect(readFileSync(ZONES, "utf8").slice(was.length)).toBe(
      `${JSON.stringify({ from: cutAt(noon, "Africa/Lagos", "Asia/Jakarta").toISOString(), schemaVersion: 1, tz: "Asia/Jakarta" })}\n`
    );
  } finally {
    writeWhole(ZONES, was);
  }
});

test("a move takes effect at once on a shared day, else at the next midnight of the zone ahead, so days never go back", () => {
  const noon = new Date("2026-11-02T10:00:00Z");
  expect(cutAt(noon, "Asia/Jakarta", "Europe/Berlin")).toEqual(noon);
  // 20:00Z: 3 Nov 03:00 in Jakarta, 2 Nov 21:00 in Berlin. Either way, Jakarta's 4 Nov starts it.
  const late = new Date("2026-11-02T20:00:00Z");
  expect(cutAt(late, "Asia/Jakarta", "Europe/Berlin").toISOString()).toBe(
    "2026-11-03T17:00:00.000Z"
  );
  expect(cutAt(late, "Europe/Berlin", "Asia/Jakarta").toISOString()).toBe(
    "2026-11-03T17:00:00.000Z"
  );
});

test("a newer phone zone supersedes an older pending cut", async () => {
  const stored = readFileSync(ZONES, "utf8");
  try {
    noteZones([{ from: "2026-11-01T00:00:00.000Z", tz: "Asia/Bangkok" }]);
    await noteZone("Europe/Berlin", new Date("2026-11-02T20:00:00Z"));
    expect(zoneAt("2026-11-02T20:10:00Z")).toBe("Asia/Bangkok");
    expect(zoneNow()).toBe("Europe/Berlin");
    await noteZone("Europe/London", new Date("2026-11-02T20:20:00Z"));
    expect(zoneNow()).toBe("Europe/London");
    expect(zoneAt("2026-11-02T20:30:00Z")).toBe("Asia/Bangkok");
    expect(zoneAt("2026-11-03T17:00:00Z")).toBe("Europe/London");
    const after = readFileSync(ZONES, "utf8");
    await noteZone("Europe/London", new Date("2026-11-02T21:00:00Z"));
    expect(readFileSync(ZONES, "utf8")).toBe(after);
  } finally {
    writeWhole(ZONES, stored);
  }
});

test("day membership includes both sides of a move and gives a skipped date no interval", () => {
  const stored = readFileSync(ZONES, "utf8");
  try {
    noteZones([
      { from: "2026-11-01T00:00:00.000Z", tz: "Asia/Bangkok" },
      { from: "2026-11-02T23:00:00.000Z", tz: "Europe/Paris" },
      { from: "2026-11-10T00:00:00.000Z", tz: "Pacific/Honolulu" },
      { from: "2026-11-13T10:00:00.000Z", tz: "Pacific/Kiritimati" },
    ]);
    const limit = new Date("2026-11-16T00:00:00Z");
    expect(dayRanges("2026-11-03", "2026-11-03", limit)).toEqual([
      { from: "2026-11-02T17:00:00.000Z", to: "2026-11-03T23:00:00.000Z" },
    ]);
    expect(dayRanges("2026-11-12", "2026-11-12", limit)).toEqual([
      { from: "2026-11-12T10:00:00.000Z", to: "2026-11-13T10:00:00.000Z" },
    ]);
    expect(dayRanges("2026-11-13", "2026-11-13", limit)).toEqual([]);
    expect(wallInstants("2026-11-03 03:00")).toEqual([
      "2026-11-02T20:00:00.000Z",
      "2026-11-03T02:00:00.000Z",
    ]);
  } finally {
    writeWhole(ZONES, stored);
  }
});

test("a zone's own midnight fold can make the same day occupy two UTC intervals", () => {
  const stored = readFileSync(ZONES, "utf8");
  try {
    noteZones([{ from: "1980-01-01T00:00:00.000Z", tz: "America/St_Johns" }]);
    expect(dayRanges("1988-10-30", "1988-10-30")).toEqual([
      { from: "1988-10-30T01:30:00.000Z", to: "1988-10-30T01:31:00.000Z" },
      { from: "1988-10-30T03:30:00.000Z", to: "1988-10-31T03:30:00.000Z" },
    ]);
    expect(wallInstants("1988-10-30 00:00")).toEqual([
      "1988-10-30T01:30:00.000Z",
      "1988-10-30T03:30:00.000Z",
    ]);
  } finally {
    writeWhole(ZONES, stored);
  }
});

test("legacy export and identity conversion keeps the previously stored fold and gap instants", () => {
  expect(
    legacyWallStart("2027-10-31", "Europe/Berlin", "02:30").toISOString()
  ).toBe("2027-10-31T01:30:00.000Z");
  expect(
    legacyWallStart("2027-03-14", "America/New_York", "02:30").toISOString()
  ).toBe("2027-03-14T06:30:00.000Z");
  expect(wallClockAt("2026-10-15T12:00:00.000Z")("2027-10-31", "02:30")).toBe(
    "2027-10-31T01:30:00.000Z"
  );
});

test("a zone change without an offset change leaves one occurrence of a local minute", () => {
  const stored = readFileSync(ZONES, "utf8");
  try {
    noteZones([
      { from: "2030-01-01T00:00:00.000Z", tz: "UTC" },
      { from: "2030-01-02T11:30:10.000Z", tz: "Africa/Abidjan" },
    ]);
    expect(wallMinuteRanges("2030-01-02 11:30")).toEqual([
      { from: "2030-01-02T11:30:00.000Z", to: "2030-01-02T11:31:00.000Z" },
    ]);
  } finally {
    writeWhole(ZONES, stored);
  }
});
