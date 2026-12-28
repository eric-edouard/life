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

it.each([
  ["cross-built", COMPILE_FLAGS],
  ["native", NATIVE_COMPILE_FLAGS],
])(
  "a %s Life starts a plugin command over stdio",
  async (_name, flags) => {
    const dir = await mkdtemp(join(tmpdir(), "life-compile-"));
    try {
      const probe = join(dir, "probe.ts");
      await writeFile(
        probe,
        'const child=Bun.spawn(process.argv.slice(2),{stdin:"pipe",stdout:"pipe"}); child.stdin.write(JSON.stringify({id:1,method:"initialize"})+"\\n"); child.stdin.end(); console.log(JSON.parse(await new Response(child.stdout).text()).result.id);'
      );
      const plugin = join(dir, "index.mjs");
      await writeFile(
        plugin,
        'const request=JSON.parse(await Bun.stdin.text());if(request.method==="initialize")console.log(JSON.stringify({id:request.id,result:{id:"weather"}}));'
      );
      const binary = join(dir, "probe");
      const built = await Bun.spawn([
        process.execPath,
        "build",
        ...flags,
        probe,
        "--outfile",
        binary,
      ]).exited;
      expect(built).toBe(0);
      const ran = Bun.spawn([binary, process.execPath, plugin]);
      expect((await new Response(ran.stdout).text()).trim()).toBe("weather");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  },
  180_000
);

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

// Regression case: AOT preserves `/host/search/` in `import.meta.url`, while non-AOT `--compile` flattens to root.
it("search-worker URL resolution works in both AOT and non-AOT multi-entry compiled binaries", async () => {
  const dir = await mkdtemp(join(tmpdir(), "life-aot-worker-"));
  try {
    await mkdir(join(dir, "agent-service"), { recursive: true });
    await mkdir(join(dir, "host", "search"), { recursive: true });
    await writeFile(
      join(dir, "host", "search", "search-worker.ts"),
      'import { parentPort } from "node:worker_threads";\nparentPort?.on("message", (m) => parentPort?.postMessage({ ok: m }));\n'
    );
    await writeFile(
      join(dir, "host", "search", "search-in-worker.ts"),
      [
        'import { Worker } from "node:worker_threads";',
        "export function ping() {",
        '  const path = !import.meta.url.includes("/host/search/") ? "./host/search/search-worker.ts" : "./search-worker.ts";',
        "  const w = new Worker(new URL(path, import.meta.url));",
        '  w.on("message", (m) => { console.log(JSON.stringify(m)); w.terminate(); });',
        '  w.on("error", (e) => { console.error(e); process.exit(1); });',
        "  w.postMessage(42);",
        "}",
      ].join("\n")
    );
    await writeFile(
      join(dir, "agent-service", "life-entry.ts"),
      'import { ping } from "../host/search/search-in-worker";\nping();\n'
    );
    for (const [name, flags] of [
      ["aot", NATIVE_COMPILE_FLAGS],
      ["bundle", COMPILE_FLAGS],
    ] as const) {
      const binary = join(dir, `probe-${name}`);
      const built = await Bun.spawn([
        process.execPath,
        "build",
        ...flags,
        join(dir, "agent-service", "life-entry.ts"),
        join(dir, "host", "search", "search-worker.ts"),
        "--outfile",
        binary,
      ]).exited;
      expect(built).toBe(0);
      const ran = Bun.spawn([binary], {
        env: { PATH: process.env.PATH ?? "" },
      });
      expect((await new Response(ran.stdout).text()).trim()).toBe('{"ok":42}');
      expect(await ran.exited).toBe(0);
    }
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}, 180_000);
