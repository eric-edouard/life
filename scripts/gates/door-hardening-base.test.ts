import { describe, expect, test as it } from "bun:test";

import { recordPassed } from "./check-trees";
import { isDoorMerge, makeCommandHarness } from "./door-hardening-fixture.test";

const TARGET = "production";

const commandFixture = makeCommandHarness();
const DOOR_TEST_TIMEOUT_MS = 30_000;

// Regression case: door-base-in-head (requires proof for the actual combined tree)
const resetHarness = (
  f: ReturnType<typeof commandFixture>,
  base: string
): void => {
  f.git("checkout", "-qf", "production");
  f.git("update-ref", "refs/heads/production", base);
  f.config.baseOid = base;
  f.config.pr.headRefOid = f.head;
  f.cleanup();
};

const advanceMain = (
  f: ReturnType<typeof commandFixture>,
  path: string,
  content: string
): void => {
  f.git("checkout", "-q", "production");
  f.write(path, content);
  f.git("add", path);
  f.git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "c"
  );
  f.config.baseOid = f.git("rev-parse", "HEAD");
};

describe("door-base-in-head", () => {
  it(
    "allows clean main advances with proof for the combined tree",
    async () => {
      const f = commandFixture();
      const base = f.git("rev-parse", "production");
      try {
        advanceMain(f, "apps/b.ts", "moved\n");
        const stale = await f.run("merge-pr.ts", ["7", "--check-only"]);
        expect(stale.exitCode).toBe(1);
        expect(stale.stderr).toContain("lacks matching check evidence");
        const tree = f.git(
          "merge-tree",
          "--write-tree",
          f.config.baseOid,
          f.head
        );
        recordPassed(f.dir, tree, { base: f.config.baseOid, full: true });
        expect((await f.run("merge-pr.ts", ["7"])).exitCode).toBe(0);
        expect(f.git("rev-parse", `${TARGET}^{tree}`)).toBe(tree);
        expect(f.git("log", "-1", "--format=%b", "production")).toContain(
          `Merged-through-door: ${f.head} ${tree}`
        );
      } finally {
        resetHarness(f, base);
      }
    },
    DOOR_TEST_TIMEOUT_MS
  );

  it(
    "refuses an already integrated edit without new proof unless --ignore-base",
    async () => {
      const f = commandFixture();
      const base = f.git("rev-parse", "production");
      const merged = (): boolean => f.calls().some(isDoorMerge);
      try {
        advanceMain(f, "apps/a.ts", "head\n");
        const checkOnly = await f.run("merge-pr.ts", ["7", "--check-only"]);
        const ignoreBase = await f.run("merge-pr.ts", [
          "7",
          "--check-only",
          "--ignore-base",
        ]);
        const merge = await f.run("merge-pr.ts", ["7"]);
        for (const result of [checkOnly, merge]) {
          expect(result.exitCode).toBe(1);
          expect(result.stderr).toContain("lacks matching check evidence");
        }
        expect(ignoreBase.exitCode).toBe(0);
        expect(merged()).toBe(false);
      } finally {
        resetHarness(f, base);
      }
    },
    DOOR_TEST_TIMEOUT_MS
  );
});
