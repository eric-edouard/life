import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  finishJob,
  liveSlotHolder,
  memoryShims,
  queuedJob,
  readUntil,
} from "./heavy-job-fixture";

describe("heavy lane locks", (): void => {
  // tools/heavy.sh: a lane's lock must be freed at exit, and a dead holder's lock taken over (26 Nov: a phone install
  // waited 27 minutes on the lock a finished Life.app build left behind).
  const run = (state: string) =>
    Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: "release",
        LIFE_TOOLS_STATE: state,
      },
      timeout: 15_000,
    }).exitCode;

  it("a lane runs twice in a row", () => {
    using state = testWorkspace();
    expect(run(state.path)).toBe(0);
    expect(run(state.path)).toBe(0);
  });

  it("a dead holder's lane lock is taken over", () => {
    using state = testWorkspace();
    mkdirSync(join(state.path, "check.lock.release"));
    writeFileSync(join(state.path, "check.lock.release", "pid"), "999999\n");
    expect(run(state.path)).toBe(0);
  });

  it("a job inside a held slot runs at once, even on its own lane's lock", () => {
    using state = testWorkspace();
    mkdirSync(join(state.path, "check.lock.release"));
    writeFileSync(
      join(state.path, "check.lock.release", "pid"),
      `${process.pid}\n`
    );
    const out = Bun.spawnSync(["bash", "tools/heavy.sh", "true"], {
      env: {
        ...process.env,
        HEAVY_HELD: "1",
        HEAVY_LANE: "release",
        LIFE_TOOLS_STATE: state.path,
      },
      timeout: 15_000,
    });
    expect(out.exitCode).toBe(0);
  });

  // Regression case: heavy-mac-beside-release (22 Dec 2026): Life.app's build shared the phone build's lane, so the Mac
  // waited up to an hour for it.
  it("heavy-mac-beside-release: a Life.app build starts beside a phone build, passes the job it pauses, and holds the next one", async () => {
    using state = testWorkspace();
    memoryShims(state.path);
    const phone = await liveSlotHolder(state.path, "check.lock.release");
    const paused = queuedJob(state.path);
    await readUntil(paused.stderr, "guard=mem/swap/release/land");
    const mac = queuedJob(state.path, "mac");
    await readUntil(mac.stdout, "READY");
    phone.kill();
    await phone.exited;
    const check = queuedJob(state.path, "sim");
    await readUntil(check.stderr, "lane=sim, slots=1, slot=check.lock.mac");
    expect(paused.exitCode).toBeNull();
    expect(mac.exitCode).toBeNull();
    await finishJob(mac);
    await readUntil(paused.stdout, "READY");
    await finishJob(paused);
    await readUntil(check.stdout, "READY");
    await finishJob(check);
  });
});
