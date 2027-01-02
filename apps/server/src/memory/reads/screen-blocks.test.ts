import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";

import { iso, MIN } from "../../core/clock";
import { writeWhole } from "../../core/files";
import type { SourceEvent } from "../../records/source";
import { reconcile } from "../appointments/calendar-events";
import { NO_DELETIONS } from "../corrections/deletions";
import { ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { localDate, readZones, windowRanges } from "../time/zone-store";
import { messageUnits } from "../units/build-units";
import { dayUnitId } from "../units/unit-ids";
import {
  isBeforeScreenWindow,
  SCREEN_OF,
  screenDrafts,
  screenLine,
  screenWindowStart,
} from "./screen-blocks";

const T0 = Date.parse("2026-10-09T10:00:00.000Z");
const stint = (
  device: string,
  from: number,
  until: number,
  text: string
): SourceEvent => ({
  at: iso(T0 + from * MIN),
  chat: device,
  chatName: device === "MAC" ? "Mac" : "Phone",
  fromMe: true,
  id: `screen:${device}/${from}`,
  sender: "me",
  source: "screen",
  text,
  until: iso(T0 + until * MIN),
});

const stints = [
  stint("MAC", 0, 30, "com.anthropic.claudefordesktop"),
  stint("MAC", 40, 50, "com.google.Chrome"),
  stint("MAC", 50, 55, "web: example.com"),
  stint("MAC", 55, 60, "com.google.Chrome"),
  stint("MAC", 62, 70, "com.example.Zed"),
  stint("MAC", 71, 72, "com.apple.dt.Xcode"),
  stint("MAC", 200, 230, "com.apple.dt.Xcode"),
  stint("PHONE", 10, 20, "com.apple.mobilesafari"),
];

test("stints under 15 minutes apart are one free block named by device and top apps", () => {
  const drafts = screenDrafts(stints);
  expect(drafts.map((d) => d.summary)).toEqual([
    "Mac · Claude, Chrome, Zed",
    "Mac · Xcode",
    "Phone · Safari",
  ]);
  const [first] = drafts;
  expect(first?.from).toBe(iso(T0));
  expect(first?.to).toBe(iso(T0 + 72 * MIN));
  expect(first?.of).toBe(`${SCREEN_OF}MAC/${iso(T0)}`);
  expect(first?.text).toContain("Claude 30 min");
  expect(first?.text).not.toContain("example.com");
});

test("a block that changed is updated and one that is the same is left alone", () => {
  const held = (d: { of: string; hash: string }[]) =>
    new Map(d.map((x, i) => [x.of, [{ hash: x.hash, id: `e${i}` }]]));
  const a = screenDrafts(stints);
  expect(reconcile(a, held(a)).create).toEqual([]);
  const more = screenDrafts([
    ...stints,
    stint("PHONE", 15, 25, "com.apple.MobileSMS"),
  ]);
  expect(reconcile(more, held(a)).update.map((u) => u.d.summary)).toEqual([
    "Phone · Safari, Messages",
  ]);
});

test("the nightly line gives each device's time in apps and its span", () => {
  const line = screenLine(stints);
  expect(line.startsWith("Mac 1 h 24 (")).toBe(true);
  expect(line).toContain("), Phone 10 min (");
  expect(screenLine([])).toBe("");
});

test("the screen window starts no earlier than the calendar listing (a day before since) and keeps older blocks", () => {
  const now = new Date("2026-10-09T12:00:00Z");
  const since = new Date(now.getTime() - 3 * 24 * 60 * MIN);
  const from = screenWindowStart(since, now);
  expect(from >= iso(since.getTime() - 24 * 60 * MIN)).toBe(true);
  expect(from <= iso(since.getTime())).toBe(true);
  expect(screenWindowStart(undefined, now)).toBe(from);
  expect(
    isBeforeScreenWindow(`${SCREEN_OF}MAC/${iso(Date.parse(from) - MIN)}`, from)
  ).toBe(true);
  expect(isBeforeScreenWindow(`${SCREEN_OF}MAC/${from}`, from)).toBe(false);
});

test("an app open across midnight is charged to each date and split in the Past calendar", () => {
  const day = localDate(iso(T0));
  const edge = windowRanges({ from: day, to: day }, readZones())[0]?.to;
  if (edge === undefined) {
    throw new Error("missing day edge");
  }
  const at = iso(Date.parse(edge) - 7 * MIN);
  const until = iso(Date.parse(edge) + 13 * MIN);
  const app = { ...stint("MAC", 0, 1, "com.google.Chrome"), at, until };
  expect(screenDrafts([app]).map((d) => [d.from, d.to])).toEqual([
    [at, edge],
    [edge, until],
  ]);
  const titles = messageUnits([app], () => null).map(({ unit }) => unit.title);
  expect(titles).toHaveLength(2);
  expect(titles[0]).toContain("7 min");
  expect(titles[1]).toContain("13 min");
});

test("a deleted original device-day cannot reappear as the clipped remainder of a website visit", async () => {
  const [range] = windowRanges(
    { from: "2026-10-10", to: "2026-10-10" },
    readZones()
  );
  const midnight = Date.parse(range?.from ?? "");
  const from = iso(midnight - 5 * MIN);
  const raw = {
    ...stint("MAC", 0, 30, "web: example.test"),
    at: from,
    id: `screen:MAC/web: example.test/${from}`,
    until: iso(midnight + 10 * MIN),
  };
  const second = { ...raw, at: iso(midnight) };
  const appRaw = {
    ...stint("MAC", 0, 30, "com.google.Chrome"),
    at: from,
    id: `screen:MAC/com.google.Chrome/${from}`,
    until: iso(midnight + 10 * MIN),
  };
  const appSecond = { ...appRaw, at: iso(midnight) };
  expect(localDate(second.at)).not.toBe(localDate(raw.at));
  expect(messageUnits([second], () => null)).toHaveLength(1);
  const files = await import("../corrections/corrections");
  const deleted = spyOn(files, "deletionsNow").mockReturnValue({
    ...NO_DELETIONS,
    refs: new Set([dayUnitId(raw)]),
  });
  try {
    expect(messageUnits([second], () => null)).toEqual([]);
    expect(screenDrafts([second])).toEqual([]);
    expect(screenLine([appSecond])).toBe("");
  } finally {
    deleted.mockRestore();
  }
});

test("two visits to a local day do not become one Screen Time block over the gap", () => {
  const saved = readFileSync(ZONES);
  try {
    noteZones([
      { from: "2030-04-01T00:00:00.000Z", tz: "UTC" },
      { from: "2030-04-02T00:50:00.000Z", tz: "Etc/GMT+1" },
    ]);
    const first = {
      ...stint("MAC", 0, 10, "com.google.Chrome"),
      at: "2030-04-02T00:40:00.000Z",
      until: "2030-04-02T00:50:00.000Z",
    };
    const second = {
      ...stint("MAC", 10, 20, "com.google.Chrome"),
      at: "2030-04-02T01:00:00.000Z",
      until: "2030-04-02T01:10:00.000Z",
    };
    expect(localDate(first.at)).toBe(localDate(second.at));
    expect(screenDrafts([first, second]).map((d) => [d.from, d.to])).toEqual([
      [first.at, first.until],
      [second.at, second.until],
    ]);
  } finally {
    writeWhole(ZONES, saved);
  }
});
