import { describe, expect, test as it } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";

import { bundledNotice, cloneAtRef } from "./bundled-tools";

it("every network's bridge has a pinned ref and a line in the notice", () => {
  for (const n of NETWORKS) {
    expect(n.ref).toBeTruthy();
    expect(bundledNotice()).toContain(`${n.label} bridge`);
  }
});

it("a bridge's clone is reused at its ref and made again when not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bridge-clone-"));
  const repo = join(dir, "repo");
  const src = join(dir, "src");
  const git = (cwd: string, ...args: string[]) =>
    execOk(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd,
    });
  await execOk(["git", "init", "-q", repo]);
  await git(repo, "commit", "-q", "--allow-empty", "-m", "one");
  await git(repo, "tag", "v1");
  await git(repo, "commit", "-q", "--allow-empty", "-m", "two");
  const url = `file://${repo}`;
  await cloneAtRef(url, "v1", src);
  await writeFile(join(src, "built"), "");
  await cloneAtRef(url, "v1", src);
  expect(existsSync(join(src, "built"))).toBe(true);
  await git(src, "fetch", "-q", "origin", "HEAD");
  await git(src, "checkout", "-q", "FETCH_HEAD");
  await cloneAtRef(url, "v1", src);
  expect(existsSync(join(src, "built"))).toBe(false);
  expect(existsSync(`${src}.partial`)).toBe(false);

  // Full commit SHA pins work the same way (e.g. mid-month upstream fixes between release tags).
  const sha = (await git(repo, "rev-parse", "HEAD")).trim();
  const shaSrc = join(dir, "sha-src");
  await cloneAtRef(url, sha, shaSrc);
  await writeFile(join(shaSrc, "built"), "");
  await cloneAtRef(url, sha, shaSrc);
  expect(existsSync(join(shaSrc, "built"))).toBe(true);
  await rm(dir, { force: true, recursive: true });
});

const EXEC_MODE = 0o755;
const TWO_BUILDS = 2;

const writeStub = async (
  stubs: string,
  name: string,
  body: string
): Promise<void> => {
  const p = join(stubs, name);
  await writeFile(p, `#!/bin/sh\n${body}\n`);
  await chmod(p, EXEC_MODE);
};

const setupStubBridgeEnv = async (
  dir: string
): Promise<{ calls: string; cache: string; stubs: string }> => {
  const stubs = join(dir, "stubs");
  const cache = join(dir, "cache");
  const calls = join(dir, "go-builds.log");
  await Promise.all([
    mkdir(stubs, { recursive: true }),
    ...NETWORKS.map((n) =>
      mkdir(
        join(cache, "bridges-src", `${n.repo.replace("/", "-")}-${n.ref}`),
        { recursive: true }
      )
    ),
  ]);
  const goBody = [
    'if [ "$1" = "version" ]; then echo "go version go1.24.0 stub"; exit 0; fi',
    'out=""',
    "while [ $# -gt 0 ]; do",
    '  if [ "$1" = "-o" ]; then out="$2"; shift 2; continue; fi',
    '  last="$1"; shift',
    "done",
    `echo "$last" >> '${calls}'`,
    'printf "#!/bin/sh\\necho %s\\n" "$last" > "$out"',
    'chmod 755 "$out"',
  ].join("\n");
  await Promise.all([
    writeStub(stubs, "git", 'printf "abc\\nabc\\n"'),
    writeStub(stubs, "go", goBody),
    writeStub(stubs, "cc", 'echo "cc-stub-1"'),
    writeStub(stubs, "otool", 'echo "    minos 14.0"'),
  ]);
  return { cache, calls, stubs };
};

const runBundleWithStubs = async (
  stubs: string,
  dest: string,
  cache: string
): Promise<string[]> => {
  const mod = join(import.meta.dir, "bundled-tools.ts");
  const env: Record<string, string | undefined> = Object.fromEntries([
    ...Object.entries(Bun.env),
    ["PATH", `${stubs}:${Bun.env.PATH ?? ""}`],
  ]);
  const out = await execOk(
    [
      process.execPath,
      "-e",
      `import { bundleBridges } from ${JSON.stringify(mod)}; const signed = []; await bundleBridges(${JSON.stringify(dest)}, ${JSON.stringify(cache)}, async (f) => { signed.push(f); }); console.log(signed.sort().join("\\n"));`,
    ],
    { env }
  );
  return out.trim().split("\n").filter(Boolean);
};

describe("bundleBridges binary cache", () => {
  it("caches compiled binaries, skips rebuild on hit, and invalidates on compiler change", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bridge-cache-"));
    try {
      const { cache, calls, stubs } = await setupStubBridgeEnv(dir);
      const signed1 = await runBundleWithStubs(stubs, join(dir, "d1"), cache);
      expect(signed1).toHaveLength(NETWORKS.length);
      expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(
        NETWORKS.length
      );
      const cachedFiles = await readdir(join(cache, "bridges-bin"));
      expect(cachedFiles.some((f) => f.endsWith(".partial"))).toBe(false);

      const signed2 = await runBundleWithStubs(stubs, join(dir, "d2"), cache);
      expect(signed2).toHaveLength(NETWORKS.length);
      expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(
        NETWORKS.length
      );

      await writeStub(stubs, "cc", 'echo "cc-stub-2"');
      await runBundleWithStubs(stubs, join(dir, "d3"), cache);
      expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(
        NETWORKS.length * TWO_BUILDS
      );
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("refuses a bridge that needs a newer macOS than Life.app, and caches nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bridge-minimum-"));
    try {
      const { cache, stubs } = await setupStubBridgeEnv(dir);
      await writeStub(stubs, "otool", 'echo "    minos 27.2"');
      await expect(
        runBundleWithStubs(stubs, join(dir, "d1"), cache)
      ).rejects.toThrow("needs macOS 27.2");
      const kept = await readdir(join(cache, "bridges-bin"));
      expect(kept.filter((f) => !f.endsWith(".partial"))).toEqual([]);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
