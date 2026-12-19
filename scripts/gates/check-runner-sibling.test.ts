import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { INTERRUPTED_CHECK } from "./check-interruption";
import { hasPath, setupFixture, TIMEOUT_MS } from "./check-runner-fixture";
import { startCheck } from "./check-runner-signal-fixture";

describe("check runner failure visibility and cleanup", () => {
  it(
    "skips slow-tests when a sibling step already failed and still fails the check",
    async () => {
      const f = await setupFixture([process.execPath, "--no-env-file"]);
      try {
        const proc = await startCheck(f, "sibling-fail");
        const [code, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stderr).text(),
        ]);
        expect(code).toBe(1);
        expect(stderr).toContain("baselines");
        expect(await hasPath(join(f.marker, "slow-called"))).toBe(false);
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );
});

describe("promotion wave interruption", () => {
  it.each([
    { mode: "interrupted", code: INTERRUPTED_CHECK },
    { mode: "interrupted-mixed", code: 1 },
  ])(
    "judges $mode",
    async ({ mode, code }) => {
      const f = await setupFixture([process.execPath, "--no-env-file"]);
      try {
        const proc = await startCheck(f, mode);
        const [exit, stderr] = await Promise.all([
          proc.exited,
          new Response(proc.stderr).text(),
        ]);
        expect(exit).toBe(code);
        expect(stderr).toContain(code === 1 ? "test" : "baselines");
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );
});
