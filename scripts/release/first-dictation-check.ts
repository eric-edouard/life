import { existsSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { MIN } from "@life/server/src/core/clock";
import { exec } from "@life/server/src/core/proc";

import {
  LaunchCheckFailed,
  LaunchCheckUnavailable,
} from "./phone-launch-check";

// Before pilots get a build: a first French dictation on Apple's real engine, with no speech model yet and a computer
// that never answers (`RealSpeechTests`). Tests that fake the engine passed twice while a pilot's dictation failed.

const SUITE = "RealSpeechTests";
const SUITE_FILE = `apps/ios/Kit/Tests/FieldDictationTests/${SUITE}.swift`;
const LIMIT: number = 20 * MIN;

/** Throws `LaunchCheckFailed` when the words didn't come twice, `LaunchCheckUnavailable` when this Mac can't tell. */
export const verifyFirstDictation = async (
  source: string,
  run: typeof exec = exec
): Promise<void> => {
  // A release cut before the check existed.
  if (!existsSync(join(source, SUITE_FILE))) {
    return;
  }
  const hear = async (): Promise<string | undefined> => {
    const result = await run(
      ["swift", "test", "--package-path", "apps/ios/Kit", "--filter", SUITE],
      {
        cwd: source,
        env: { ...process.env, LIFE_REAL_SPEECH: "1" },
        group: true,
        timeout: LIMIT,
      }
    );
    const said = `${result.stdout}\n${result.stderr}`;
    return result.code === 0 && said.includes("real speech:")
      ? undefined
      : said;
  };
  if ((await hear()) === undefined) {
    return;
  }
  const said = await hear();
  if (said === undefined) {
    return;
  }
  // Its words came or didn't: anything else (no compile, no French voice) says nothing of the build.
  if (said.includes("✘ Test") && !said.includes("no French voice")) {
    throw new LaunchCheckFailed(
      "A first French dictation brought no words on Apple's own engine without a computer."
    );
  }
  throw new LaunchCheckUnavailable(
    `The first dictation check could not run: ${said.trim().slice(-800)}`
  );
};
