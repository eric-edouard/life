import { describe, expect, it } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Fixture } from "./check-runner-fixture";
import {
  runPortableCheck,
  setupFixture,
  TIMEOUT_MS,
  tree,
} from "./check-runner-fixture";

const LIVE_STEP_MARKERS = [
  "scripts/gates/cases-check.ts",
  "scripts/gates/scrub-check.ts",
] as const;

const hasAllLiveSteps = (stepLines: string[][]): boolean => {
  const commands = stepLines.map(([cmd]) => cmd ?? "");
  return LIVE_STEP_MARKERS.every((marker) =>
    commands.some((cmd) => cmd.includes(marker))
  );
};

const runLinuxPortableScenario = async (
  f: Fixture
): Promise<{
  code: number;
  passed: string;
  stateEntries: string[];
  stderr: string;
  stepLines: string[][];
  tmpEntries: string[];
}> => {
  const preload = join(f.root, "linux-platform.ts");
  await writeFile(
    preload,
    'Object.defineProperty(process, "platform", { value: "linux" });\n'
  );
  const { code, stderr, stepLines } = await runPortableCheck(f, preload);
  const [stateEntries, tmpEntries, passed] = await Promise.all([
    readdir(f.state),
    readdir(f.tmp),
    readFile(join(f.gitCommon, "life-check-passed"), "utf8"),
  ]);
  return {
    code,
    passed: passed.trim(),
    stateEntries,
    stderr,
    stepLines,
    tmpEntries,
  };
};

describe("check runner portability off Darwin", () => {
  it(
    "skips Mac heavy scheduler off Darwin, uses OS TMPDIR, keeps live steps intact, and records platform=linux",
    async () => {
      const f = await setupFixture([process.execPath, "--no-env-file"]);
      try {
        const res = await runLinuxPortableScenario(f);
        expect(res.code, res.stderr).toBe(0);
        expect({
          hasLiveSteps: hasAllLiveSteps(res.stepLines),
          passed: res.passed,
          stateEntries: res.stateEntries,
          tmpEntries: res.tmpEntries,
          usesOsTmpWithoutHeavy:
            res.stepLines.length > 0 &&
            res.stepLines.every(
              ([, stepTmp, heavyHeld]) =>
                stepTmp?.startsWith(join(f.tmp, "life-check-")) === true &&
                heavyHeld === ""
            ),
        }).toStrictEqual({
          hasLiveSteps: true,
          passed: expect.stringContaining(`${tree} v2=`),
          stateEntries: [],
          tmpEntries: [],
          usesOsTmpWithoutHeavy: true,
        });
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );
});
