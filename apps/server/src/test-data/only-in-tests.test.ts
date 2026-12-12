import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("fixture-outside-tests-refused: a live-writing fixture refuses to load outside bun test", () => {
  // Its own folders, so even a broken guard can't reach his live ones.
  const dir = mkdtempSync(join(tmpdir(), "only-in-tests-"));
  try {
    for (const fixture of [
      "matrix-homeserver-fixture.ts",
      "store-fixtures.ts",
      "test-matters.ts",
      "../agent-service/test-support/test-agent-service.ts",
    ]) {
      const run = Bun.spawnSync(
        [
          "bun",
          "-e",
          `await import(${JSON.stringify(join(import.meta.dir, fixture))})`,
        ],
        {
          env: {
            ...process.env,
            LIFE_MACHINE_DIR: join(dir, "machine"),
            LIFE_OWNER_DATA_DIR: join(dir, "data"),
            LIFE_STATE_DIR: join(dir, "state"),
            NODE_ENV: "production",
          },
        }
      );
      expect(run.exitCode, fixture).not.toBe(0);
      expect(run.stderr.toString(), fixture).toContain(
        "test-data fixtures run only under bun test"
      );
    }
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
