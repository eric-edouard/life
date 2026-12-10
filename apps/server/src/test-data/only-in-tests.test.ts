import { expect, test } from "bun:test";
import { join } from "node:path";

test("fixture-outside-tests-refused: a live-writing fixture refuses to load outside bun test", () => {
  for (const fixture of ["matrix-homeserver-fixture.ts", "draft-sources.ts"]) {
    const run = Bun.spawnSync(
      [
        "bun",
        "-e",
        `await import(${JSON.stringify(join(import.meta.dir, fixture))})`,
      ],
      {
        env: { ...process.env, NODE_ENV: "production" },
      }
    );
    expect(run.exitCode, fixture).not.toBe(0);
    expect(run.stderr.toString(), fixture).toContain(
      "test-data fixtures run only under bun test"
    );
  }
});
