import { expect, test } from "bun:test";
import { iso, MIN } from "../core/clock";
import type { SourceEvent } from "../records/source";
import { reconcile } from "./calendar-events";
import {
  isBeforeScreenWindow,
  SCREEN_OF,
  screenDrafts,
  screenLine,
  screenWindowStart,
} from "./screen-blocks";
import { messageUnits } from "./units";
import { localDate, windowRanges } from "./zones";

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
  const edge = windowRanges({ from: day, to: day })[0]?.to as string;
  const at = iso(Date.parse(edge) - 7 * MIN);
  const until = iso(Date.parse(edge) + 13 * MIN);
  const app = { ...stint("MAC", 0, 1, "com.google.Chrome"), at, until };
  expect(screenDrafts([app]).map((d) => [d.from, d.to])).toEqual([
    [at, edge],
    [edge, until],
  ]);
  expect(messageUnits([app], () => null).map(({ unit }) => unit.title)).toEqual(
    [expect.stringContaining("7 min"), expect.stringContaining("13 min")]
  );
});
