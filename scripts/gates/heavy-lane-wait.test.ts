import { describe, expect, it } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import { finishJob, queuedJob, readUntil } from "./heavy-job-fixture";

process.env.LIFE_HEAVY_POLL = "0.1";
describe("heavy lane wait", (): void => {
  it("waiting on a held lane prints holder metadata to stderr and a stale pid-less lock is reaped", async () => {
    using state = testWorkspace();
    // A pid-less lock older than 10 s (holder crashed between mkdir and pid write) is reaped.
    const stale = join(state.path, "check.lock.light");
    mkdirSync(stale);
    const old = new Date(0);
    utimesSync(stale, old, old);
    expect(
      Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
        env: {
          ...process.env,
          HEAVY_HELD: "",
          HEAVY_LANE: "light",
          LIFE_TOOLS_STATE: state.path,
        },
        timeout: 15_000,
      }).exitCode
    ).toBe(0);

    // When a live holder owns the lane, the waiter prints one status line naming it.
    const holder = queuedJob(state.path, "light");
    try {
      await readUntil(holder.stdout, "READY");
      const waiter = queuedJob(state.path, "light");
      try {
        await readUntil(
          waiter.stderr,
          "[heavy] waiting (lane=light, holder=sh -c"
        );
        await finishJob(holder);
        await readUntil(waiter.stdout, "READY");
        await finishJob(waiter);
      } finally {
        waiter.kill();
        await waiter.exited;
      }
    } finally {
      holder.kill();
      await holder.exited;
    }
  });

  it("lets a priority release waiter jump ahead of a non-priority release waiter and reaps stale priority markers", async () => {
    using state = testWorkspace();
    // A stale release.priority.<dead-pid> marker is reaped and does not block a non-priority release job.
    writeFileSync(join(state.path, "release.priority.999999"), "");
    expect(
      Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
        env: {
          ...process.env,
          HEAVY_HELD: "",
          HEAVY_LANE: "release",
          LIFE_TOOLS_STATE: state.path,
        },
        timeout: 15_000,
      }).exitCode
    ).toBe(0);

    const holder = queuedJob(state.path, "release");
    try {
      await readUntil(holder.stdout, "READY");
      const normalWaiter = queuedJob(state.path, "release");
      const priorityWaiter = queuedJob(state.path, "release", {
        HEAVY_PRIORITY: "1",
      });
      try {
        await Promise.all([
          readUntil(normalWaiter.stderr, "[heavy] waiting (lane=release"),
          readUntil(priorityWaiter.stderr, "[heavy] waiting (lane=release"),
        ]);
        await finishJob(holder);
        // Priority release waiter acquires the lane before the non-priority waiter.
        await readUntil(priorityWaiter.stdout, "READY");
        await finishJob(priorityWaiter);
        await readUntil(normalWaiter.stdout, "READY");
        await finishJob(normalWaiter);
      } finally {
        normalWaiter.kill();
        priorityWaiter.kill();
        await Promise.all([normalWaiter.exited, priorityWaiter.exited]);
      }
    } finally {
      holder.kill();
      await holder.exited;
    }
  });
});
