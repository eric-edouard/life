import { expect, test } from "bun:test";
import { nightOf } from "../memory/instructions";
import { nightSignalOf, ownerMomentOf } from "./owner-state";

// The bad moment from his signals alone (made up): the latest end of those that make one; Life's app open never is.

const now = new Date("2026-11-25T12:00:00.000Z");
const at = (min: number) => now.getTime() + min * 60_000;

test("a bad moment lasts to the latest end of its signals; none, or Life's app open, is none", () => {
  const meeting = { badUntil: at(30), line: "in a calendar event" };
  const focus = { badUntil: at(15), line: "a Focus is on" };
  const arrived = { line: "just arrived somewhere" };
  expect(ownerMomentOf([meeting, focus, arrived], now)).toMatchObject({
    badUntil: at(30),
  });
  expect(ownerMomentOf([arrived], now).badUntil).toBeUndefined();
  const open = ownerMomentOf([meeting], now, now.toISOString());
  expect(open.badUntil).toBeUndefined();
  expect(open.line).toContain("free");
  expect(open.line).toContain("in a calendar event");
});

test("the night he named is a floor with no fresh check-in, where he is; none named, none", () => {
  const zone = "Europe/Paris";
  expect(nightOf([])).toBeUndefined();
  const night = { from: "23:00", to: "07:00" };
  // 01:30 in Paris (UTC+1): night until 07:00 there.
  const late = nightSignalOf(new Date("2026-12-05T00:30:00.000Z"), night, zone);
  expect(late?.badUntil).toBe(Date.parse("2026-12-05T06:00:00.000Z"));
  // 23:30: night until tomorrow's 07:00.
  expect(
    nightSignalOf(new Date("2026-12-04T22:30:00.000Z"), night, zone)?.badUntil
  ).toBe(Date.parse("2026-12-05T06:00:00.000Z"));
  expect(
    nightSignalOf(new Date("2026-12-04T13:00:00.000Z"), night, zone)
  ).toBeNull();
  // His own words: quiet from 22:00 to 08:30 on everything; a blanket quiet is no night.
  const his = nightOf([
    { effect: "quiet", scope: "all", text: "Quiet from 22:00 to 08:30" },
    { effect: "quiet", scope: "project:boat", text: "Quiet 01:00 to 02:00" },
    { effect: "quiet", scope: "all", text: "Quiet this week" },
  ]);
  expect(his).toEqual({ from: "22:00", to: "08:30" });
  expect(
    his &&
      nightSignalOf(new Date("2026-12-05T07:00:00.000Z"), his, zone)?.badUntil
  ).toBe(Date.parse("2026-12-05T07:30:00.000Z"));
});
