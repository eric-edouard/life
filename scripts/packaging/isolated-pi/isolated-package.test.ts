import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { sha256Of } from "@life/server/src/core/hash";
import { WINDOWS, WINDOWS_SYSTEM } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";

import {
  ISOLATED_PACKAGES,
  type IsolatedPackagePin,
  smokeIsolatedRuntime,
  stageIsolatedRuntime,
  unpackVerifiedPackage,
  verifyIsolatedRuntime,
} from "./isolated-package";

const TAR_BIN = WINDOWS ? join(WINDOWS_SYSTEM, "tar.exe") : "/usr/bin/tar";

function makePe(machine: number): Buffer {
  const buf = Buffer.alloc(128);
  buf[0] = 0x4d; // M
  buf[1] = 0x5a; // Z
  buf.writeUInt32LE(64, 60);
  buf.writeUInt32BE(0x50_45_00_00, 64); // PE\0\0
  buf.writeUInt16LE(machine, 68);
  return buf;
}

async function sha512Of(file: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha512");
  for await (const chunk of Bun.file(file).stream()) {
    hasher.update(chunk);
  }
  return `sha512-${hasher.digest("base64")}`;
}

async function makeSyntheticTarball(
  workDir: string,
  archiveName: string,
  files: Record<string, string | Uint8Array>,
  extra?: (pkgRoot: string) => Promise<void>
): Promise<{ archive: string; sha256: string; sha512: string }> {
  const src = await mkdtemp(join(workDir, "tar-src-"));
  const pkgRoot = join(src, "package");
  await mkdir(pkgRoot, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(pkgRoot, ...rel.split("/"));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  if (extra) {
    await extra(pkgRoot);
  }
  const archive = join(workDir, archiveName);
  await execOk([TAR_BIN, "-czf", archive, "-C", src, "package"], {
    timeout: 30_000,
  });
  await rm(src, { recursive: true, force: true });
  return {
    archive,
    sha256: await sha256Of(archive),
    sha512: await sha512Of(archive),
  };
}

async function makeValidSyntheticPackages(workDir: string): Promise<{
  archives: Record<string, string>;
  packages: IsolatedPackagePin[];
}> {
  const pi = await makeSyntheticTarball(workDir, "pi.tgz", {
    LICENSE: "MIT\n",
    "dist/bundle/cli.js": "export const ok = true;\n",
    "package.json": JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "1.6.0",
    }),
  });
  const jiti = await makeSyntheticTarball(workDir, "jiti.tgz", {
    LICENSE: "MIT\n",
    "lib/jiti.cjs": "module.exports = {};\n",
    "package.json": JSON.stringify({
      main: "lib/jiti.cjs",
      name: "jiti",
      version: "2.7.0",
    }),
  });
  const packages: IsolatedPackagePin[] = [
    {
      name: "@earendil-works/pi-coding-agent",
      required: ["package.json", "dist/bundle/cli.js"],
      sha256: pi.sha256,
      sha512: pi.sha512,
      url: "https://example.invalid/pi-1.6.0.tgz",
      version: "1.6.0",
    },
    {
      name: "jiti",
      required: ["package.json", "LICENSE"],
      sha256: jiti.sha256,
      sha512: jiti.sha512,
      url: "https://example.invalid/jiti-2.7.0.tgz",
      version: "2.7.0",
    },
  ];
  return {
    archives: {
      "@earendil-works/pi-coding-agent": pi.archive,
      jiti: jiti.archive,
    },
    packages,
  };
}

test("ISOLATED_PACKAGES pins exact Pi 1.6.0 and jiti 2.7.0 archives with both digests", () => {
  expect(ISOLATED_PACKAGES.map((p) => `${p.name}@${p.version}`)).toEqual([
    "@earendil-works/pi-coding-agent@1.6.0",
    "jiti@2.7.0",
  ]);
  for (const pin of ISOLATED_PACKAGES) {
    expect(pin.url).toStartWith("https://registry.npmjs.org/");
    expect(pin.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(pin.sha512).toMatch(/^sha512-[A-Za-z0-9+/=]+$/u);
  }
});

test("stages macOS isolated-pi beside bin without tests or supervisor.exe and passes offline smoke check", async () => {
  const root = await mkdtemp(join(tmpdir(), "isolated-pkg-mac-"));
  const t3Dir = join(root, "t3");
  try {
    const { archives, packages } = await makeValidSyntheticPackages(root);
    const hashes = await stageIsolatedRuntime(t3Dir, false, {
      archives,
      packages,
    });
    const isolatedDir = join(t3Dir, "isolated-pi");
    expect(existsSync(isolatedDir)).toBe(true);
    expect(existsSync(join(isolatedDir, "supervisor.exe"))).toBe(false);
    expect(existsSync(join(isolatedDir, "selection.mjs"))).toBe(false);
    expect(existsSync(join(isolatedDir, "mac.check.mjs"))).toBe(false);
    expect(
      existsSync(
        join(
          isolatedDir,
          "node_modules",
          "@earendil-works",
          "pi-coding-agent",
          "dist",
          "bundle",
          "cli.js"
        )
      )
    ).toBe(true);
    expect(
      existsSync(join(isolatedDir, "node_modules", "jiti", "LICENSE"))
    ).toBe(true);

    // No leftover temp staging directories.
    const t3Entries = await readdir(t3Dir);
    expect(t3Entries).toEqual(["isolated-pi"]);

    await verifyIsolatedRuntime(isolatedDir, false, hashes, packages);

    const nodeBin = Bun.which("node");
    if (nodeBin !== null) {
      await smokeIsolatedRuntime(t3Dir, nodeBin, false);
    }

    // Tampering with a staged file is caught by hash verification.
    await writeFile(join(isolatedDir, "mac.mjs"), "// tampered\n");
    await expect(
      verifyIsolatedRuntime(isolatedDir, false, hashes, packages)
    ).rejects.toThrow("hash mismatch");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects invalid package sha256 and sha512 digests and cleans up staging", async () => {
  const root = await mkdtemp(join(tmpdir(), "isolated-pkg-digest-"));
  const t3Dir = join(root, "t3");
  try {
    const { archives, packages } = await makeValidSyntheticPackages(root);
    const [piPin, jitiPin] = packages;
    if (piPin === undefined || jitiPin === undefined) {
      throw new Error("Missing synthetic package pins");
    }
    const badSha256: IsolatedPackagePin[] = [
      { ...piPin, sha256: "0".repeat(64) },
      jitiPin,
    ];
    await expect(
      stageIsolatedRuntime(t3Dir, false, { archives, packages: badSha256 })
    ).rejects.toThrow("sha256 mismatch");
    expect(await readdir(t3Dir)).toEqual([]);

    const badSha512: IsolatedPackagePin[] = [
      piPin,
      { ...jitiPin, sha512: "sha512-AAAA" },
    ];
    await expect(
      stageIsolatedRuntime(t3Dir, false, { archives, packages: badSha512 })
    ).rejects.toThrow("sha512 mismatch");
    expect(await readdir(t3Dir)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects symlinks in package archives and in staged directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "isolated-pkg-symlink-"));
  const t3Dir = join(root, "t3");
  try {
    const bad = await makeSyntheticTarball(
      root,
      "jiti-link.tgz",
      {
        LICENSE: "MIT\n",
        "package.json": JSON.stringify({ name: "jiti", version: "2.7.0" }),
      },
      async (pkgRoot) => {
        await symlink("LICENSE", join(pkgRoot, "link.txt"));
      }
    );
    const pin: IsolatedPackagePin = {
      name: "jiti",
      required: ["package.json", "LICENSE"],
      sha256: bad.sha256,
      sha512: bad.sha512,
      url: "https://example.invalid/jiti.tgz",
      version: "2.7.0",
    };
    const unpackDest = join(root, "out");
    await expect(
      unpackVerifiedPackage(bad.archive, pin, unpackDest)
    ).rejects.toThrow("non-regular archive entry");

    // Also verify post-staging symlink detection.
    const { archives, packages } = await makeValidSyntheticPackages(root);
    const hashes = await stageIsolatedRuntime(t3Dir, false, {
      archives,
      packages,
    });
    const isolatedDir = join(t3Dir, "isolated-pi");
    await symlink(
      join(isolatedDir, "mac.mjs"),
      join(isolatedDir, "node_modules", "jiti", "escape.mjs")
    );
    await expect(
      verifyIsolatedRuntime(isolatedDir, false, hashes, packages)
    ).rejects.toThrow("non-regular isolated runtime entry");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects native binary additions inside package archives", async () => {
  const root = await mkdtemp(join(tmpdir(), "isolated-pkg-native-"));
  try {
    const bad = await makeSyntheticTarball(root, "jiti-native.tgz", {
      LICENSE: "MIT\n",
      "lib/evil.node": makePe(0x86_64),
      "package.json": JSON.stringify({ name: "jiti", version: "2.7.0" }),
    });
    const pin: IsolatedPackagePin = {
      name: "jiti",
      required: ["package.json", "LICENSE"],
      sha256: bad.sha256,
      sha512: bad.sha512,
      url: "https://example.invalid/jiti.tgz",
      version: "2.7.0",
    };
    await expect(
      unpackVerifiedPackage(bad.archive, pin, join(root, "out"))
    ).rejects.toThrow("native binary");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(WINDOWS)(
  "refuses Windows release staging on non-Windows without pretending to build supervisor.exe",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "isolated-pkg-win-refuse-"));
    try {
      await expect(stageIsolatedRuntime(root, true)).rejects.toThrow(
        "native Windows"
      );
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);

test("validates Windows supervisor.exe presence, x64 PE architecture, and tampering", async () => {
  const root = await mkdtemp(join(tmpdir(), "isolated-pkg-win-helper-"));
  const t3Dir = join(root, "t3");
  try {
    const { archives, packages } = await makeValidSyntheticPackages(root);

    // Missing helper fails and cleans up.
    await expect(
      stageIsolatedRuntime(t3Dir, true, {
        archives,
        buildSupervisor: async () => {},
        packages,
      })
    ).rejects.toThrow();
    expect(await readdir(t3Dir)).toEqual([]);

    // Non-x64 PE (ARM64 0xaa64) fails and cleans up.
    await expect(
      stageIsolatedRuntime(t3Dir, true, {
        archives,
        buildSupervisor: async (dest) => {
          await writeFile(dest, makePe(0xaa_64));
        },
        packages,
      })
    ).rejects.toThrow("not a Windows x64 PE");
    expect(await readdir(t3Dir)).toEqual([]);

    // Plain text posing as supervisor.exe fails and cleans up.
    await expect(
      stageIsolatedRuntime(t3Dir, true, {
        archives,
        buildSupervisor: async (dest) => {
          await writeFile(dest, "not a pe");
        },
        packages,
      })
    ).rejects.toThrow("not a Windows x64 PE");
    expect(await readdir(t3Dir)).toEqual([]);

    // Valid x64 PE succeeds.
    const hashes = await stageIsolatedRuntime(t3Dir, true, {
      archives,
      buildSupervisor: async (dest) => {
        await writeFile(dest, makePe(0x86_64));
      },
      packages,
    });
    const isolatedDir = join(t3Dir, "isolated-pi");
    await verifyIsolatedRuntime(isolatedDir, true, hashes, packages);

    // Altered supervisor.exe (still x64 PE, different bytes) is caught by hash check.
    const altered = makePe(0x86_64);
    altered[120] = 0xff;
    await writeFile(join(isolatedDir, "supervisor.exe"), altered);
    await expect(
      verifyIsolatedRuntime(isolatedDir, true, hashes, packages)
    ).rejects.toThrow("hash mismatch");

    // Deleted supervisor.exe is caught as missing required asset.
    await rm(join(isolatedDir, "supervisor.exe"));
    await expect(
      verifyIsolatedRuntime(isolatedDir, true, hashes, packages)
    ).rejects.toThrow(
      "Missing required isolated runtime asset: supervisor.exe"
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
