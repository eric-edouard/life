import { expect, test } from "bun:test";

import { ownerMomentOf } from "./owner-state";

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
