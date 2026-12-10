import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  evaluateMatterFiles,
  type MatterPopulationMetrics,
  matterEvalFailuresOf,
  readMatterFixture,
  runMatterFixture,
  summarizeMatterPopulation,
} from "./matter-eval";

const FIXTURES_DIR = join(import.meta.dir, "matter-fixtures");

test("all 8 event-native matter fixtures load cleanly and paid-invoice-closes / promise-and-chatter score 100%", async () => {
  const files = readdirSync(FIXTURES_DIR)
    .filter((f) => f.endsWith(".json"))
    .toSorted();
  expect(files).toHaveLength(8);
  for (const f of files) {
    const parsed = readMatterFixture(join(FIXTURES_DIR, f));
    expect(parsed.id).toBeTruthy();
    expect(parsed.batches.length).toBeGreaterThan(0);
  }

  // paid-invoice-closes
  const paidFixture = readMatterFixture(
    join(FIXTURES_DIR, "paid-invoice-closes.json")
  );
  const paidRes = await runMatterFixture(paidFixture, {
    observeAsk: () =>
      Promise.resolve({
        actions: [
          {
            action: "close",
            ending: "done",
            id: "matter_0000000000a1",
            refs: [
              {
                at: "2026-12-02T09:30:00Z",
                channel: "gmail",
                quote: "Thank you, we received your payment for invoice 42.",
                ref: "msg:gmail|receipt-42",
              },
            ],
          },
        ],
      }),
  });
  expect(paidRes.metrics.closureHits).toBe(1);
  expect(paidRes.metrics.falseCloses).toBe(0);

  // promise-and-chatter
  const promiseFixture = readMatterFixture(
    join(FIXTURES_DIR, "promise-and-chatter.json")
  );
  const promiseRes = await runMatterFixture(promiseFixture, {
    filterAsk: () => Promise.resolve({ review: true }),
    observeAsk: () =>
      Promise.resolve({
        actions: [
          {
            action: "open",
            delivery: "offer",
            evidence: "strong",
            goal: "Send Lena the signed lease tonight",
            impact: "high",
            matterKey: "lena-signed-lease",
            people: ["person:test-lena"],
            sources: [
              {
                at: "2026-12-02T09:00:00Z",
                channel: "voice",
                quote: "I'll send Lena the signed lease tonight.",
                ref: "job_7:4@2026-12-02T09:00:00Z",
              },
            ],
            steps: [
              {
                kind: "promise",
                ref: "job_7:4@2026-12-02T09:00:00Z",
                text: "Send Lena the signed lease",
              },
            ],
            title: "Send Lena signed lease",
            watch: {
              ends: false,
              expects: "Signed lease sent to Lena",
              triggers: [{ person: "person:test-lena" }],
            },
          },
        ],
      }),
  });
  expect(promiseRes.metrics.hits).toBe(1);
  expect(promiseRes.metrics.criticalMissed).toBe(0);
  expect(promiseRes.metrics.unwanted).toBe(0);
  const summary = summarizeMatterPopulation([
    paidRes.metrics,
    promiseRes.metrics,
  ]);
  expect(matterEvalFailuresOf(summary, 2, [])).toEqual([]);
});

// Regression case: attention-eval-stops-only-on-decided-failure, matter-eval-*
test("attention-eval-stops-only-on-decided-failure: retries once under bar and stops only on decided failure", async () => {
  const f1 = join(FIXTURES_DIR, "paid-invoice-closes.json");
  const f2 = join(FIXTURES_DIR, "promise-and-chatter.json");
  const okRow = (id: string): MatterPopulationMetrics => ({
    arm: "engine",
    closureExpected: 0,
    closureHits: 0,
    criticalMissed: 0,
    duplicates: 0,
    expected: 1,
    falseCloses: 0,
    fixtureId: id,
    hits: 1,
    produced: 1,
    rejected: 0,
    unnecessaryAsks: 0,
    unwanted: 0,
  });
  let calls = 0;
  const res = await evaluateMatterFiles(
    [f1, f2],
    { check: true },
    (fixture) => {
      calls += 1;
      if (fixture.id === "paid-invoice-closes" && calls === 1) {
        return Promise.resolve({
          matters: [],
          metrics: { ...okRow(fixture.id), hits: 0 },
        });
      }
      return Promise.resolve({ matters: [], metrics: okRow(fixture.id) });
    },
    () => undefined
  );
  // Under-bar fixture retried once and recovered, so both fixtures ran and passed.
  expect(calls).toBe(3);
  expect(res.rows).toHaveLength(2);
  expect(
    matterEvalFailuresOf(summarizeMatterPopulation(res.rows), 2, [])
  ).toEqual([]);
});
