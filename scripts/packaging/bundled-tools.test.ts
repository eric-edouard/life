import { describe, expect, test as it } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GOG_SOURCE, SYNAPSE_VERSION } from "@life/server/src/core/pinned";
import { execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";

import {
  bridgeNotices,
  bundledNotice,
  checkAppMacOSMinimum,
  cloneAtRef,
  packSynapse,
  OPUS_PKG_CONFIG,
} from "./bundled-tools";

it("every network's bridge has a pinned ref and a line in the notice", () => {
  for (const n of NETWORKS) {
    expect(n.ref).toBeTruthy();
    expect(bundledNotice()).toContain(`${n.label} bridge`);
  }
  expect(bundledNotice()).not.toContain("changed in");
  const windows = bridgeNotices({ line: "with one line changed" });
  const changed = windows.filter((l) => l.includes("one line changed"));
  expect(changed).toHaveLength(1);
  expect(changed[0]).toContain("LINE bridge");
});

it.skipIf(process.platform !== "darwin")(
  "checkAppMacOSMinimum reads Mach-O filenames ending in parenthesized suffixes like Helper (Alerts)",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "life-otool-parens-"));
    try {
      const target = join(dir, "Google Chrome for Testing Helper (Alerts)");
      await copyFile(process.execPath, target);
      await expect(checkAppMacOSMinimum(dir)).resolves.toBeUndefined();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }
);

it.skipIf(process.platform !== "darwin")(
  "Synapse's wheel carries its signed file, listed with its new digest",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "synapse-wheel-"));
    try {
      const wheel = `matrix_synapse-${SYNAPSE_VERSION}-cp310-abi3-macosx_14_0_arm64.whl`;
      const files = join(dir, "built", wheel);
      const info = join(files, `matrix_synapse-${SYNAPSE_VERSION}.dist-info`);
      await mkdir(join(files, "synapse"), { recursive: true });
      await mkdir(info);
      await writeFile(join(files, "synapse", "synapse_rust.abi3.so"), "built");
      const kept = "synapse/__init__.py,sha256=kept,1";
      await writeFile(
        join(info, "RECORD"),
        `${kept}\nsynapse/synapse_rust.abi3.so,sha256=old,5\n`
      );
      const dest = join(dir, "dest");
      await packSynapse(join(dir, "built"), dest, (f) =>
        writeFile(f, "signed")
      );
      expect(await readdir(dest)).toEqual([wheel]);
      const read = (name: string) =>
        execOk(["unzip", "-p", join(dest, wheel), name]);
      expect(await read("synapse/synapse_rust.abi3.so")).toBe("signed");
      const sha256 = new Bun.CryptoHasher("sha256")
        .update("signed")
        .digest("base64url");
      expect(await read("*.dist-info/RECORD")).toBe(
        `${kept}\nsynapse/synapse_rust.abi3.so,sha256=${sha256},6\n`
      );
      expect(bundledNotice()).toContain(`Synapse ${SYNAPSE_VERSION}, AGPL v3`);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  }
);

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
    writeStub(stubs, "xcrun", 'echo "25C58"'),
    writeStub(stubs, "otool", 'echo "    minos 14.0"'),
  ]);
  return { cache, calls, stubs };
};

const runWithStubs = (stubs: string, code: string): Promise<string> =>
  execOk([process.execPath, "-e", code], {
    env: Object.fromEntries([
      ...Object.entries(Bun.env),
      ["PATH", `${stubs}:${Bun.env.PATH ?? ""}`],
    ]),
  });

const runBundleWithStubs = async (
  stubs: string,
  dest: string,
  cache: string
): Promise<string[]> => {
  const mod = join(import.meta.dir, "bundled-tools.ts");
  const out = await runWithStubs(
    stubs,
    `import { bundleBridges } from ${JSON.stringify(mod)}; const signed = []; await bundleBridges(${JSON.stringify(dest)}, ${JSON.stringify(cache)}, { sign: async (f) => { signed.push(f); } }); console.log(signed.sort().join("\\n"));`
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

  // Regression case: release-cache-any-mac (31 Dec 2026): `cc --version` names the runner's own macOS, so a release
  // retried on GitHub's older Mac image restored the cache and built everything again, 27 minutes.
  it("reuses a build made on another macOS by the same compiler, and builds again for another SDK", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bridge-any-mac-"));
    try {
      const { cache, calls, stubs } = await setupStubBridgeEnv(dir);
      const builds = async (name: string) => {
        await runBundleWithStubs(stubs, join(dir, name), cache);
        return (await readFile(calls, "utf8")).trim().split("\n").length;
      };
      const compilerOn = (darwin: string) =>
        writeStub(
          stubs,
          "cc",
          `echo "Apple clang version 17.0.0"\necho "Target: arm64-apple-darwin${darwin}"`
        );
      await compilerOn("25.6.0");
      expect(await builds("d1")).toBe(NETWORKS.length);
      await compilerOn("24.6.0");
      expect(await builds("d2")).toBe(NETWORKS.length);
      await writeStub(stubs, "xcrun", 'echo "26C57"');
      expect(await builds("d3")).toBe(NETWORKS.length * TWO_BUILDS);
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

describe("macOS minimum of what Life.app carries", () => {
  const mod = JSON.stringify(join(import.meta.dir, "bundled-tools.ts"));

  it("builds gog once from its pinned source, and refuses one that needs a newer macOS", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gog-build-"));
    try {
      const { cache, calls, stubs } = await setupStubBridgeEnv(dir);
      await mkdir(join(cache, `gog-src-${GOG_SOURCE.commit}`));
      const bundle = (name: string) =>
        runWithStubs(
          stubs,
          `import { bundleGog } from ${mod}; await bundleGog(${JSON.stringify(join(dir, name))}, ${JSON.stringify(cache)}, async () => {});`
        );
      await bundle("one");
      await bundle("two");
      expect(existsSync(join(dir, "two", "bin", "gog"))).toBe(true);
      expect((await readFile(calls, "utf8")).trim()).toBe("./cmd/gog");

      await writeStub(stubs, "cc", 'echo "cc-stub-2"');
      await writeStub(stubs, "otool", 'echo "    minos 15.0"');
      await expect(bundle("three")).rejects.toThrow("needs macOS 15.0");
      expect(existsSync(join(dir, "three", "bin", "gog"))).toBe(false);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("refuses an app holding any program that needs a newer macOS, on either chip", async () => {
    const dir = await mkdtemp(join(tmpdir(), "app-minimum-"));
    try {
      const { stubs } = await setupStubBridgeEnv(dir);
      const app = join(dir, "Life.app");
      await mkdir(join(app, "Helpers"), { recursive: true });
      await writeFile(join(app, "notes.txt"), "not a program");
      await writeFile(
        join(app, "Helpers", "tool"),
        Buffer.from("cafebabe00000002", "hex")
      );
      const check = () =>
        runWithStubs(
          stubs,
          `import { checkAppMacOSMinimum } from ${mod}; await checkAppMacOSMinimum(${JSON.stringify(app)});`
        );
      const says = (...lines: string[]) =>
        writeStub(
          stubs,
          "otool",
          lines.map((line) => `echo "${line}"`).join("\n")
        );
      await says("    minos 11.0", "    minos 14.0");
      await check();
      await says("cmd LC_VERSION_MIN_MACOSX", "cmdsize 16", "  version 10.12");
      await check();
      await says("    minos 11.0", "    minos 15.0");
      await expect(check()).rejects.toThrow("needs macOS 15.0");
      await says("nothing about macOS");
      await expect(check()).rejects.toThrow("needs macOS (unknown)");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("allows 26.5 inside the embedded Catalyst app while keeping 14.0 for the outer host", async () => {
    const dir = await mkdtemp(join(tmpdir(), "app-minimum-catalyst-"));
    try {
      const { stubs } = await setupStubBridgeEnv(dir);
      const app = join(dir, "Life.app");
      const outerBin = join(app, "Contents", "MacOS", "Life");
      const innerBin = join(
        app,
        "Contents",
        "Helpers",
        "Life.app",
        "Contents",
        "MacOS",
        "Life"
      );
      await mkdir(join(app, "Contents", "MacOS"), { recursive: true });
      await mkdir(
        join(app, "Contents", "Helpers", "Life.app", "Contents", "MacOS"),
        { recursive: true }
      );
      await writeFile(outerBin, Buffer.from("cffaedfe00000002", "hex"));
      await writeFile(innerBin, Buffer.from("cffaedfe00000002", "hex"));
      await writeStub(
        stubs,
        "otool",
        'case "$2" in *Contents/Helpers/Life.app/*) echo "    minos 26.5" ;; *) echo "    minos 14.0" ;; esac'
      );
      const check = () =>
        runWithStubs(
          stubs,
          `import { checkAppMacOSMinimum } from ${mod}; await checkAppMacOSMinimum(${JSON.stringify(app)});`
        );
      await check();

      await writeStub(
        stubs,
        "otool",
        'case "$2" in *Contents/Helpers/Life.app/*) echo "    minos 26.5.1" ;; *) echo "    minos 14.0" ;; esac'
      );
      await expect(check()).rejects.toThrow("needs macOS 26.5.1");

      await writeStub(
        stubs,
        "otool",
        'case "$2" in *Contents/Helpers/Life.app/*) echo "    minos 26.10" ;; *) echo "    minos 14.0" ;; esac'
      );
      await expect(check()).rejects.toThrow("needs macOS 26.10");

      await writeStub(
        stubs,
        "otool",
        'case "$2" in *Contents/Helpers/Life.app/*) echo "    minos 26.5" ;; *) echo "    minos 14.0.1" ;; esac'
      );
      await expect(check()).rejects.toThrow("needs macOS 14.0.1");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("the app's build scans everything it holds, before the app is signed", async () => {
    const build = await readFile(join(import.meta.dir, "app.ts"), "utf8");
    const scan = build.indexOf("checkAppMacOSMinimum(app)");
    expect(scan).toBeGreaterThan(build.indexOf("bundleBridges(join("));
    expect(scan).toBeLessThan(build.indexOf("signWith(appEntitlements, app)"));
  });
});

it.skipIf(process.platform === "win32")(
  "the stand-in pkg-config answers what ffmpeg's configure asks, for Opus alone",
  () => {
    const ask = (...args: string[]) => {
      const r = Bun.spawnSync(["sh", "-c", OPUS_PKG_CONFIG, "sh", ...args]);
      return [r.exitCode, r.stdout.toString().trim()];
    };
    // Its first question: refused, configure drops pkg-config and stops with "opus not found" (31 Dec 2026).
    expect(ask("--version")[0]).toBe(0);
    expect(ask("--exists", "--print-errors", "opus")).toEqual([0, ""]);
    expect(ask("--libs", "opus")).toEqual([0, "-lopus -lm"]);
    expect(ask("--exists", "--print-errors", "zlib")[0]).toBe(1);
  }
);
