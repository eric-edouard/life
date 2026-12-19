import { describe, expect, it } from "bun:test";
import { mkdirSync, utimesSync } from "node:fs";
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
});
