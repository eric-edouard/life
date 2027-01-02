import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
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

import { z } from "zod";

import { EMBEDDED_T3_PIN } from "./embedded-t3-pin";
import {
  binaryKindOf,
  binaryProblems,
  copyWindowsT3,
  lockIntegrityOf,
  secretPathProblems,
  tarballProblems,
  verifiedSourceBuild,
  verifiedWindowsT3,
  windowsSiblingsOf,
} from "./windows-t3";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((d) => rm(d, { force: true, recursive: true }))
  );
});
const scratch = async () => {
  const d = await mkdtemp(join(tmpdir(), "life-windows-t3-"));
  dirs.push(d);
  return d;
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const put = async (root: string, path: string, body: string) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), body);
};

/** A made-up Windows bundle whose record matches the pin. */
async function bundle(files: Record<string, string> = {}) {
  const dir = await scratch();
  const all = {
    "bin/node.exe": "MZ node",
    "dist/bin.mjs": "export {}",
    "node_modules/zod/package.json": "{}",
    ...files,
  };
  for (const [p, body] of Object.entries(all)) {
    await put(dir, p, body);
  }
  const record = {
    files: Object.entries(all)
      .map(([path, body]) => ({ path, sha256: sha(body) }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    host: "win-x64",
    node: {
      ...EMBEDDED_T3_PIN.node.binaries["win-x64"],
      version: EMBEDDED_T3_PIN.node.version,
    },
    patches: EMBEDDED_T3_PIN.patches,
    revision: EMBEDDED_T3_PIN.production,
  };
  await writeFile(join(dir, "build-record.json"), JSON.stringify(record));
  return dir;
}

test("a matching bundle copies whole into the app's t3 folder", async () => {
  const from = await bundle();
  const dest = join(await scratch(), "app", "t3");
  expect(await copyWindowsT3(from, dest)).toBe(true);
  expect((await readdir(dest)).sort()).toEqual([
    "bin",
    "build-record.json",
    "dist",
    "node_modules",
  ]);
});

test("without the opt-in nothing is staged", async () => {
  const dest = join(await scratch(), "t3");
  expect(await copyWindowsT3(undefined, dest)).toBe(false);
  expect(existsSync(dest)).toBe(false);
});

test("a file the record does not list is refused, whatever its name", async () => {
  const from = await bundle();
  await put(from, "node_modules/zod/.env", "TOKEN=x");
  await expect(verifiedWindowsT3(from)).rejects.toThrow(
    "node_modules/zod/.env is not in the bundle's record"
  );
});

test("a changed or missing file is refused", async () => {
  const changed = await bundle();
  await put(changed, "dist/bin.mjs", "export const x = 1");
  await expect(verifiedWindowsT3(changed)).rejects.toThrow(
    "dist/bin.mjs changed"
  );
  const missing = await bundle();
  await rm(join(missing, "node_modules/zod/package.json"));
  await expect(verifiedWindowsT3(missing)).rejects.toThrow("is missing");
});

test("a link inside the bundle is refused", async () => {
  const from = await bundle();
  await symlink("/etc/hosts", join(from, "dist", "hosts"));
  await expect(verifiedWindowsT3(from)).rejects.toThrow(
    "dist/hosts is not a regular file"
  );
});

test("a bundle of another revision, Node or host is refused", async () => {
  const from = await bundle();
  const other = {
    ...EMBEDDED_T3_PIN,
    production: { ...EMBEDDED_T3_PIN.production, commit: "0".repeat(40) },
  };
  await expect(verifiedWindowsT3(from, other)).rejects.toThrow(
    "not the pinned production revision"
  );
  const node = {
    ...EMBEDDED_T3_PIN,
    node: { ...EMBEDDED_T3_PIN.node, version: "0.0.1" },
  };
  await expect(verifiedWindowsT3(from, node)).rejects.toThrow(
    "pinned win-x64 Node"
  );
  const mac = await bundle();
  const record = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(await Bun.file(join(mac, "build-record.json")).text()));
  await writeFile(
    join(mac, "build-record.json"),
    JSON.stringify({ ...record, host: "darwin-arm64" })
  );
  await expect(verifiedWindowsT3(mac)).rejects.toThrow(
    "not a Windows x64 T3 bundle"
  );
});

test("a source build whose dist/ no longer matches its record is refused", async () => {
  const from = await scratch();
  await put(from, "dist/bin.mjs", "export {}");
  const dist = `${sha("export {}")}  bin.mjs\n`;
  const record = {
    artifact: {
      bin: "./dist/bin.mjs",
      binSha256: sha("export {}"),
      distSha256: sha(dist),
      runtimePackages: [],
    },
    host: "darwin-arm64",
    patches: EMBEDDED_T3_PIN.patches,
    revision: EMBEDDED_T3_PIN.production,
  };
  await writeFile(join(from, "build-record.json"), JSON.stringify(record));
  expect((await verifiedSourceBuild(from, EMBEDDED_T3_PIN)).host).toBe(
    "darwin-arm64"
  );
  await writeFile(
    join(from, "build-record.json"),
    JSON.stringify({ ...record, host: "linux-x64" })
  );
  expect((await verifiedSourceBuild(from, EMBEDDED_T3_PIN)).host).toBe(
    "linux-x64"
  );
  await writeFile(
    join(from, "build-record.json"),
    JSON.stringify({ ...record, host: "win-x64" })
  );
  await expect(verifiedSourceBuild(from, EMBEDDED_T3_PIN)).rejects.toThrow(
    "not a Mac's or Linux's"
  );
  await writeFile(join(from, "build-record.json"), JSON.stringify(record));
  await put(from, "dist/extra.mjs", "x");
  await expect(verifiedSourceBuild(from, EMBEDDED_T3_PIN)).rejects.toThrow(
    "dist/"
  );
  await rm(join(from, "dist/extra.mjs"));
  await writeFile(
    join(from, "build-record.json"),
    JSON.stringify({ ...record, patches: [] })
  );
  await expect(verifiedSourceBuild(from, EMBEDDED_T3_PIN)).rejects.toThrow(
    "pinned patches"
  );
});

const pe = (machine: number) => {
  const b = Buffer.alloc(128);
  b.write("MZ", 0, "latin1");
  b.writeUInt32LE(64, 60);
  b.writeUInt32BE(0x50_45_00_00, 64);
  b.writeUInt16LE(machine, 68);
  return b;
};

test("only Windows x64 images pass as native files", () => {
  expect(binaryKindOf(pe(0x86_64))).toBe("pe-x64");
  expect(binaryKindOf(pe(0xaa_64))).toBe("pe-other");
  expect(binaryKindOf(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))).toBe("mach-o");
  expect(binaryKindOf(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))).toBe("elf");
  expect(binaryProblems("a/pty.node", "pe-x64")).toEqual([]);
  expect(binaryProblems("a/conpty.dll", "pe-other")).toHaveLength(1);
  expect(binaryProblems("a/spawn-helper", "mach-o")).toHaveLength(1);
  expect(binaryProblems("a/libggml.dylib", "data")).toHaveLength(1);
  expect(binaryProblems("a/fake.node", "data")).toHaveLength(1);
  expect(binaryProblems("a/index.js", "data")).toEqual([]);
});

test("secret-shaped names are refused", () => {
  expect(
    secretPathProblems([
      "dist/bin.mjs",
      "x/.env",
      "x/.env.local",
      "x/.npmrc",
      "x/server.pem",
      "x/.git/config",
      "x/id_ed25519",
    ])
  ).toHaveLength(6);
});

test("each build host platform package is replaced by its parent's one win32-x64 sibling", () => {
  const packages = [
    {
      name: "@cursor/sdk",
      optionalDependencies: {
        "@cursor/sdk-darwin-arm64": "1.5.5",
        "@cursor/sdk-win32-x64": "1.5.5",
      },
      version: "1.5.5",
    },
    { name: "@cursor/sdk-darwin-arm64", version: "1.5.5" },
    { name: "zod", version: "4.0.0" },
  ];
  expect(windowsSiblingsOf(packages)).toEqual([
    { name: "@cursor/sdk-win32-x64", version: "1.5.5" },
  ]);
  // Linux's own (its C library named) gives the same Windows package; another platform's is refused.
  const from = (carried: string) => [
    {
      name: "@cursor/sdk",
      optionalDependencies: {
        "@cursor/sdk-win32-x64": "1.5.5",
        [carried]: "1.5.5",
      },
      version: "1.5.5",
    },
    { name: carried, version: "1.5.5" },
  ];
  expect(windowsSiblingsOf(from("@cursor/sdk-linux-x64-gnu"))).toEqual([
    { name: "@cursor/sdk-win32-x64", version: "1.5.5" },
  ]);
  expect(() => windowsSiblingsOf(from("@cursor/sdk-linux-arm64"))).toThrow(
    "not a build host's"
  );
  // A platform package nobody replaces, or a parent with no Windows x64 sibling, refuses.
  expect(() =>
    windowsSiblingsOf([{ name: "@x/bin-darwin-arm64", version: "1.0.0" }])
  ).toThrow("no parent replaces");
  expect(() =>
    windowsSiblingsOf([
      {
        name: "x",
        optionalDependencies: { "x-darwin-arm64": "1.0.0" },
        version: "1.0.0",
      },
      { name: "x-darwin-arm64", version: "1.0.0" },
    ])
  ).toThrow("names 0 win32-x64 packages");
  expect(() =>
    windowsSiblingsOf([
      {
        name: "x",
        optionalDependencies: {
          "x-darwin-arm64": "1.0.0",
          "x-win32-x64": "^1.0.0",
        },
        version: "1.0.0",
      },
      { name: "x-darwin-arm64", version: "1.0.0" },
    ])
  ).toThrow("no exact version");
});

test("a package's integrity comes only from the pinned lockfile", () => {
  const lock =
    "packages:\n\n  '@cursor/sdk-win32-x64@1.5.5':\n    resolution: {integrity: sha512-AAEC}\n    cpu: [x64]\n";
  expect([...lockIntegrityOf(lock, "@cursor/sdk-win32-x64", "1.5.5")]).toEqual([
    0, 1, 2,
  ]);
  expect(() => lockIntegrityOf(lock, "@cursor/sdk-win32-x64", "1.5.6")).toThrow(
    "no sha512"
  );
});

test("a tarball with a link or an entry outside package/ is refused", () => {
  expect(tarballProblems(["package/a.js"], ["-"])).toEqual([]);
  expect(tarballProblems(["package/a"], ["l"])).toHaveLength(1);
  expect(tarballProblems(["package/../x"], ["-"])).toHaveLength(1);
  expect(tarballProblems(["other/x"], ["-"])).toHaveLength(1);
  expect(tarballProblems([], [])).toHaveLength(1);
});
