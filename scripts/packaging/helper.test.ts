import { describe, expect, test as it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BRAND } from "@life/server/src/host/http/server";

import { testWorkspace } from "../shared/test-workspace";
import {
  buildResources,
  BUNDLES,
  COMPILE_FLAGS,
  NATIVE_COMPILE_FLAGS,
  writeEntitlements,
} from "./helper";

describe("release inputs", () => {
  it("release-clean-output-and-review: signing inputs on clean and repeated builds", async () => {
    using dir = testWorkspace();
    const out = join(dir.path, "new", "dist");
    const verify = async (value: string): Promise<void> => {
      await writeEntitlements(out, value, `app-${value}`);
      expect(await Bun.file(join(out, "helper.entitlements")).text()).toBe(
        value
      );
      expect(await Bun.file(join(out, "app.entitlements")).text()).toBe(
        `app-${value}`
      );
    };
    await verify("first");
    await verify("again");
  });
});

const WORKER_PATHS = /\?\s*"(\.\/[^"]+)"\s*:\s*"(\.\/[^"]+)"/;

// How Life is compiled (`COMPILE_FLAGS`): a binary started in an agent's folder reads none of that folder's `.env` or
// `bunfig.toml`. Compiled for real, since the default (Bun reads both) is Bun's, not ours. A real compile at load 34
// outlived the check's own `--timeout 30000` (#2736): it gets 3 minutes, and runs async so bun's timer can still fire.

it("a compiled Life started in a folder with its own .env never reads it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-compile-"));
  try {
    const probe = join(dir, "probe.ts");
    await writeFile(probe, 'console.log(process.env.MADE_UP_PROBE ?? "unset")');
    const binary = join(dir, "probe");
    const built = await Bun.spawn([
      process.execPath,
      "build",
      ...NATIVE_COMPILE_FLAGS,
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
    expect(COMPILE_FLAGS).not.toContain("--aot");
    expect(NATIVE_COMPILE_FLAGS).toContain("--aot");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 180_000);

// A bundle's source is a string path: a wrong one fails only when the app is built, and then no agent starts guarded.
it("every bundle the helper builds has its source", () => {
  const missing = BUNDLES.filter(
    (at) =>
      !existsSync(
        join(import.meta.dir, "../..", "apps", "server", "src", `${at}.ts`)
      )
  );
  expect(missing).toEqual([]);
});

it("both packaged helpers carry their own version", () => {
  for (const builder of ["helper.ts", "windows.ts"]) {
    expect(readFileSync(join(import.meta.dir, builder), "utf8")).toContain(
      "`process.env.LIFE_VERSION="
    );
  }
});

// The search worker is its own bundle entry: the compiled app finds it under the src root, a source run beside its
// caller. A move that strands either path fails only in the built app.
it("the search worker's compiled and source paths both exist", () => {
  const src = join(import.meta.dir, "../..", "apps", "server", "src");
  const caller = readFileSync(
    join(src, "host/search/search-in-worker.ts"),
    "utf8"
  );
  const [, compiled, source] = WORKER_PATHS.exec(caller) ?? [];
  expect(existsSync(join(src, String(compiled)))).toBe(true);
  expect(existsSync(join(src, "host/search", String(source)))).toBe(true);
  for (const builder of ["helper.ts", "windows.ts"]) {
    expect(readFileSync(join(import.meta.dir, builder), "utf8")).toContain(
      `"host", "search", "search-worker.ts"`
    );
  }
});

// Regression case: #1851 — every public brand route served from LIFE_CODE_DIR must ship in the packaged resources.
it("buildResources ships every public brand file served by the gateway", async () => {
  using dir = testWorkspace();
  const out = join(dir.path, "resources");
  await buildResources(out);
  const missing = BRAND.filter((file) => !existsSync(join(out, file)));
  expect(missing).toEqual([]);
}, 60_000);
