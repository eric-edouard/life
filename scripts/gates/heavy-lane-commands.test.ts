import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import { laneEnv, memoryShims } from "./heavy-job-fixture";

test("heavy-history-bounded-across-lanes: trim keeps concurrent completions", async () => {
  using state = testWorkspace();
  writeFileSync(
    join(state.path, "history.jsonl"),
    `${Array.from({ length: 2201 }, () => '{"at":0}').join("\n")}\n`
  );
  const jobs = ["light", "sim", "release"].map((lane) =>
    Bun.spawn(["bash", "tools/heavy.sh", "true"], {
      env: laneEnv(state.path, lane),
      stderr: "pipe",
      stdout: "pipe",
    })
  );
  expect(await Promise.all(jobs.map((job) => job.exited))).toEqual([0, 0, 0]);
  const HistoryRowSchema = z.object({ lane: z.string().optional() });
  const rows = readFileSync(join(state.path, "history.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => HistoryRowSchema.parse(JSON.parse(line)));
  expect(rows.length).toBeLessThanOrEqual(2002);
  expect(
    rows
      .slice(-3)
      .map((row) => String(row.lane))
      .sort((a, b) => a.localeCompare(b))
  ).toEqual(["light", "release", "sim"]);
});

test("heavy.sh passes bun run check through unqueued before preflight, and queues once LIFE_CHECK_PREFLIGHT_DONE=1", () => {
  using state = testWorkspace();
  const bin = join(state.path, "bin");
  mkdirSync(bin);
  const fakeBun = join(bin, "bun");
  writeFileSync(
    fakeBun,
    '#!/bin/sh\necho "held=$HEAVY_HELD delegated=$HEAVY_DELEGATED"\n',
    { mode: 0o755 }
  );
  // Fill the single default slot with our live pid so any queued job would block.
  mkdirSync(join(state.path, "check.lock"));
  writeFileSync(join(state.path, "check.lock", "pid"), `${process.pid}\n`);
  const envBase = {
    ...laneEnv(state.path, ""),
    HEAVY_DELEGATED: "1",
    PATH: `${bin}:${process.env.PATH ?? ""}`,
  };
  const passThrough = Bun.spawnSync(
    ["bash", "tools/heavy.sh", "bun", "run", "check"],
    {
      env: { ...envBase, LIFE_CHECK_PREFLIGHT_DONE: "" },
      timeout: 10_000,
    }
  );
  expect(passThrough.exitCode).toBe(0);
  expect(passThrough.stdout.toString().trim()).toBe("held= delegated=");

  const queued = Bun.spawnSync(
    ["bash", "tools/heavy.sh", "bun", "run", "check"],
    {
      env: {
        ...envBase,
        HEAVY_LANE: "release",
        LIFE_CHECK_PREFLIGHT_DONE: "1",
      },
      timeout: 10_000,
    }
  );
  expect(queued.exitCode).toBe(0);
  expect(queued.stdout.toString().trim()).toBe("held=1 delegated=1");
});

test("bun check, bun lint, git push, and 1-10 explicit test files auto-route off default; folder/11+ files and sim swift test route to default", () => {
  using state = testWorkspace();
  const runCmd = (args: string[], lane = "") => {
    const out = Bun.spawnSync(["bash", "tools/heavy.sh", ...args], {
      env: {
        ...laneEnv(state.path, lane),
        // Intercept bun/bunx/swift with a no-op shim so we test heavy.sh routing in milliseconds.
        PATH: `${state.path}/bin:${process.env.PATH ?? ""}`,
      },
      timeout: 15_000,
    });
    expect(out.exitCode).toBe(0);
    const lines = readFileSync(join(state.path, "history.jsonl"), "utf8")
      .trim()
      .split("\n");
    return z
      .object({ lane: z.string(), slot: z.string() })
      .parse(JSON.parse(lines.at(-1) ?? "{}"));
  };
  memoryShims(state.path);
  for (const name of ["bun", "bunx", "swift", "git"]) {
    writeFileSync(join(state.path, "bin", name), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
  }

  expect(runCmd(["git", "push", "--force-with-lease"]).lane).toBe("push");
  expect(runCmd(["bun", "check"]).lane).toBe("light");
  expect(runCmd(["bun", "lint", "--type-aware"]).lane).toBe("light");
  expect(runCmd(["bun", "run", "lint:changed"]).lane).toBe("light");
  expect(runCmd(["bun", "lint:changed"]).lane).toBe("light");
  expect(runCmd(["bun", "scripts/gates/changed-lint.ts"]).lane).toBe("light");
  expect(
    runCmd([
      "bun",
      "scripts/evals/prompt-versions.ts",
      "--run-cases",
      "--stage",
      "observer",
    ]).lane
  ).toBe("eval");
  expect(
    runCmd(["bun", "scripts/evals/replay-turns.ts", "--sample", "5"]).lane
  ).toBe("eval");
  expect(
    runCmd(["bun", "run", "scripts/evals/fact-eval.ts", "--json"]).lane
  ).toBe("eval");
  expect(runCmd(["bun", "test", "--isolate", "a.test.ts"]).lane).toBe("light");
  expect(
    runCmd(["bun", "test", "--timeout", "30000", "a.test.ts", "b.test.ts"]).lane
  ).toBe("light");
  expect(
    runCmd(["bun", "test", "a.test.ts", "b.test.ts", "c.test.ts", "d.test.ts"])
      .lane
  ).toBe("light");
  expect(runCmd(["bun", "test", "apps/server/src/"]).lane).toBe("default");
  expect(runCmd(["bun", "test", "scripts/evals/"]).lane).toBe("default");
  expect(runCmd(["bun", "test", "--parallel=8", "a.test.ts"]).lane).toBe(
    "light"
  );
  expect(runCmd(["bun", "test", "--parallel=8", "apps/server/src/"]).lane).toBe(
    "default"
  );
  expect(
    runCmd([
      "bun",
      "test",
      ...Array.from({ length: 11 }, (_, i) => `t${i}.test.ts`),
    ]).lane
  ).toBe("default");
  expect(runCmd(["swift", "test", "--package-path", "Kit"], "sim").lane).toBe(
    "default"
  );
  expect(runCmd(["swift", "test", "--package-path", "Kit"], "eval").lane).toBe(
    "default"
  );
});
