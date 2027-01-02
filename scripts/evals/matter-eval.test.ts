import { describe, expect, it, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MATTER_OBSERVER_PROMPT } from "@life/server/src/memory/observer/matter-observer";
import { readsOf } from "@life/server/src/memory/runs/run";

import type { MatterPopulationMetrics } from "./matter-eval";
import {
  evaluateMatterFiles,
  isEngineUnusableOf,
  isFixtureUnderBarOf,
  matterEvalFailuresOf,
  readMatterFixture,
  runMatterFixture,
  summarizeMatterPopulation,
} from "./matter-eval";
import { matterEvalCoverageLineOf } from "./matter-eval-retry";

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
  expect(matterEvalFailuresOf(summary, 2, [])).toStrictEqual([]);
});

describe("observer-namesake-relative", () => {
  // Regression case observer-namesake-relative: its fixture is the model-judged eval's (`bun scripts/evals/matter-eval.ts`).
  it("observer-namesake-relative: namesake-relative.json loads and an observer proposing nothing invents no matter about the namesake", async () => {
    const fixture = readMatterFixture(
      join(FIXTURES_DIR, "namesake-relative.json")
    );
    const { metrics } = await runMatterFixture(fixture, {
      observeAsk: () => Promise.resolve({ actions: [] }),
    });
    expect(metrics.unwanted).toBe(0);
  });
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
  ).toStrictEqual([]);
});

describe("matter-eval json retry and coverage", () => {
  it("retries a single invalid-JSON parse error once and reports coverage", async () => {
    const f1 = join(FIXTURES_DIR, "paid-invoice-closes.json");
    const lines: string[] = [];
    let attempts = 0;
    const res = await evaluateMatterFiles(
      [f1],
      { check: true },
      (fixture) => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(new SyntaxError("Unexpected token in JSON"));
        }
        return Promise.resolve({
          matters: [],
          metrics: {
            arm: "engine",
            closureExpected: 0,
            closureHits: 0,
            criticalMissed: 0,
            duplicates: 0,
            expected: 1,
            falseCloses: 0,
            fixtureId: fixture.id,
            hits: 1,
            produced: 1,
            rejected: 0,
            unnecessaryAsks: 0,
            unwanted: 0,
          },
        });
      },
      (line) => {
        lines.push(line);
      }
    );
    expect(attempts).toBe(2);
    expect(res.rows).toHaveLength(1);
    expect(res.skipped).toStrictEqual([]);
    expect(lines).toContain("matter eval coverage: 1/1 judged (0 skipped)");
    expect(
      matterEvalCoverageLineOf(1, 2, [{ failure: "SyntaxError", id: "x" }])
    ).toBe("matter eval coverage: 1/2 judged (1 skipped: x)");
  });
});

test("matter-eval-skips-unusable-engine: an engine that can't run skips the gate, a model's failure still counts", () => {
  const cliError = (id: string) => ({ failure: "cli_error" as const, id });
  const outOfCredits = [cliError("a"), cliError("b"), cliError("c")];
  expect(isEngineUnusableOf(0, outOfCredits)).toBe(true);
  expect(isEngineUnusableOf(1, outOfCredits)).toBe(false);
  expect(
    isEngineUnusableOf(0, [{ failure: "timeout" as const, id: "a" }])
  ).toBe(false);
});

test("matter-eval-reruns-a-miss: a fixture under its bar is any critical miss, false closure or rejected change", () => {
  const clean: MatterPopulationMetrics = {
    arm: "engine",
    closureExpected: 0,
    closureHits: 0,
    criticalMissed: 0,
    duplicates: 0,
    expected: 1,
    falseCloses: 0,
    fixtureId: "x",
    hits: 1,
    produced: 1,
    rejected: 0,
    unnecessaryAsks: 0,
    unwanted: 0,
  };
  expect(isFixtureUnderBarOf(clean)).toBe(false);
  expect(isFixtureUnderBarOf({ ...clean, criticalMissed: 1 })).toBe(true);
  expect(isFixtureUnderBarOf({ ...clean, falseCloses: 1 })).toBe(true);
  expect(isFixtureUnderBarOf({ ...clean, rejected: 2 })).toBe(true);
});

/** One call's timeout: the hung call and its one retry each get it. */
const CALL_TIMEOUT_MS = 5;

test("matter-eval-call-timeout: a hung call is terminated and retried once", async () => {
  const { askOnce } = await import("@life/server/src/models/llm");
  const durations: number[] = [];
  let now = 1000;
  const perf = spyOn(performance, "now").mockImplementation(() => now);
  const realSpawn = Bun.spawn;
  function fakeSpawn<
    const In extends Bun.Spawn.Writable = "ignore",
    const Out extends Bun.Spawn.Readable = "pipe",
    const Err extends Bun.Spawn.Readable = "inherit",
  >(
    cmdOrOptions:
      | string[]
      | (Bun.Spawn.SpawnOptions<In, Out, Err> & { cmd: string[] }),
    options?: Bun.Spawn.SpawnOptions<In, Out, Err>
  ): Bun.Subprocess<In, Out, Err> {
    const opts = Array.isArray(cmdOrOptions) ? options : cmdOrOptions;
    const timeout = opts?.timeout ?? 0;
    durations.push(timeout);
    now += timeout + 1;
    const cmd = [
      process.execPath,
      "-e",
      "process.kill(process.pid, 'SIGTERM')",
    ];
    return Array.isArray(cmdOrOptions)
      ? realSpawn(cmd, options)
      : realSpawn({ ...cmdOrOptions, cmd });
  }
  const spawn = spyOn(Bun, "spawn").mockImplementation(fakeSpawn);
  const dir = mkdtempSync(join(tmpdir(), "matter-eval-timeout-"));
  try {
    await expect(
      askOnce({
        dir,
        input: {},
        llm: { engine: "claude", model: "fixture" },
        prompt: MATTER_OBSERVER_PROMPT,
        reads: readsOf([{ source: "memory", unit: "fixture" }]),
        run: "fixture",
        timeoutMs: CALL_TIMEOUT_MS,
      })
    ).rejects.toThrow("timed out");
    expect(durations).toStrictEqual([CALL_TIMEOUT_MS, CALL_TIMEOUT_MS]);
  } finally {
    perf.mockRestore();
    spawn.mockRestore();
    rmSync(dir, { force: true, recursive: true });
  }
});
