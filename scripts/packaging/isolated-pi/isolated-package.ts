import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { sha256Of } from "@life/server/src/core/hash";
import { cachedDownload, type Pin } from "@life/server/src/core/pinned";
import { WINDOWS, WINDOWS_SYSTEM } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";

import { binaryKindOf, secretPathProblems } from "../windows-t3";
import { stageIsolatedAssets } from "./isolated-assets";

export interface IsolatedPackagePin extends Pin {
  name: string;
  required: readonly string[];
  sha512: string;
  version: string;
}

/** Pinned npm archives for the isolated Pi runtime; verified by sha256 and sha512 before extraction. */
export const ISOLATED_PACKAGES: readonly IsolatedPackagePin[] = [
  {
    name: "@earendil-works/pi-coding-agent",
    required: ["package.json", "dist/bundle/cli.js"],
    sha256: "85d5de404e019e850c90ee9ac6dc6c16240da122fdce0314895608164030336b",
    sha512:
      "sha512-zX1BVEsshx7A2MRuQ6jfr3RJGWw4Wn+vLq5ZfmlvS1RskhRmByaSZVXH/zcwRrWHO7qPgs98pNCbPOEti/t0fQ==",
    url: "https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.6.0.tgz",
    version: "1.6.0",
  },
  {
    name: "jiti",
    required: ["package.json", "LICENSE"],
    sha256: "8dd0d365fb49c0e7cc42d6a00df6fb2da9056fc24492094346fc34ecdbcf28ca",
    sha512:
      "sha512-AC/7JofJvZGrrneWNaEnJeOLUx+JlGt7tNa0wZiRPT4MY1wmfKjt2+6O2p2uz2+skll8OZZmJMNqeke7kKbNgQ==",
    url: "https://registry.npmjs.org/jiti/-/jiti-2.7.0.tgz",
    version: "2.7.0",
  },
];

const RUNTIME_FILES = [
  "extension.mjs",
  "mac.mjs",
  "transport.mjs",
  "windows.mjs",
] as const;

const BINARY_SUFFIX = /\.(?:node|dll|exe|dylib|so(?:\.\d+)*)$/iu;
const TAR_BIN = WINDOWS ? join(WINDOWS_SYSTEM, "tar.exe") : "/usr/bin/tar";
const TAR_LIST_TIMEOUT_MS = 60_000;
const TAR_EXTRACT_TIMEOUT_MS = 120_000;
const MSVC_TIMEOUT_MS = 120_000;
const VSWHERE_TIMEOUT_MS = 30_000;

const posixPath = (p: string) => p.split(sep).join("/");

const defaultCacheDir = () =>
  WINDOWS
    ? join(
        process.env.LOCALAPPDATA ?? tmpdir(),
        "life-build-cache",
        "isolated-pi"
      )
    : join(homedir(), "Library", "Caches", "app.life.build", "isolated-pi");

async function headOf(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

async function regularFilesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const abs = join(entry.parentPath, entry.name);
    const rel = posixPath(relative(dir, abs));
    const stat = await lstat(abs);
    if (stat.isFile()) {
      files.push(rel);
    } else if (!stat.isDirectory()) {
      throw new Error(`Refusing non-regular isolated runtime entry: ${rel}`);
    }
  }
  return files.toSorted();
}

async function sha512IntegrityOf(file: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha512");
  for await (const chunk of Bun.file(file).stream()) {
    hasher.update(chunk);
  }
  return `sha512-${hasher.digest("base64")}`;
}

async function verifyArchiveDigests(
  archive: string,
  pin: IsolatedPackagePin
): Promise<void> {
  const actualSha256 = await sha256Of(archive);
  if (actualSha256 !== pin.sha256) {
    throw new Error(
      `${pin.name}@${pin.version} archive sha256 mismatch: expected ${pin.sha256}, got ${actualSha256}`
    );
  }
  const actualSha512 = await sha512IntegrityOf(archive);
  if (actualSha512 !== pin.sha512) {
    throw new Error(
      `${pin.name}@${pin.version} archive sha512 mismatch: expected ${pin.sha512}, got ${actualSha512}`
    );
  }
}

async function inspectArchiveEntries(
  archive: string,
  pin: IsolatedPackagePin
): Promise<void> {
  const verbose = await execOk([TAR_BIN, "-tvzf", archive], {
    timeout: TAR_LIST_TIMEOUT_MS,
  });
  const lines = verbose
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw new Error(`${pin.name}@${pin.version} archive is empty`);
  }
  for (const line of lines) {
    const mode = line[0];
    if (mode !== "-" && mode !== "d") {
      throw new Error(
        `Refusing non-regular archive entry in ${pin.name}@${pin.version}: ${line}`
      );
    }
  }
  const names = await execOk([TAR_BIN, "-tzf", archive], {
    timeout: TAR_LIST_TIMEOUT_MS,
  });
  for (const raw of names.split(/\r?\n/u)) {
    const entry = raw.trimEnd().replaceAll("\\", "/");
    if (entry.length === 0) continue;
    const normalized = entry.startsWith("./") ? entry.slice(2) : entry;
    if (
      normalized.startsWith("/") ||
      /^[A-Za-z]:/u.test(normalized) ||
      normalized.split("/").includes("..") ||
      !(normalized === "package" || normalized.startsWith("package/"))
    ) {
      throw new Error(
        `Refusing unsafe archive path in ${pin.name}@${pin.version}: ${raw}`
      );
    }
  }
}

/** Verifies archive digests and entries, extracts into `dest`, and rejects links, secrets, and native binaries. */
export async function unpackVerifiedPackage(
  archive: string,
  pin: IsolatedPackagePin,
  dest: string
): Promise<string[]> {
  await verifyArchiveDigests(archive, pin);
  await inspectArchiveEntries(archive, pin);
  await mkdir(dest, { recursive: true });
  await execOk([TAR_BIN, "-xzf", archive, "-C", dest, "--strip-components=1"], {
    timeout: TAR_EXTRACT_TIMEOUT_MS,
  });
  const files = await regularFilesUnder(dest);
  const secrets = secretPathProblems(files);
  if (secrets.length > 0) {
    throw new Error(
      `Refusing secret-shaped files in ${pin.name}@${pin.version}: ${secrets.join(", ")}`
    );
  }
  for (const rel of files) {
    const abs = join(dest, ...rel.split("/"));
    const kind = binaryKindOf(await headOf(abs));
    if (BINARY_SUFFIX.test(rel) || kind !== "data") {
      throw new Error(
        `Refusing native binary in ${pin.name}@${pin.version}: ${rel} (${kind})`
      );
    }
  }
  const manifestRaw = await readFile(join(dest, "package.json"), "utf8");
  const manifest: unknown = JSON.parse(manifestRaw);
  const manifestName =
    typeof manifest === "object" && manifest !== null && "name" in manifest
      ? manifest.name
      : undefined;
  const manifestVersion =
    typeof manifest === "object" && manifest !== null && "version" in manifest
      ? manifest.version
      : undefined;
  if (manifestName !== pin.name || manifestVersion !== pin.version) {
    throw new Error(
      `Package manifest mismatch: expected ${pin.name}@${pin.version}, got ${String(manifestName)}@${String(manifestVersion)}`
    );
  }
  for (const req of pin.required) {
    const stat = await lstat(join(dest, ...req.split("/")));
    if (!stat.isFile()) {
      throw new Error(
        `Missing required file in ${pin.name}@${pin.version}: ${req}`
      );
    }
  }
  return files;
}

function assertSafeCmdPath(value: string, label: string): void {
  if (value.length === 0 || /["%\r\n]/u.test(value)) {
    throw new Error(`Unsafe ${label} path for MSVC build: ${value}`);
  }
}

async function buildWindowsSupervisor(destExe: string): Promise<void> {
  if (process.platform !== "win32") {
    throw new Error("Windows supervisor build requires native Windows");
  }
  const source = join(import.meta.dir, "supervisor.cpp");
  if (!(await lstat(source)).isFile()) {
    throw new Error(`Missing supervisor source: ${source}`);
  }
  const vswhere = join(
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
    "Microsoft Visual Studio",
    "Installer",
    "vswhere.exe"
  );
  if (!(await lstat(vswhere)).isFile()) {
    throw new Error(`vswhere.exe not found at ${vswhere}`);
  }
  const installOut = await execOk(
    [
      vswhere,
      "-latest",
      "-products",
      "*",
      "-requires",
      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
      "-property",
      "installationPath",
    ],
    { timeout: VSWHERE_TIMEOUT_MS }
  );
  const installPath = installOut
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (installPath === undefined || installPath.length === 0) {
    throw new Error("MSVC x64 build tools not found via vswhere");
  }
  const vcvars = join(installPath, "VC", "Auxiliary", "Build", "vcvars64.bat");
  if (!(await lstat(vcvars)).isFile()) {
    throw new Error(`vcvars64.bat not found at ${vcvars}`);
  }
  const buildDir = await mkdtemp(join(tmpdir(), "life-supervisor-build-"));
  try {
    const outExe = join(buildDir, "supervisor.exe");
    for (const [label, value] of [
      ["vcvars64", vcvars],
      ["source", source],
      ["buildDir", buildDir],
      ["outExe", outExe],
    ] as const) {
      assertSafeCmdPath(value, label);
    }
    const buildCmd = join(buildDir, "build.cmd");
    const script = [
      "@echo off",
      `call "${vcvars}" >nul || exit /b 1`,
      `cl.exe /nologo /std:c++17 /EHsc /O2 /MT /DUNICODE /D_UNICODE "${source}" "/Fo${buildDir}\\\\" "/Fe${outExe}" /link advapi32.lib userenv.lib`,
      "",
    ].join("\r\n");
    await writeFile(buildCmd, script, "utf8");
    await execOk([join(WINDOWS_SYSTEM, "cmd.exe"), "/d", "/c", buildCmd], {
      cwd: buildDir,
      timeout: MSVC_TIMEOUT_MS,
    });
    if (!(await lstat(outExe)).isFile()) {
      throw new Error("MSVC build did not produce supervisor.exe");
    }
    const kind = binaryKindOf(await headOf(outExe));
    if (kind !== "pe-x64") {
      throw new Error(
        `Built supervisor.exe is not a Windows x64 PE image (${kind})`
      );
    }
    await copyFile(outExe, destExe);
  } finally {
    await rm(buildDir, { recursive: true, force: true });
  }
}

/** Validates the staged isolated-pi tree: layout, regular files only, binary policy, and optional sha256 map. */
export async function verifyIsolatedRuntime(
  dir: string,
  windows: boolean,
  expectedHashes?: ReadonlyMap<string, string>,
  packages: readonly IsolatedPackagePin[] = ISOLATED_PACKAGES
): Promise<void> {
  const files = await regularFilesUnder(dir);
  const fileSet = new Set(files);
  const allowedTop = new Set<string>([
    ...RUNTIME_FILES,
    ...(windows ? ["supervisor.exe"] : []),
  ]);
  const allowedPrefixes = packages.map((p) => `node_modules/${p.name}/`);

  for (const name of allowedTop) {
    if (!fileSet.has(name)) {
      throw new Error(`Missing required isolated runtime asset: ${name}`);
    }
  }
  if (!windows && fileSet.has("supervisor.exe")) {
    throw new Error("Unexpected supervisor.exe in non-Windows runtime");
  }
  for (const pkg of packages) {
    for (const req of pkg.required) {
      const rel = `node_modules/${pkg.name}/${req}`;
      if (!fileSet.has(rel)) {
        throw new Error(`Missing required isolated package file: ${rel}`);
      }
    }
  }

  const secrets = secretPathProblems(files);
  if (secrets.length > 0) {
    throw new Error(
      `Secret-shaped paths in isolated runtime: ${secrets.join(", ")}`
    );
  }

  for (const rel of files) {
    const isTop = !rel.includes("/");
    const inPackage = allowedPrefixes.some((prefix) => rel.startsWith(prefix));
    if (isTop ? !allowedTop.has(rel) : !inPackage) {
      throw new Error(`Unexpected file in isolated runtime: ${rel}`);
    }
    const abs = join(dir, ...rel.split("/"));
    const kind = binaryKindOf(await headOf(abs));
    if (windows && rel === "supervisor.exe") {
      if (kind !== "pe-x64") {
        throw new Error(
          `supervisor.exe is not a Windows x64 PE image (${kind})`
        );
      }
    } else if (BINARY_SUFFIX.test(rel) || kind !== "data") {
      throw new Error(`Unexpected native binary in isolated runtime: ${rel}`);
    }
  }

  if (expectedHashes) {
    if (files.length !== expectedHashes.size) {
      const extra = files.filter((f) => !expectedHashes.has(f));
      const missing = [...expectedHashes.keys()].filter((f) => !fileSet.has(f));
      throw new Error(
        `Isolated runtime asset set mismatch (extra: ${extra.join(", ") || "none"}; missing: ${missing.join(", ") || "none"})`
      );
    }
    for (const rel of files) {
      const actual = await sha256Of(join(dir, ...rel.split("/")));
      const expected = expectedHashes.get(rel);
      if (actual !== expected) {
        throw new Error(
          `Isolated runtime hash mismatch for ${rel}: expected ${expected}, got ${actual}`
        );
      }
    }
  }
}

export interface IsolatedStageOptions {
  archives?: Record<string, string>;
  buildSupervisor?: (destExe: string) => Promise<void>;
  cacheDir?: string;
  packages?: readonly IsolatedPackagePin[];
}

/** Stages `<dir>/isolated-pi` beside `bin`, verifies all digests and assets, and cleans up on failure. */
export async function stageIsolatedRuntime(
  dir: string,
  windows: boolean,
  options: IsolatedStageOptions = {}
): Promise<Map<string, string>> {
  const buildHelper = options.buildSupervisor ?? buildWindowsSupervisor;
  if (windows && !options.buildSupervisor && process.platform !== "win32") {
    throw new Error(
      "Windows isolated runtime requires native Windows to build supervisor.exe"
    );
  }
  const packages = options.packages ?? ISOLATED_PACKAGES;
  const cacheDir = options.cacheDir ?? defaultCacheDir();
  await mkdir(dir, { recursive: true });
  const stage = await mkdtemp(join(dir, ".isolated-pi-stage-"));
  const finalDir = join(dir, "isolated-pi");
  let moved = false;
  try {
    await stageIsolatedAssets(stage, false);
    const expected = new Map<string, string>();
    for (const name of RUNTIME_FILES) {
      expected.set(name, await sha256Of(join(stage, name)));
    }
    for (const pin of packages) {
      const archive =
        options.archives?.[pin.name] ?? (await cachedDownload(pin, cacheDir));
      const pkgDir = join(stage, "node_modules", ...pin.name.split("/"));
      const pkgFiles = await unpackVerifiedPackage(archive, pin, pkgDir);
      for (const rel of pkgFiles) {
        expected.set(
          `node_modules/${pin.name}/${rel}`,
          await sha256Of(join(pkgDir, ...rel.split("/")))
        );
      }
    }
    if (windows) {
      const helper = join(stage, "supervisor.exe");
      await buildHelper(helper);
      if (!(await lstat(helper)).isFile()) {
        throw new Error("Windows supervisor helper was not produced");
      }
      const kind = binaryKindOf(await headOf(helper));
      if (kind !== "pe-x64") {
        throw new Error(
          `Windows supervisor helper is not a Windows x64 PE image (${kind})`
        );
      }
      expected.set("supervisor.exe", await sha256Of(helper));
    }
    await verifyIsolatedRuntime(stage, windows, expected, packages);
    await rm(finalDir, { recursive: true, force: true });
    await rename(stage, finalDir);
    moved = true;
    await verifyIsolatedRuntime(finalDir, windows, expected, packages);
    return expected;
  } catch (error) {
    if (moved) {
      await rm(finalDir, { recursive: true, force: true }).catch(
        () => undefined
      );
    }
    throw error;
  } finally {
    if (!moved) {
      await rm(stage, { recursive: true, force: true });
    }
  }
}

/** Offline smoke check that the staged runtime modules and pinned package entrypoints load under `nodeBin`. */
export async function smokeIsolatedRuntime(
  dir: string,
  nodeBin: string,
  windows: boolean
): Promise<void> {
  const isolatedDir = join(dir, "isolated-pi");
  await verifyIsolatedRuntime(isolatedDir, windows);
  const launcherUrl = pathToFileURL(
    join(isolatedDir, windows ? "windows.mjs" : "mac.mjs")
  ).href;
  const transportUrl = pathToFileURL(join(isolatedDir, "transport.mjs")).href;
  const cliPath = join(
    isolatedDir,
    "node_modules",
    "@earendil-works",
    "pi-coding-agent",
    "dist",
    "bundle",
    "cli.js"
  );
  const jitiRoot = join(isolatedDir, "node_modules", "jiti");
  const script = [
    'import { createRequire } from "node:module";',
    'import { readFileSync, realpathSync } from "node:fs";',
    `const launcher = await import(${JSON.stringify(launcherUrl)});`,
    `const transport = await import(${JSON.stringify(transportUrl)});`,
    `const fn = ${windows ? "launcher.launchWindowsPi" : "launcher.launchMacPi"};`,
    'if (typeof fn !== "function" || typeof transport.bindTransport !== "function") throw new Error("Missing isolated runtime exports");',
    `const ext = readFileSync(${JSON.stringify(join(isolatedDir, "extension.mjs"))}, "utf8");`,
    'if (!ext.includes("t3-host-instructions")) throw new Error("Invalid isolated extension");',
    `const resolvedJiti = realpathSync(createRequire(${JSON.stringify(cliPath)}).resolve("jiti"));`,
    `const expectedRoot = realpathSync(${JSON.stringify(jitiRoot)});`,
    'if (!resolvedJiti.startsWith(expectedRoot)) throw new Error("Failed to resolve bundled jiti: " + resolvedJiti);',
  ].join("\n");
  await execOk([nodeBin, "--input-type=module", "-e", script], {
    cwd: isolatedDir,
    env: {
      NODE_DISABLE_COMPILE_CACHE: "1",
      ...(windows && { SystemRoot: process.env.SystemRoot }),
    },
    timeout: 30_000,
  });
}
