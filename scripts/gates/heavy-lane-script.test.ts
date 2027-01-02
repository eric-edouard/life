import { describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import { memoryShims } from "./heavy-job-fixture";

describe("heavy lane script", (): void => {
  // scripts/gates/heavy-lane.ts: a heavy script runs itself again inside heavy.sh's lane, or at once inside a held slot (26 Nov:
  // a builder's plain push ran the full check beside other heavy jobs).
  const script = (state: string, extra: Record<string, string>) => {
    const file = join(state, "job.ts");
    writeFileSync(
      file,
      `import { inHeavyLane } from ${JSON.stringify(join(import.meta.dir, "heavy-lane"))};
await inHeavyLane("release");
console.log(\`held=\${process.env.HEAVY_HELD} lane=\${process.env.HEAVY_LANE}\`);`
    );
    return Bun.spawnSync([process.execPath, file], {
      env: {
        ...process.env,
        HEAVY_HELD: "",
        HEAVY_LANE: "",
        LIFE_TOOLS_STATE: state,
        ...extra,
      },
      timeout: 15_000,
    })
      .stdout.toString()
      .trim();
  };

  it("a heavy script takes its lane before it runs", () => {
    using state = testWorkspace();
    expect(script(state.path, {})).toBe("held=1 lane=release");
  }, 30_000);

  it("a heavy script inside a held slot runs at once, even with every slot held", () => {
    using state = testWorkspace();
    for (const lock of ["check.lock", "check.lock.release"]) {
      mkdirSync(join(state.path, lock));
      writeFileSync(join(state.path, lock, "pid"), `${process.pid}\n`);
    }
    expect(script(state.path, { HEAVY_HELD: "1" })).toBe("held=1 lane=");
  }, 30_000);

  it("light runs beside a heavy job, and sim keeps its own lock name and records metadata + history.jsonl", () => {
    using state = testWorkspace();
    memoryShims(state.path);
    const env = {
      ...process.env,
      HEAVY_HELD: "",
      LIFE_TOOLS_STATE: state.path,
      PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
    };
    const out = Bun.spawnSync(
      [
        "bash",
        "tools/heavy.sh",
        "sh",
        "-c",
        'cat "$LIFE_TOOLS_STATE/check.lock.sim/meta" && HEAVY_HELD= HEAVY_LANE=light bash tools/heavy.sh true && exit 7',
      ],
      {
        env: { ...env, HEAVY_LANE: "sim" },
        timeout: 15_000,
      }
    );
    expect(out.exitCode).toBe(7);
    expect(out.stdout.toString()).toContain("check.lock.sim/meta");
    const lines = readFileSync(join(state.path, "history.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(2);
    const entry = z
      .object({
        lane: z.string(),
        rc: z.number(),
        slot: z.string(),
        wait_s: z.number(),
      })
      .parse(JSON.parse(lines[1] ?? "{}"));
    expect(entry.lane).toBe("sim");
    expect(entry.slot).toBe("check.lock.sim");
    expect(entry.rc).toBe(7);
    expect(entry.wait_s).toBeGreaterThanOrEqual(0);
  });
});
