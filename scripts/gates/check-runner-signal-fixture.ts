import { describe, expect, it } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { untilAnswers } from "@life/server/src/core/proc";

import type { Fixture } from "./check-runner-fixture";
import {
  check,
  fixtureEnv,
  hasPath,
  POLL_EVERY_MS,
  POLL_LIMIT_MS,
  SIGTERM_TIMEOUT_MS,
  setupFixture,
  TIMEOUT_MS,
} from "./check-runner-fixture";

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// Run the real gate and process groups, with only the steps involved in cancellation.
const startCheck = async (
  f: Fixture,
  mode: string
): Promise<Bun.Subprocess<"ignore", "ignore", "pipe">> => {
  const preload = join(f.root, "signal-steps.ts");
  const gates = JSON.stringify(import.meta.dir);
  await writeFile(
    preload,
    `
    import { mock } from "bun:test";
    const gates = ${gates};
    const trees = await import(gates + "/check-trees.ts");
    const scope = await import(gates + "/check-scope.ts");
    const runner=await import(gates+"/check-runner.ts");
    const judge=runner.createWaveJudge;
    mock.module(gates+"/check-runner.ts",()=>({...runner,createWaveJudge:(ctx)=>judge({...ctx,checkTiming:true,isPromotion:process.env.MODE.startsWith("interrupted")})}));
    mock.module(gates + "/check-trees.ts", () => ({
      ...trees, checkLaneOf: () => "default", readCleanTree: () => null,
      readCheckChanges: () => ({baseRef: "", changed: ["apps/server/src/fixture.ts"]})
    }));
    mock.module(gates + "/check-scope.ts", () => ({
      ...scope, scopedSteps: ({baselines, test}) => ({baselines, test})
    }));
  `
  );
  return Bun.spawn([...f.runner, "--preload", preload, check], {
    cwd: f.cwd,
    env: fixtureEnv(f, mode, [["LIFE_CHECK_PREFLIGHT_DONE", "1"]]),
    stderr: "pipe",
    stdout: "ignore",
    timeout: TIMEOUT_MS,
  });
};

const SIGTERM_EXIT = 143;
const readChild = (marker: string): Promise<number> =>
  untilAnswers(
    async (): Promise<number | undefined> => {
      const path = join(marker, "child.pid");
      return (await hasPath(path))
        ? Number(await readFile(path, "utf8"))
        : undefined;
    },
    "detached step ready",
    POLL_LIMIT_MS,
    POLL_EVERY_MS
  );

const readReadyStep = async (
  f: Fixture
): Promise<{ pid: number; tmp: string; alive: boolean; temp: boolean }> => {
  const pid = await readChild(f.marker);
  const tmp = (await readFile(join(f.marker, "run.tmp"), "utf8")).trim();
  const alive = pid > 0 && isAlive(pid);
  const temp =
    tmp.startsWith(join(f.tmp, "life-check-")) && (await hasPath(tmp));
  return { pid, tmp, alive, temp };
};

const signalResult = async (
  f: Fixture,
  mode: string
): Promise<{
  alive: boolean;
  code: number;
  removed: boolean;
  running: number;
  temp: boolean;
}> => {
  const proc = await startCheck(f, mode);
  try {
    const { pid, tmp, alive, temp } = await readReadyStep(f);
    proc.kill("SIGTERM");
    const code = await proc.exited;
    await untilAnswers(
      (): Promise<true | undefined> =>
        Promise.resolve(isAlive(pid) ? undefined : true),
      "child killed on sigterm",
      POLL_LIMIT_MS,
      POLL_EVERY_MS
    );
    return {
      alive,
      code,
      removed: !(await hasPath(tmp)),
      running: (await readdir(join(f.cwd, "derived/check/running"))).length,
      temp,
    };
  } finally {
    if (proc.exitCode === null) {
      proc.kill("SIGTERM");
    }
    await proc.exited;
  }
};

const verifySignal = (
  runner: string[],
  mode: "sigterm" | "slow-sigterm"
): void => {
  describe("runner signal cleanup", () => {
    it(
      `terminates the detached child and removes its temp dir (${mode})`,
      async () => {
        const f = await setupFixture(runner);
        try {
          const { running, ...outcome } = await signalResult(f, mode);
          expect(outcome).toStrictEqual({
            alive: true,
            code: SIGTERM_EXIT,
            removed: true,
            temp: true,
          });
          expect(running).toBeGreaterThan(0);
        } finally {
          await rm(f.root, { force: true, recursive: true });
        }
      },
      SIGTERM_TIMEOUT_MS
    );
  });
};

export { startCheck, verifySignal };
