import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testWorkspace } from "./test-workspace";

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

test("a lane runs twice in a row", () => {
  using state = testWorkspace();
  expect(run(state.path)).toBe(0);
  expect(run(state.path)).toBe(0);
});

test("a dead holder's lane lock is taken over", () => {
  using state = testWorkspace();
  mkdirSync(join(state.path, "check.lock.release"));
  writeFileSync(join(state.path, "check.lock.release", "pid"), "999999\n");
  expect(run(state.path)).toBe(0);
});

test("a job inside a held slot runs at once, even on its own lane's lock", () => {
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

test("a job runs at niceness 10 at least, never stacked inside another heavy job", () => {
  using state = testWorkspace();
  const nice = (...outer: string[]) =>
    Number(
      Bun.spawnSync(
        [...outer, "bash", "tools/heavy.sh", "sh", "-c", "ps -o nice= -p $$"],
        {
          env: {
            ...process.env,
            HEAVY_HELD: "",
            HEAVY_LANE: "release",
            LIFE_TOOLS_STATE: state.path,
          },
          timeout: 15_000,
        }
      ).stdout.toString()
    );
  const once = nice();
  expect(once).toBeGreaterThanOrEqual(10);
  expect(
    nice("env", "HEAVY_HELD=", "HEAVY_LANE=light", "bash", "tools/heavy.sh")
  ).toBe(once);
});

// scripts/heavy-lane.ts: a heavy script runs itself again inside heavy.sh's lane, or at once inside a held slot (26 Nov:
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

test("a heavy script takes its lane before it runs", () => {
  using state = testWorkspace();
  expect(script(state.path, {})).toBe("held=1 lane=release");
}, 30_000);

test("a heavy script inside a held slot runs at once, even with every slot held", () => {
  using state = testWorkspace();
  for (const lock of ["check.lock", "check.lock.2", "check.lock.release"]) {
    mkdirSync(join(state.path, lock));
    writeFileSync(join(state.path, lock, "pid"), `${process.pid}\n`);
  }
  expect(script(state.path, { HEAVY_HELD: "1" })).toBe("held=1 lane=");
}, 30_000);
