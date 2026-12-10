import { expect, test } from "bun:test";
import { matterNowFixture } from "../../test-data/test-matters";
import type { MatterBatchItem } from "./matter-candidates";
import {
  filterMatterBatch,
  isPolicyStale,
  relevantMattersOf,
  shouldBypassFilter,
} from "./matter-filter";

const NOW = new Date("2026-12-02T10:00:00Z");

const batchItem = (over: Partial<MatterBatchItem> = {}): MatterBatchItem => ({
  at: "2026-12-02T09:00:00Z",
  channel: "whatsapp",
  people: ["person:p-one"],
  ref: "msg:whatsapp|m1",
  text: "Invoice 42 is ready for payment",
  ...over,
});

// Regression case: held-matter-missed-on-arrival & matter-people-refof-index
test("held-matter-missed-on-arrival & matter-people-refof-index: closing matters bypass Stage 1 and people fold through refOf", async () => {
  const closing = matterNowFixture({
    closingRefs: [{ at: "2026-12-01T12:00:00Z", ref: "msg:whatsapp|clue" }],
    goal: "Pay invoice 42",
    id: "matter_0000000000a1",
    people: ["person:canonical-one"],
    primary: { at: "2026-12-01T09:00:00Z", ref: "msg:whatsapp|m0" },
    title: "Invoice 42",
  });
  expect(closing.lifecycle).toBe("closing");
  const refOf = (r: string) =>
    r === "person:alias-one" ? "person:canonical-one" : r;
  expect(
    shouldBypassFilter(
      [batchItem({ people: ["person:alias-one"] })],
      [closing],
      refOf
    )
  ).toBe(true);
  let asked = 0;
  const gate = await filterMatterBatch(
    [batchItem({ people: ["person:alias-one"] })],
    [closing],
    {
      ask: () => {
        asked += 1;
        return Promise.resolve({ review: false });
      },
      now: NOW,
      refOf,
    }
  );
  expect(gate).toEqual({ bypassed: true, review: true });
  expect(asked).toBe(0);
});

test("relevantMattersOf keeps marked closed matters by shared words and respects 30-day reopen window", () => {
  const markedClosed = matterNowFixture({
    at: "2026-09-01T10:00:00Z",
    closed: { at: "2026-09-02T10:00:00Z", ending: "dropped" },
    feedback: "not_useful",
    goal: "Gym newsletter invoice promotion",
    id: "matter_0000000000b1",
    matterKey: "gym-newsletter",
    title: "Gym newsletter",
  });
  const oldClosed = matterNowFixture({
    at: "2026-09-01T10:00:00Z",
    closed: { at: "2026-09-02T10:00:00Z", ending: "done" },
    goal: "Old newsletter invoice",
    id: "matter_0000000000b2",
    matterKey: "old-newsletter",
    title: "Old newsletter",
  });
  const rel = relevantMattersOf(
    [
      batchItem({
        people: [],
        ref: "msg:gmail|promo",
        text: "Monthly gym newsletter invoice discount",
      }),
    ],
    [markedClosed, oldClosed],
    NOW
  );
  expect(rel.map((m) => m.id)).toEqual([markedClosed.id]);
});

test("isPolicyStale checks 14-day lookback on open matters only, and filterMatterBatch fails open", async () => {
  const open = matterNowFixture({
    at: "2026-12-01T10:00:00Z",
    id: "matter_0000000000c1",
    policyHash: "aaaaaaaaaaaaaaaa",
  });
  expect(isPolicyStale(open, NOW, () => "bbbbbbbbbbbbbbbb")).toBe(true);
  expect(isPolicyStale(open, NOW, () => "aaaaaaaaaaaaaaaa")).toBe(false);
  expect(
    isPolicyStale(
      open,
      new Date("2026-12-25T10:00:00Z"),
      () => "bbbbbbbbbbbbbbbb"
    )
  ).toBe(false);
  const failed = await filterMatterBatch([batchItem({ people: [] })], [], {
    ask: () => Promise.reject(new Error("boom")),
    now: NOW,
  });
  expect(failed).toEqual({ failedOpen: true, review: true });
});
