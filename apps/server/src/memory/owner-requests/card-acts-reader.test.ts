import { beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";

import { HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import type { Deletions } from "../corrections/deletions";
import { NO_DELETIONS } from "../corrections/deletions";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { readCardActs } from "./owner-request-actions";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "./submitted-request-events";

// The action log's card acts (`readCardActs`): read from the index's `owner_request_acts`, newest first, a page never short
// past deleted cards, ties at one instant neither skipped nor repeated.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
const NONE: Deletions = NO_DELETIONS;
const gone = (ids: string[]): Deletions => ({
  ...NO_DELETIONS,
  refs: new Set(ids),
});

const ask = (n: number) => ({
  context: `Quote ${n} came in.`,
  deadline: at(48 * HOUR),
  links: [],
  onSilence: "wait",
  options: [
    { id: "yes", label: "Yes" },
    { id: "wait", label: "Wait" },
  ],
  question: `Book job ${n}?`,
  title: `Job ${n}`,
});

/** `n` cards, each answered and sent: card `i` sent at `sentAt(i)`. */
async function sentCards(n: number, sentAt: (i: number) => string) {
  const ids: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const { id } = await submitOwnerRequest("planner", ask(i), NOW);
    const line = {
      id,
      schemaVersion: OWNER_REQUESTS_VERSION as typeof OWNER_REQUESTS_VERSION,
    };
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      {
        ...line,
        at: at(MIN),
        kind: "answered",
        options: ["yes"],
        via: "connector",
      },
      { ...line, at: sentAt(i), eventId: `ev${i}`, kind: "sent" },
    ]);
    ids.push(id);
  }
  return ids;
}

beforeEach(() => rmSync(OWNER_REQUESTS, { force: true }));

test("card-acts-page-never-short-past-deleted: the newest deleted are skipped and the page refilled", async () => {
  const ids = await sentCards(30, (i) => at(HOUR + i * MIN));
  const newest = ids.slice(10);
  const page = readCardActs({ limit: 5 }, gone(newest), NOW);
  expect(page.acts.map((a) => a.card.id)).toEqual(
    ids.slice(5, 10).toReversed()
  );
  expect(page.acts.every((a) => a.act === "sent")).toBe(true);
  expect(page.more).toBe(true);
});

test("card-acts-equal-instant-across-batches: acts at one instant are each read once across pages", async () => {
  const ids = await sentCards(7, () => at(HOUR));
  const seen: string[] = [];
  let before: string | undefined;
  // One page holds every tie: its internal batches (limit * 2 + 1) split them, never the page.
  const page = readCardActs({ before, limit: 7 }, NONE, NOW);
  seen.push(...page.acts.map((a) => a.card.id));
  before = page.acts.at(-1)?.at;
  expect(new Set(seen).size).toBe(7);
  expect([...seen].sort()).toEqual([...ids].sort());
  expect(page.more).toBe(false);
  // Two at a time: internal batches of 5 cut the seven ties, and none is skipped or repeated inside a page.
  const small = readCardActs({ limit: 2 }, gone(ids.slice(0, 3)), NOW);
  expect(small.acts).toHaveLength(2);
  expect(new Set(small.acts.map((a) => a.card.id)).size).toBe(2);
  expect(small.more).toBe(true);
  expect(before).toBe(at(HOUR));
});

test("card-acts-all-deleted-terminates: every candidate deleted reads none, once", async () => {
  const ids = await sentCards(12, (i) => at(HOUR + i * MIN));
  expect(readCardActs({ limit: 3 }, gone(ids), NOW)).toEqual({
    acts: [],
    more: false,
  });
});

test("card-acts-voided-row-deleted: an answer his Undo took back leaves no act", async () => {
  const [id] = await sentCards(1, () => at(HOUR));
  if (id === undefined) {
    throw new Error("missing card id");
  }
  expect(readCardActs({ limit: 5 }, NONE, NOW).acts).toHaveLength(1);
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      at: at(2 * HOUR),
      id,
      kind: "answer-withdrawn",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ]);
  expect(readCardActs({ limit: 5 }, NONE, NOW).acts).toEqual([]);
});
