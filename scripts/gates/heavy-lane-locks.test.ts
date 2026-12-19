import { describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";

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
});
