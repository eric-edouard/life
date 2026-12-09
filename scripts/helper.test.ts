import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUNDLES, COMPILE_FLAGS } from "./helper";

// How Life is compiled (`COMPILE_FLAGS`): a binary started in an agent's folder reads none of that folder's `.env` or
// `bunfig.toml`. Compiled for real, since the default (Bun reads both) is Bun's, not ours. A real compile at load 34
// outlived the check's own `--timeout 30000` (#2736): it gets 3 minutes, and runs async so bun's timer can still fire.

test("a compiled Life started in a folder with its own .env never reads it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-compile-"));
  try {
    const probe = join(dir, "probe.ts");
    await writeFile(probe, 'console.log(process.env.MADE_UP_PROBE ?? "unset")');
    const binary = join(dir, "probe");
    const built = await Bun.spawn([
      process.execPath,
      "build",
      ...COMPILE_FLAGS,
      probe,
      "--outfile",
      binary,
    ]).exited;
    expect(built).toBe(0);
    const agent = join(dir, "agent");
    await mkdir(agent);
    await writeFile(join(agent, ".env"), "MADE_UP_PROBE=read\n");
    const ran = Bun.spawn([binary], {
      cwd: agent,
      env: { PATH: process.env.PATH ?? "" },
    });
    expect((await new Response(ran.stdout).text()).trim()).toBe("unset");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 180_000);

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
