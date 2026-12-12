import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

test("heavy-default-three-slots: three default jobs run together and a fourth waits", async () => {
  using state = testWorkspace();
  memoryShims(state.path);
  const jobs: ReturnType<typeof queuedJob>[] = [];
  try {
    for (let i = 0; i < 3; i += 1) {
      const job = queuedJob(state.path);
      jobs.push(job);
      // biome-ignore lint/performance/noAwaitInLoops: establish acquisition order before queuing the next job
      await readUntil(job.stdout, "READY");
    }
    const fourth = queuedJob(state.path);
    jobs.push(fourth);
    await readUntil(fourth.stderr, "slots=3, slot=check.lock, holder=");
    expect(jobs.slice(0, 3).every((job) => job.exitCode === null)).toBe(true);
    await finishJob(jobs[1] as ReturnType<typeof queuedJob>);
    await readUntil(fourth.stdout, "READY");
    await Promise.all(
      [jobs[0], jobs[2], fourth].map((job) =>
        finishJob(job as ReturnType<typeof queuedJob>)
      )
    );
    const history = readFileSync(join(state.path, "history.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { slot: string });
    expect(history.map((entry) => entry.slot).sort()).toEqual([
      "check.lock",
      "check.lock.2",
      "check.lock.2",
      "check.lock.3",
    ]);
  } finally {
    for (const job of jobs) {
      job.kill();
    }
    await Promise.all(jobs.map((job) => job.exited));
  }
}, 30_000);

test("land drains every default slot before starting", async () => {
  using state = testWorkspace();
  memoryShims(state.path);
  const jobs: ReturnType<typeof queuedJob>[] = [];
  try {
    for (let i = 0; i < 3; i += 1) {
      const job = queuedJob(state.path);
      jobs.push(job);
      // biome-ignore lint/performance/noAwaitInLoops: establish slot order
      await readUntil(job.stdout, "READY");
    }
    const land = queuedJob(state.path, "land");
    jobs.push(land);
    await readUntil(land.stderr, "slot=check.lock,");
    await finishJob(jobs[0] as ReturnType<typeof queuedJob>);
    await readUntil(land.stderr, "slot=check.lock.2,");
    await finishJob(jobs[1] as ReturnType<typeof queuedJob>);
    await readUntil(land.stderr, "slot=check.lock.3,");
    await finishJob(jobs[2] as ReturnType<typeof queuedJob>);
    await readUntil(land.stdout, "READY");
    await finishJob(land);
  } finally {
    for (const job of jobs) {
      job.kill();
    }
    await Promise.all(jobs.map((job) => job.exited));
  }
}, 30_000);
