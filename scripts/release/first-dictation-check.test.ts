import { expect, it } from "bun:test";
import { join } from "node:path";

import type { exec } from "@life/server/src/core/proc";

import { verifyFirstDictation } from "./first-dictation-check";
import {
  LaunchCheckFailed,
  LaunchCheckUnavailable,
} from "./phone-launch-check";

const REPO = join(import.meta.dir, "../..");

/** A `swift test` that ends each time as the next of `ends`. */
const swift = (...ends: [code: number, stdout: string][]) => {
  let runs = 0;
  const run = (async () => {
    const [code, stdout] = ends[runs] ?? [1, ""];
    runs += 1;
    return { code, stderr: "", stdout, timedOut: false };
  }) as unknown as typeof exec;
  return { run, runs: () => runs };
};

it("lets a build through only when the words were really heard", async (): Promise<void> => {
  const heard: [number, string] = [0, "real speech: true"];
  const failed: [number, string] = [1, "✘ Test aFirstFrenchDictation failed"];
  const first = swift(heard);
  await verifyFirstDictation(REPO, first.run);
  expect(first.runs()).toBe(1);
  await verifyFirstDictation(REPO, swift(failed, heard).run);
  await expect(
    verifyFirstDictation(REPO, swift(failed, failed).run)
  ).rejects.toBeInstanceOf(LaunchCheckFailed);
});

it("makes the release wait when this Mac can't tell", async (): Promise<void> => {
  const ends: [number, string][] = [
    [0, "Test run with 0 tests passed"],
    [1, "error: no such module"],
    [1, "✘ Test failed: this Mac has no French voice"],
  ];
  await Promise.all(
    ends.map((end) =>
      expect(
        verifyFirstDictation(REPO, swift(end, end).run)
      ).rejects.toBeInstanceOf(LaunchCheckUnavailable)
    )
  );
});

it("skips a release cut before the check existed", async (): Promise<void> => {
  const none = swift();
  await verifyFirstDictation("/nowhere", none.run);
  expect(none.runs()).toBe(0);
});
