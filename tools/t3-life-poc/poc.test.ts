// Proof of concept: not part of Life (README.md). The watcher's decisions without the connector or T3.
import { expect, test } from "bun:test";
import {
  collectMatters,
  isBatchDue,
  isDue,
  MAIN_EVERY_MS,
  QUIET_MS,
  type State,
  summaryOf,
} from "./poc";

const fresh = (): State => ({
  cursors: {},
  fired: {},
  matters: {},
  pending: {},
  refused: {},
});
const matter = (id: string, status = "moving") => ({
  id,
  name: `Errand ${id}`,
  status,
});

test("a deadline wakes once", () => {
  const wait = { until: "2030-01-01T00:00:00Z" };
  const after = Date.parse("2030-01-01T00:00:01Z");
  expect(isDue(wait, undefined, after - 2000)).toBe(false);
  expect(isDue(wait, undefined, after)).toBe(true);
  expect(isDue(wait, wait.until, after)).toBe(false);
  expect(isDue({}, undefined, after)).toBe(false);
});

test("matters: the first read is a baseline; a new or changed one no wait covers is batched, sent after quiet", () => {
  const s = fresh();
  collectMatters(s, [matter("m1")], new Set(), 0);
  expect(s.pending).toEqual({});
  collectMatters(s, [matter("m1"), matter("m2")], new Set(), 1000);
  collectMatters(s, [matter("m1", "stuck"), matter("m2")], new Set(), 2000);
  collectMatters(
    s,
    [matter("m1", "stuck"), matter("m3"), { ...matter("m4"), agent: {} }],
    new Set(["m3"]),
    3000
  );
  expect(Object.keys(s.pending).sort()).toEqual(["m1", "m2"]);
  expect(isBatchDue(s, 2000 + QUIET_MS - 1)).toBe(false);
  s.lastMainAt = 2000 + QUIET_MS - MAIN_EVERY_MS + 1;
  expect(isBatchDue(s, 2000 + QUIET_MS)).toBe(false);
  expect(isBatchDue(s, 2000 + MAIN_EVERY_MS)).toBe(true);
});

test("the summary counts wakes per day, thread and cause", () => {
  expect(
    summaryOf([
      {
        at: "2030-01-01T08:00:00Z",
        cause: "message",
        events: ["e1"],
        lagMs: 4000,
        thread: "t1",
      },
      {
        at: "2030-01-01T09:00:00Z",
        cause: "message",
        events: ["e2"],
        lagMs: 8000,
        thread: "t1",
      },
      {
        at: "2030-01-01T10:00:00Z",
        cause: "deadline",
        events: [],
        thread: "t1",
      },
    ])
  ).toEqual([
    "2030-01-01  t1  message  2 wakes  lag median 8s, max 8s",
    "2030-01-01  t1  deadline  1 wakes",
  ]);
});
