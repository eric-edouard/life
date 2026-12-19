import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isTestRunnerOf, LIFE_CODE_DIR } from "@life/server/src/core/paths";

// Dec 2026: his `memory/corrections.jsonl` was found deleted. `bun test` sets NODE_ENV=test only when the shell left it
// unset, and the paths read NODE_ENV alone, so a run under an inherited NODE_ENV resolved his real data and a test's
// cleanup (`rmSync(CORRECTIONS)`, as `test-oversight.ts` does) removed it. A test run must resolve its own copy whatever
// NODE_ENV it inherits, and so must the children it spawns.

const PATHS = join(LIFE_CODE_DIR, "apps/server/src/core/paths.ts");
const MEMORY_PATHS = join(
  LIFE_CODE_DIR,
  "apps/server/src/memory/store/memory-paths.ts"
);

const cleanupTest = `import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { OWNER_DATA_DIR } from ${JSON.stringify(PATHS)};
import { CORRECTIONS } from ${JSON.stringify(MEMORY_PATHS)};
test("a test's cleanup", () => {
  rmSync(CORRECTIONS, { force: true });
  const child = Bun.spawnSync(
    [process.execPath, "-e", ${JSON.stringify(`const { OWNER_DATA_DIR } = await import(${JSON.stringify(PATHS)}); console.log(OWNER_DATA_DIR)`)}],
    { env: { ...process.env, NODE_ENV: "" } }
  );
  expect(child.stdout.toString().trim()).toBe(OWNER_DATA_DIR);
  // The run is a test whatever it inherited, so test-only skips (a developer report, for one) hold too.
  expect(Bun.env.NODE_ENV).toBe("test");
  console.log("RESOLVED " + OWNER_DATA_DIR);
});
`;

test("only a test file is the test runner's entry", () => {
  expect(isTestRunnerOf("/x/apps/server/src/core/paths.test.ts")).toBe(true);
  expect(isTestRunnerOf("/x/a_spec.tsx")).toBe(true);
  expect(isTestRunnerOf("/x/apps/server/src/agent-service/life-entry.ts")).toBe(
    false
  );
  expect(isTestRunnerOf("/x/[eval]")).toBe(false);
  expect(isTestRunnerOf("/x/latest.ts")).toBe(false);
});

for (const inherited of ["production", "development", ""]) {
  test(`tests-never-touch-live-corrections: a test run under an inherited NODE_ENV="${inherited}" never removes the live data's corrections`, () => {
    const root = mkdtempSync(join(tmpdir(), "life-live-guard-"));
    try {
      const live = join(root, "home", "Life");
      const corrections = join(live, "memory", "corrections.jsonl");
      mkdirSync(join(live, "memory"), { recursive: true });
      writeFileSync(corrections, '{"kind":"deleted"}\n');
      const suite = join(root, "suite");
      mkdirSync(suite);
      writeFileSync(join(suite, "cleanup.test.ts"), cleanupTest);
      const run = Bun.spawnSync(
        [process.execPath, "test", "./cleanup.test.ts"],
        {
          cwd: suite,
          env: {
            ...process.env,
            HOME: join(root, "home"),
            LIFE_OWNER_DATA_DIR: live,
            LIFE_STATE_DIR: join(root, "state"),
            NODE_ENV: inherited,
          },
          // spawnSync blocks the event loop, so the test timeout cannot cut a hung run.
          timeout: 50_000,
        }
      );
      const out = `${run.stdout.toString()}${run.stderr.toString()}`;
      expect(run.exitCode, out).toBe(0);
      expect(out).toContain("RESOLVED ");
      expect(out).not.toContain(`RESOLVED ${live}`);
      expect(existsSync(corrections)).toBe(true);
      expect(readFileSync(corrections, "utf8")).toBe('{"kind":"deleted"}\n');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }, 60_000);
}
