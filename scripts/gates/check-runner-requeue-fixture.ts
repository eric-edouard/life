import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { Fixture } from "./check-runner-fixture";
import {
  check,
  fixtureEnv,
  hasPath,
  setupFixture,
  TIMEOUT_MS,
} from "./check-runner-fixture";
import {
  finishJob,
  liveSlotHolder,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

const invalidateOnAdmission = async (f: Fixture): Promise<void> => {
  const prime = Bun.spawn([...f.runner, check], {
    cwd: f.cwd,
    env: fixtureEnv(f, "portable-pass"),
    stdout: "ignore",
  });
  assert.ok((await prime.exited) === 0, "failed to prime proof");
  // Invalidate the proof as soon as the queued check actually owns the light lane.
  const git = join(f.bin, "git");
  await writeFile(
    git,
    (await readFile(git, "utf8")).replace(
      "status) ;;",
      'status) if [ "$HEAVY_LANE" = light ]; then rm -f "$GIT_COMMON_DIR/life-check-passed"; fi ;;'
    )
  );
  await writeFile(join(f.bin, "python3"), "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
};

const runQueuedCheck = async (
  f: Fixture,
  isLanding: boolean
): Promise<void> => {
  const holder = await liveSlotHolder(f.state, "check.lock");
  const proc = Bun.spawn([...f.runner, check, "--unless-passed"], {
    cwd: f.cwd,
    env: fixtureEnv(f, "portable-pass", [
      ["HEAVY_HELD", ""],
      ["LIFE_HEAVY_POLL", "0.05"],
      ["HEAVY_LANE", isLanding ? "land" : ""],
    ]),
    stderr: "pipe",
    stdout: "ignore",
    timeout: TIMEOUT_MS,
  });

  let exitCode: number;
  try {
    await readUntil(proc.stderr, isLanding ? "lane=land" : "lane=default");
    assert.ok(
      !(await hasPath(join(f.state, "check.lock.light"))),
      "light is still held"
    );
    await finishJob(queuedJob(f.state, "light"));
    assert.ok(proc.exitCode === null, "check finished while blocked");
  } finally {
    await finishJob(holder);
    exitCode = await proc.exited;
  }
  assert.ok(exitCode === 0, "requeued check failed");
};

export const runInvalidatedCheck = async (
  runner: string[],
  isLanding: boolean
): Promise<string[]> => {
  const f = await setupFixture(runner);
  try {
    await invalidateOnAdmission(f);
    await runQueuedCheck(f, isLanding);
    return (await readFile(join(f.state, "history.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map(
        (line: string): string =>
          z.object({ lane: z.string() }).parse(JSON.parse(line)).lane
      );
  } finally {
    await rm(f.root, { force: true, recursive: true });
  }
};
