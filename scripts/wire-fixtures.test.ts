import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

// Every file of `apps/voice/fixtures/wire/life/` is a server test's answer (`expectWire`, `wire-fixture.ts`), never a
// hand-made one: the wire tests run again writing into an empty folder, and a file they didn't write fails (#2400).
const WIRE = join(LIFE_CODE_DIR, "apps/voice/fixtures/wire/life");

test("every wire/life fixture is written by a server test", () => {
  const wireTests = repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".test.ts"])
    .filter((f) =>
      readFileSync(join(LIFE_CODE_DIR, f), "utf8").includes("wire-fixture")
    )
    .map((f) => `./${f}`);
  const out = mkdtempSync(join(tmpdir(), "wire-"));
  try {
    const run = Bun.spawnSync(["bun", "test", "--isolate", ...wireTests], {
      cwd: LIFE_CODE_DIR,
      env: { ...process.env, WRITE_WIRE: out },
      stderr: "pipe",
    });
    // A wire test that fails writes nothing: its output says which.
    expect(run.exitCode === 0 ? "" : run.stderr.toString()).toBe("");
    const written = new Set(readdirSync(out));
    expect(readdirSync(WIRE).filter((f) => !written.has(f))).toEqual([]);
  } finally {
    rmSync(out, { force: true, recursive: true });
  }
}, 180_000);
