import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  isEngineUnusableOf,
  type MatterPopulationMetrics,
  matterEvalFailuresOf,
  summarizeMatterPopulation,
} from "@life/server/src/memory/matters/matter-eval";
import { evaluateMatterFiles } from "./eval-matters";

const fixture = join(
  import.meta.dir,
  "matter-fixtures",
  readdirSync(join(import.meta.dir, "matter-fixtures")).find((f) =>
    f.endsWith(".json")
  ) as string
);
const metrics = (
  overrides: Partial<MatterPopulationMetrics> = {}
): MatterPopulationMetrics => ({
  arm: "engine",
  closureRecall: 1,
  cohort: 1,
  costUsd: 0,
  criticalMissed: 0,
  duplicateNudges: 0,
  expected: 1,
  expectedClosures: 1,
  falseCloses: 0,
  falsePrepared: 0,
  fixtureId: "synthetic",
  found: 1,
  foundClosures: 1,
  misworded: 0,
  notified: 1,
  precision: 1,
  prepared: 0,
  recall: 1,
  rejected: 0,
  relevantNotified: 1,
  rounds: 1,
  seconds: 0,
  unnecessaryAsks: 0,
  unwanted: 0,
  ...overrides,
});
const quiet = () => undefined;

test("attention-eval-stops-only-on-decided-failure: twice confirmed critical misses stop new cases and drain started calls", async () => {
  let calls = 0;
  const progress: string[] = [];
  const files = new Array(30).fill(fixture);
  const result = await evaluateMatterFiles(
    files,
    { check: true },
    () => {
      calls += 1;
      return Promise.resolve({
        finalMatters: [],
        metrics: metrics({ criticalMissed: 1 }),
        rejected: [],
      });
    },
    (line) => progress.push(line)
  );
  expect(calls).toBe(result.rows.length * 2);
  expect(result.rows.length).toBeLessThan(files.length);
  expect(
    matterEvalFailuresOf(
      summarizeMatterPopulation(result.rows),
      files.length,
      result.skipped
    ).length
  ).toBeGreaterThan(0);
  expect(progress.filter((line) => line.startsWith("case ")).length).toBe(
    result.rows.length
  );
  expect(progress.some((line) => line.includes("of 30: failed"))).toBe(true);
});

test("attention-eval-stops-only-on-decided-failure: rejected-only cases rerun, continue and pass", async () => {
  let calls = 0;
  const files = new Array(12).fill(fixture);
  const result = await evaluateMatterFiles(
    files,
    { check: true },
    () => {
      calls += 1;
      return Promise.resolve({
        finalMatters: [],
        metrics: metrics({ rejected: 1 }),
        rejected: [],
      });
    },
    quiet
  );
  expect(result.rows.length).toBe(files.length);
  expect(calls).toBe(files.length * 2);
  expect(
    matterEvalFailuresOf(
      summarizeMatterPopulation(result.rows),
      files.length,
      result.skipped
    )
  ).toEqual([]);
});

test("attention-eval-stops-only-on-decided-failure: too few judged cannot recover; a rerun may recover", async () => {
  const files = new Array(30).fill(fixture);
  const failed = await evaluateMatterFiles(
    files,
    { check: true },
    () => Promise.reject(new Error("synthetic failure")),
    quiet
  );
  expect(failed.skipped.length).toBeLessThan(files.length);
  expect(
    matterEvalFailuresOf(
      summarizeMatterPopulation(failed.rows),
      files.length,
      failed.skipped
    ).length
  ).toBeGreaterThan(0);
  let calls = 0;
  const recovered = await evaluateMatterFiles(
    [fixture],
    { check: true },
    () => {
      calls += 1;
      return Promise.resolve({
        finalMatters: [],
        metrics: metrics({ falseCloses: calls === 1 ? 1 : 0 }),
        rejected: [],
      });
    },
    quiet
  );
  expect(calls).toBe(2);
  expect(
    matterEvalFailuresOf(summarizeMatterPopulation(recovered.rows))
  ).toEqual([]);
});

test("attention-eval-stops-only-on-decided-failure: cli_error skips keep trying while the engine may recover", async () => {
  let calls = 0;
  const files = new Array(8).fill(fixture);
  const result = await evaluateMatterFiles(
    files,
    { check: true },
    () => {
      calls += 1;
      if (calls <= 4) {
        const error = new Error("synthetic CLI hiccup");
        error.name = "cli_error";
        return Promise.reject(error);
      }
      return Promise.resolve({
        finalMatters: [],
        metrics: metrics(),
        rejected: [],
      });
    },
    quiet
  );
  expect(calls).toBe(files.length);
  expect(result.rows.length).toBe(4);
  expect(isEngineUnusableOf(result.rows.length, result.skipped)).toBe(false);
  expect(
    matterEvalFailuresOf(
      summarizeMatterPopulation(result.rows),
      files.length,
      result.skipped
    ).some((failure) => failure.startsWith("only 4 of 8"))
  ).toBe(true);
});
