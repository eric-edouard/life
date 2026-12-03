import { expect, test } from "bun:test";
import { DAY } from "../core/clock";
import type { AttentionMatter } from "../records/attention";
import {
  chunksOf,
  MAX_CHUNK_CHARS,
  MAX_CHUNK_ITEMS,
} from "./attention-arrival";
import {
  type AttentionBatchItem,
  MAX_MATTERS_PER_CALL,
  relevantMattersOf,
} from "./attention-filter";

const NOW = new Date("2026-12-03T12:00:00.000Z");

const matterOf = (
  n: number,
  o: Partial<AttentionMatter> = {}
): AttentionMatter => ({
  areas: [],
  at: "2026-12-01T10:00:00.000Z",
  deadline: null,
  delivery: "offer",
  evidence: "strong",
  feedback: null,
  goal: `Goal ${n}`,
  id: `matter_${String(n).padStart(12, "0")}`,
  impact: "medium",
  materialChange: "none",
  matterKey: `key-${n}`,
  nextCheck: null,
  notifiedAt: null,
  notifiedDeadline: null,
  notifiedVersions: null,
  people: [],
  policyHash: "aaaaaaaaaaaaaaaa",
  projects: [],
  rev: 1,
  schemaVersion: 1,
  snoozedUntil: null,
  sources: [
    { at: "2026-12-01T10:00:00.000Z", sourceRef: `msg:whatsapp|old-${n}` },
  ],
  state: "open",
  steps: [],
  title: `Matter ${n}`,
  unknowns: [],
  ...o,
});

const item: AttentionBatchItem = {
  at: "2026-12-03T11:00:00.000Z",
  channel: "whatsapp",
  people: ["person:ana-test"],
  sourceRef: "msg:whatsapp|new-1",
  text: "Did you send the form?",
  unitId: "unit_000000000009",
};

test("relevantMattersOf shows a call only the matters its items touch, then the due ones, never every matter", () => {
  const byRef = matterOf(1, {
    steps: [{ kind: "episode", ref: "unit_000000000009" }],
  });
  const byPerson = matterOf(2, { people: ["person:ana-test"] });
  const due = matterOf(3, { nextCheck: "2026-12-03T08:00:00.000Z" });
  const untouched = matterOf(4);
  const recentlyClosed = matterOf(5, {
    closedAt: "2026-11-20T10:00:00.000Z",
    people: ["person:ana-test"],
    state: "done",
  });
  const longClosed = matterOf(6, {
    closedAt: new Date(NOW.getTime() - 40 * DAY).toISOString(),
    people: ["person:ana-test"],
    state: "dismissed",
  });
  const { matters, screened } = relevantMattersOf(
    [item],
    [untouched, due, byPerson, longClosed, recentlyClosed, byRef],
    NOW
  );
  expect(matters.map((m) => m.id)).toEqual([
    byRef.id,
    byPerson.id,
    recentlyClosed.id,
    due.id,
  ]);
  // The filter's bypass weighs only what the items touch: a matter merely due elsewhere never skips it.
  expect(screened.map((m) => m.id)).toEqual([
    byRef.id,
    byPerson.id,
    recentlyClosed.id,
  ]);
});

test("relevantMattersOf keeps at most MAX_MATTERS_PER_CALL, those touched by ref first", () => {
  const many = Array.from({ length: MAX_MATTERS_PER_CALL + 5 }, (_, i) =>
    matterOf(i + 10, { people: ["person:ana-test"] })
  );
  const byRef = matterOf(1, {
    sources: [{ at: item.at, sourceRef: item.sourceRef }],
  });
  const { matters } = relevantMattersOf([item], [...many, byRef], NOW);
  expect(matters).toHaveLength(MAX_MATTERS_PER_CALL);
  expect(matters[0]?.id).toBe(byRef.id);
});

test("chunksOf cuts a batch by item count and by characters, keeping order", () => {
  const items = Array.from({ length: MAX_CHUNK_ITEMS + 1 }, (_, i) => ({
    ...item,
    sourceRef: `msg:whatsapp|n-${i}`,
  }));
  const byCount = chunksOf(items);
  expect(byCount.map((c) => c.length)).toEqual([MAX_CHUNK_ITEMS, 1]);
  expect(byCount.flat()).toEqual(items);

  const long = { ...item, text: "x".repeat(MAX_CHUNK_CHARS - 30) };
  expect(chunksOf([long, long, item]).map((c) => c.length)).toEqual([1, 2]);
});
