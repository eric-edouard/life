import { expect, test } from "bun:test";
import { type Matchable, matcherOf } from "./event-match";

// The one matcher's window (`after`, `before`): made-up events.

test("a window keeps the events overlapping it: a span still going at `after`, begun before `before`; one with no instant none", () => {
  const span = {
    at: "2026-11-20T10:00:00.000Z",
    channel: "whatsapp",
    until: "2026-11-20T10:30:00.000Z",
  };
  const match = (f: Record<string, string>, x: Matchable = span) =>
    matcherOf({ from_me: false, ...f })?.(x);
  expect(match({ after: "2026-11-20T10:20:00.000Z" })).toBe(true);
  expect(match({ after: "2026-11-20T10:31:00.000Z" })).toBe(false);
  expect(match({ before: "2026-11-20T10:00:00.000Z" })).toBe(false);
  expect(
    match({
      after: "2026-11-20T09:00:00.000Z",
      before: "2026-11-20T10:01:00.000Z",
    })
  ).toBe(true);
  expect(
    match({ after: "2026-11-20T09:00:00.000Z" }, { channel: "whatsapp" })
  ).toBe(false);
});
