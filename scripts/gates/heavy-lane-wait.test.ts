import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

process.env.LIFE_HEAVY_POLL = "0.1";
describe("heavy lane wait", (): void => {
  it("waiting on a full light lane prints holder metadata to stderr and a stale pid-less lock is reaped", async () => {
    using state = testWorkspace();
    memoryShims(state.path);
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
          PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
        },
        timeout: 15_000,
      }).exitCode
    ).toBe(0);

    // When all 3 light slots are held by live holders, a 4th waiter prints one status line naming a holder.
    const first = queuedJob(state.path, "light");
    const second = queuedJob(state.path, "light");
    const third = queuedJob(state.path, "light");
    const holders = [first, second, third];
    try {
      await Promise.all(
        holders.map((holder) => readUntil(holder.stdout, "READY"))
      );
      const waiter = queuedJob(state.path, "light");
      try {
        await readUntil(
          waiter.stderr,
          "[heavy] waiting (lane=light, holder=sh -c"
        );
        await finishJob(first);
        await readUntil(waiter.stdout, "READY");
        await finishJob(waiter);
      } finally {
        waiter.kill();
        await waiter.exited;
      }
      await Promise.all([finishJob(second), finishJob(third)]);
    } finally {
      for (const holder of holders) {
        holder.kill();
      }
      await Promise.all(holders.map((holder) => holder.exited));
    }
  });

  it("lets TestFlight's production priority release lane jump ahead of a non-priority release waiter and reaps stale priority markers", async () => {
    using state = testWorkspace();
    // A stale release.priority.<dead-pid> marker is reaped and does not block a non-priority release job.
    const staleMarker = join(state.path, "release.priority.999999");
    writeFileSync(staleMarker, "");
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
    expect(existsSync(staleMarker)).toBe(false);

    const holder = queuedJob(state.path, "release");
    try {
      await readUntil(holder.stdout, "READY");
      const normalWaiter = queuedJob(state.path, "release");
      // Exercise the real production wiring: testflight-delivery.ts -> inHeavyLane("release", ..., { priority: true }) -> tools/heavy.sh.
      const tfEntry = join(state.path, "enter-tf-release.ts");
      const tfModule = join(
        import.meta.dir,
        "../release/testflight-delivery.ts"
      );
      writeFileSync(
        tfEntry,
        [
          `import { realDeliveryIo } from ${JSON.stringify(tfModule)};`,
          "await realDeliveryIo().enterReleaseLane();",
          "console.log('READY');",
          "for await (const _ of Bun.stdin.stream()) break;",
          "",
        ].join("\n")
      );
      const priorityWaiter = Bun.spawn([process.execPath, tfEntry], {
        env: {
          ...process.env,
          HEAVY_HELD: "",
          HEAVY_LANE: "",
          HEAVY_PRIORITY: "",
          LIFE_HEAVY_POLL: "0.1",
          LIFE_TOOLS_STATE: state.path,
        },
        stderr: "pipe",
        stdin: "pipe",
        stdout: "pipe",
        timeout: 20_000,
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
