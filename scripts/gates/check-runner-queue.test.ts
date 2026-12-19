import { describe, expect, it } from "bun:test";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  hasPath,
  runPortableCheck,
  setupFixture,
  TIMEOUT_MS,
} from "./check-runner-fixture";

describe("check runner Mac heavy scheduler policy", () => {
  it(
    "preserves Mac heavy scheduler queueing on Darwin when HEAVY_HELD is unset",
    async () => {
      const f = await setupFixture([process.execPath, "--no-env-file"]);
      try {
        const { code, stderr, stepLines } = await runPortableCheck(f);
        const isDarwin = process.platform === "darwin";
        expect(code, stderr).toBe(0);
        expect(await hasPath(join(f.state, "queue"))).toBe(isDarwin);
        expect(await readdir(f.tmp)).toStrictEqual([]);
        const liveStep = stepLines.find(([cmd]) =>
          (cmd ?? "").includes("scripts/gates/scrub-check.ts")
        );
        expect(liveStep?.[2]).toBe(isDarwin ? "1" : "");
      } finally {
        await rm(f.root, { force: true, recursive: true });
      }
    },
    TIMEOUT_MS
  );
});
