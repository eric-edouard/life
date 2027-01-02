import { expect, test } from "bun:test";

import { heapMarkOf, isTrimDue } from "./tend-heap";

test("a heap that moved 100 MB from its mark, up or down, is logged and becomes the mark", () => {
  expect(heapMarkOf(200, 299)).toEqual([200, false]);
  expect(heapMarkOf(200, 300)).toEqual([300, true]);
  expect(heapMarkOf(300, 201)).toEqual([300, false]);
  expect(heapMarkOf(300, 120)).toEqual([120, true]);
});

test("a heap is trimmed from 100 MB, capping garbage headroom at 100 MB above what the last trim left alive", () => {
  expect(isTrimDue(99, 0)).toBe(false);
  expect(isTrimDue(100, 13)).toBe(true);
  expect(isTrimDue(570, 560)).toBe(false);
  expect(isTrimDue(659, 560)).toBe(false);
  expect(isTrimDue(660, 560)).toBe(true);
});

test("bloated RSS triggers a trim even after incremental GC dropped heapUsed, without looping on native RSS", () => {
  // Incremental GC dropped heap to 217 MB, but OS RSS stayed pinned at 1958 MB (above heap+100 and leftRss+100).
  expect(isTrimDue(217, 217, 1958, 300)).toBe(true);
  // Large live heap still trims RSS bloat at +100 MB instead of waiting for 2*heap.
  expect(isTrimDue(500, 500, 649, 550)).toBe(false);
  expect(isTrimDue(500, 500, 650, 550)).toBe(true);
  // Small process stays quiet.
  expect(isTrimDue(40, 40, 150, 0)).toBe(false);
  // Native/SQLite RSS that survived the last trim does not re-trigger until it grows another 100 MB.
  expect(isTrimDue(60, 60, 500, 500)).toBe(false);
  expect(isTrimDue(60, 60, 599, 500)).toBe(false);
  expect(isTrimDue(60, 60, 600, 500)).toBe(true);
  // Worker threads pass rssMb=0 so process-wide RSS never triggers worker GC storms; worker heapMb still trims.
  expect(isTrimDue(40, 40, 0, 0)).toBe(false);
  expect(isTrimDue(150, 40, 0, 0)).toBe(true);
});
