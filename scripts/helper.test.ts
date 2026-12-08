import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLES, COMPILE_FLAGS } from "./helper";

// How Life is compiled (`COMPILE_FLAGS`): a binary started in an agent's folder reads none of that folder's `.env` or
// `bunfig.toml`. Compiled for real, since the default (Bun reads both) is Bun's, not ours.

test("a compiled Life started in a folder with its own .env never reads it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-compile-"));
  try {
    const probe = join(dir, "probe.ts");
    await writeFile(probe, 'console.log(process.env.MADE_UP_PROBE ?? "unset")');
    const binary = join(dir, "probe");
    const built = Bun.spawnSync([
      process.execPath,
      "build",
      ...COMPILE_FLAGS,
      probe,
      "--outfile",
      binary,
    ]);
    expect(built.exitCode).toBe(0);
    const agent = join(dir, "agent");
    await mkdir(agent);
    await writeFile(join(agent, ".env"), "MADE_UP_PROBE=read\n");
    const ran = Bun.spawnSync([binary], {
      cwd: agent,
      env: { PATH: process.env.PATH ?? "" },
    });
    expect(ran.stdout.toString().trim()).toBe("unset");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

// A bundle's source is a string path: a wrong one fails only when the app is built, and then no agent starts guarded.
test("every bundle the helper builds has its source", () => {
  const missing = BUNDLES.filter(
    (at) =>
      !existsSync(
        join(import.meta.dir, "..", "apps", "server", "src", `${at}.ts`)
      )
  );
  expect(missing).toEqual([]);
});
