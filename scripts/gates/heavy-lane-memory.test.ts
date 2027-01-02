import { describe, expect, it } from "bun:test";

import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  laneEnv,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

const LOW_FREE_PERCENT = 9;
const HEALTHY_FREE_PERCENT = 75;
const HIGH_SWAP_MB = 20_001;
const MEMORY_TEST_TIMEOUT_MS = 30_000;

const awaitReadyAndFinish = async (
  job: ReturnType<typeof queuedJob>
): Promise<number | null> => {
  await readUntil(job.stdout, "READY");
  await finishJob(job);
  return job.exitCode;
};

const runBlockedDefault = async (
  free: number,
  swap: number
): Promise<number | null> => {
  using state = testWorkspace();
  memoryShims(state.path, free, swap);
  const job = queuedJob(state.path);
  try {
    await readUntil(job.stderr, "guard=mem/swap/release/land");
    memoryShims(state.path);
    return await awaitReadyAndFinish(job);
  } finally {
    job.kill();
    await job.exited;
  }
};

const runReleaseThenDefault = async (): Promise<number | null> => {
  using state = testWorkspace();
  memoryShims(state.path);
  const release = queuedJob(state.path, "release");
  const queuedJobs: ReturnType<typeof queuedJob>[] = [release];
  try {
    await readUntil(release.stdout, "READY");
    const queued = queuedJob(state.path);
    queuedJobs.push(queued);
    await readUntil(queued.stderr, "guard=mem/swap/release/land");
    await finishJob(release);
    return await awaitReadyAndFinish(queued);
  } finally {
    for (const job of queuedJobs) {
      job.kill();
    }
    await Promise.all(
      queuedJobs.map(
        (job: ReturnType<typeof queuedJob>): Promise<number> => job.exited
      )
    );
  }
};

describe("heavy lane memory and release guards", (): void => {
  for (const [label, free, swap] of [
    ["low memory", LOW_FREE_PERCENT, 0],
    ["high swap", HEALTHY_FREE_PERCENT, HIGH_SWAP_MB],
  ] as const) {
    it(
      `default slot still blocks on ${label}`,
      async (): Promise<void> => {
        expect(await runBlockedDefault(free, swap)).toBe(0);
      },
      MEMORY_TEST_TIMEOUT_MS
    );
  }

  it(
    "release lane runs immediately and pauses queued default jobs until it finishes",
    async (): Promise<void> => {
      expect(await runReleaseThenDefault()).toBe(0);
    },
    MEMORY_TEST_TIMEOUT_MS
  );

  for (const lane of ["eval", "light"] as const) {
    it(
      `${lane} lane blocks on low memory and resumes once memory clears`,
      async (): Promise<void> => {
        using state = testWorkspace();
        memoryShims(state.path, LOW_FREE_PERCENT, 0);
        const job = queuedJob(state.path, lane);
        try {
          await readUntil(job.stderr, `lane=${lane}, guard=mem/swap`);
          memoryShims(state.path);
          expect(await awaitReadyAndFinish(job)).toBe(0);
        } finally {
          job.kill();
          await job.exited;
        }
      },
      MEMORY_TEST_TIMEOUT_MS
    );
  }
});

it(
  "remote phone work lends only the default slot and drains it before resuming",
  async () => {
    using state = testWorkspace();
    memoryShims(state.path);
    const release = queuedJob(state.path, "release");
    const jobs = [release];
    try {
      await readUntil(release.stdout, "READY");
      const env = {
        ...laneEnv(state.path, "release"),
        HEAVY_HELD: "1",
        HEAVY_RELEASE_OWNER: String(release.pid),
        LIFE_HEAVY_POLL: "0.1",
        PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
      };
      const remote = ["bash", "tools/heavy.sh", "--release-remote"];
      expect(
        Bun.spawnSync(remote, { env: { ...env, HEAVY_RELEASE_OWNER: "0" } })
          .exitCode
      ).toBe(1);
      expect(Bun.spawnSync(remote, { env }).exitCode).toBe(0);
      const other = queuedJob(state.path, "release");
      const worker = queuedJob(state.path);
      jobs.push(other, worker);
      await readUntil(other.stderr, "waiting (lane=release");
      await readUntil(worker.stdout, "READY");
      const resume = Bun.spawn(["bash", "tools/heavy.sh", "--release-local"], {
        env,
        stderr: "pipe",
        timeout: MEMORY_TEST_TIMEOUT_MS,
      });
      await readUntil(resume.stderr, "resuming release");
      const next = queuedJob(state.path);
      jobs.push(next);
      await finishJob(worker);
      expect(await resume.exited).toBe(0);
      await readUntil(next.stderr, "waiting (lane=default");
      await finishJob(release);
      await readUntil(other.stdout, "READY");
      await finishJob(other);
      await finishJob(next);
    } finally {
      for (const job of jobs) {
        job.kill();
      }
      await Promise.all(jobs.map((job) => job.exited));
    }
  },
  MEMORY_TEST_TIMEOUT_MS
);

it(
  "waits for memory before local fallback even with no default worker",
  async () => {
    using state = testWorkspace();
    memoryShims(state.path, LOW_FREE_PERCENT);
    const release = queuedJob(state.path, "release");
    try {
      await readUntil(release.stdout, "READY");
      const resume = Bun.spawn(
        ["bash", "tools/heavy.sh", "--release-fallback"],
        {
          env: {
            ...laneEnv(state.path, "release"),
            HEAVY_HELD: "1",
            HEAVY_RELEASE_OWNER: String(release.pid),
            LIFE_HEAVY_POLL: "0.1",
            PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
          },
          stderr: "pipe",
          timeout: MEMORY_TEST_TIMEOUT_MS,
        }
      );
      await readUntil(resume.stderr, "resuming release");
      memoryShims(state.path);
      expect(await resume.exited).toBe(0);
      await finishJob(release);
    } finally {
      release.kill();
      await release.exited;
    }
  },
  MEMORY_TEST_TIMEOUT_MS
);
