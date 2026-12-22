import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

// 22 Dec 2026: temp folders tests left behind (13,000 in an hour) filled the owner's disk.
const ROOT = join(import.meta.dir, "..", "..");

test.each([".", "apps/server", "apps/voice-server"])(
  "a test run from %s leaves nothing in the temp folder",
  (folder) => {
    const work = mkdtempSync(join(tmpdir(), "test-temp-"));
    const temp = join(work, "temp");
    mkdirSync(temp);
    const leaky = join(work, "leaky.test.ts");
    writeFileSync(
      leaky,
      `import { afterAll, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "left-"));
test("leaves a folder", () => {});
afterAll(() => {
  if (!existsSync(dir)) throw new Error("removed before the test's own cleanup");
});
`
    );
    const run = Bun.spawnSync([process.execPath, "test", leaky], {
      cwd: join(ROOT, folder),
      env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
      stderr: "pipe",
    });
    expect(run.stderr.toString()).toContain("1 pass");
    expect(run.exitCode).toBe(0);
    expect(readdirSync(temp)).toEqual([]);
  }
);
