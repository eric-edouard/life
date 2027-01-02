import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  digest,
  sha256Hasher,
  sha256Hex,
  sha256Of,
} from "@life/server/src/core/hash";
import { cachedDownload } from "@life/server/src/core/pinned";
import { execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import type { EmbeddedT3Pin } from "./embedded-t3-pin";
import { EMBEDDED_T3_PIN, refuseUnlessDigest } from "./embedded-t3-pin";

// The embedded T3 server for Windows, cross-staged on Linux or a Mac (Windows checks and releases use a hosted Linux
// runner, never a Mac). It takes that host's verified pinned build (`embedded-t3-build.ts`'s `<out>`: patched `dist/`, licences, the pure-JS
// runtime packages), checks it against the pin and its own record, then swaps every piece of that host for Windows x64:
// the pin's win-x64 Node (`bin/node.exe`, sha256-checked), each darwin or linux native package for its `win32-x64` sibling
// named in its parent's `optionalDependencies`, and node-pty's and onnxruntime-node's win32-x64 prebuilds. Each npm
// tarball is checked against the sha512 in the pinned lockfile, read out of the sha256-checked source archive. The result
// holds only regular files, no Mach-O, ELF or other-arch PE, no secret-shaped names, and a record listing every file's
// sha256. `copyWindowsT3` is windows.ts's one door: opt-in (`LIFE_WINDOWS_T3_BUNDLE`), and it copies only a tree that matches its record exactly.
// `bun scripts/packaging/windows-t3.ts [--from <build out>] [--out <folder>]`.

const ROOT = join(homedir(), "Library", "Caches", "app.life.build");
const T3_ROOT = join(ROOT, "embedded-t3");
const TOOL_TIMEOUT = 300_000;
const FETCH_TIMEOUT = 180_000;
const RECORD = "build-record.json";
const WIN_HOST = "win-x64";

/** In-package prebuilds the source build pruned to its own host: the Windows x64 folder each package's tarball holds. */
export const WINDOWS_PREBUILDS: Record<string, string[]> = {
  "node-pty": [join("prebuilds", "win32-x64")],
  "onnxruntime-node": [join("bin", "napi-v6", "win32", "x64")],
};
/** Folders inside staged packages that serve only another platform. */
const FOREIGN_FOLDERS = [
  join("node-pty", "prebuilds", "darwin-arm64"),
  join("node-pty", "prebuilds", "darwin-x64"),
  join("node-pty", "prebuilds", "linux-x64"),
  // Compiled on the build host where the package ships no prebuild for it (Linux).
  join("node-pty", "build"),
  join("onnxruntime-node", "bin", "napi-v6", "darwin"),
  join("onnxruntime-node", "bin", "napi-v6", "linux"),
];
const CONPTY_ARM = "win10-arm64";

const refuse = (problems: string[]) => {
  if (problems.length > 0) {
    throw new Error(`Windows T3 staging refused:\n  ${problems.join("\n  ")}`);
  }
};

const posixPath = (p: string) => p.split(sep).join("/");

const fileEntry = z.strictObject({ path: z.string(), sha256: z.string() });
const sourceRecord = z.looseObject({
  artifact: z.looseObject({
    bin: z.string(),
    binSha256: z.string(),
    distSha256: z.string(),
    runtimePackages: z.array(z.string()),
  }),
  host: z.string(),
  patches: z.unknown(),
  revision: z.unknown(),
});
const windowsRecord = z.looseObject({
  files: z.array(fileEntry),
  host: z.literal(WIN_HOST),
  node: z.unknown(),
  patches: z.unknown(),
  revision: z.unknown(),
});

/** Names no bundle may carry: credentials, keys and env files, wherever they sit. */
const SECRET_NAME =
  /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|ed25519|ecdsa|dsa)|.*\.(?:pem|p12|pfx|key|keychain)|credentials(?:\.json)?)$/iu;

/** Paths `files` may not hold: secret-shaped names or a `.git` folder. Pure. */
export function secretPathProblems(paths: string[]): string[] {
  return paths
    .filter((p) =>
      p.split("/").some((part) => part === ".git" || SECRET_NAME.test(part))
    )
    .map((p) => `${p} has a secret-shaped name`);
}

/** Every entry under `dir`: regular files (posix paths), or a refusal for any link or other kind. */
async function regularFilesOf(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  refuse(
    entries
      .filter((e) => !(e.isFile() || e.isDirectory()))
      .map(
        (e) =>
          `${posixPath(relative(dir, join(e.parentPath, e.name)))} is not a regular file`
      )
  );
  return entries
    .filter((e) => e.isFile())
    .map((e) => posixPath(relative(dir, join(e.parentPath, e.name))))
    .sort();
}

async function manifestOf(dir: string, skip: string[] = []) {
  const paths = (await regularFilesOf(dir)).filter((p) => !skip.includes(p));
  return await Promise.all(
    paths.map(async (path) => ({
      path,
      sha256: await sha256Of(join(dir, ...path.split("/"))),
    }))
  );
}

const treeDigest = (files: { path: string; sha256: string }[]) => {
  const hasher = sha256Hasher();
  hasher.update(files.map((f) => `${f.sha256}  ${f.path}\n`).join(""));
  return hasher.digest("hex");
};

/**
 * What a binary's first bytes say it is. `pe-x64` is a PE image for x86-64 (machine 0x8664); `pe-other` any other PE;
 * `mach-o`/`elf` the Mac's and Linux's; `data` anything else. Pure.
 */
export function binaryKindOf(head: Uint8Array): string {
  const b = Buffer.from(head);
  if (b.length >= 4) {
    const magic = b.readUInt32BE(0);
    if (
      [
        0xfe_ed_fa_cf, 0xcf_fa_ed_fe, 0xfe_ed_fa_ce, 0xce_fa_ed_fe,
        0xca_fe_ba_be,
      ].includes(magic)
    ) {
      return "mach-o";
    }
    if (magic === 0x7f_45_4c_46) {
      return "elf";
    }
  }
  if (b.length >= 64 && b[0] === 0x4d && b[1] === 0x5a) {
    const at = b.readUInt32LE(60);
    if (at + 6 <= b.length && b.readUInt32BE(at) === 0x50_45_00_00) {
      return b.readUInt16LE(at + 4) === 0x86_64 ? "pe-x64" : "pe-other";
    }
    return "pe-other";
  }
  return "data";
}

const NATIVE_SUFFIX = /\.(?:node|dll|exe)$/iu;
const FOREIGN_SUFFIX = /\.(?:dylib|so(?:\.\d+)*)$/iu;

/** Problems with one file's kind: no foreign binary anywhere, and every `.node`/`.dll`/`.exe` a Windows x64 image. Pure. */
export function binaryProblems(path: string, kind: string): string[] {
  if (kind === "mach-o" || kind === "elf" || FOREIGN_SUFFIX.test(path)) {
    return [`${path} is a ${kind === "data" ? "foreign library" : kind}`];
  }
  if (kind === "pe-other") {
    return [`${path} is not a Windows x64 image`];
  }
  if (NATIVE_SUFFIX.test(path) && kind !== "pe-x64") {
    return [`${path} is not a Windows x64 image`];
  }
  return [];
}

async function headOf(file: string) {
  const f = await open(file, "r");
  try {
    const buf = Buffer.alloc(4096);
    const { bytesRead } = await f.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
}

async function refuseForeignBinaries(dir: string, paths: string[]) {
  const problems = await Promise.all(
    paths.map(async (p) =>
      binaryProblems(p, binaryKindOf(await headOf(join(dir, ...p.split("/")))))
    )
  );
  refuse(problems.flat());
}

/** The sha512 integrity the lockfile pins for `name@version`, as bytes; a refusal when it pins none. Pure. */
export function lockIntegrityOf(lock: string, name: string, version: string) {
  const spec = `${name}@${version}`;
  const escaped = spec.replaceAll(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
  const found = new RegExp(
    `^  '?${escaped}'?:\\n    resolution: \\{integrity: sha512-([A-Za-z0-9+/=]+)\\}`,
    "mu"
  ).exec(lock);
  refuse(
    found?.[1] !== undefined && found[1] !== ""
      ? []
      : [`the pinned lockfile has no sha512 for ${spec}`]
  );
  return Buffer.from(found?.[1] ?? "", "base64");
}

const installed = z.looseObject({
  name: z.string(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  version: z.string(),
});
type Installed = z.infer<typeof installed>;

const PLATFORM_PACKAGE =
  /(?:^|[-/])(?:darwin|linux|win32|win10|android|freebsd)(?:-|$)/u;

/**
 * The Windows x64 packages that replace the build host's: for each staged package whose optional dependencies name the
 * darwin or linux package it carries, the one `win32-x64` sibling, at its pinned version. Refuses a platform package no parent accounts
 * for, a parent with several or no Windows x64 siblings, and a staged package that is already another platform's. Pure.
 */
export function windowsSiblingsOf(packages: Installed[]) {
  const names = new Set(packages.map((p) => p.name));
  const platform = packages.filter((p) => PLATFORM_PACKAGE.test(p.name));
  const accounted = new Set<string>();
  const siblings = new Map<string, string>();
  const problems: string[] = [];
  for (const parent of packages) {
    const optional = Object.keys(parent.optionalDependencies ?? {});
    const carried = optional.filter((n) => names.has(n));
    if (carried.length === 0) {
      continue;
    }
    const windows = optional.filter((n) => /win32-x64(?:-|$)/u.test(n));
    if (windows.length !== 1) {
      problems.push(
        `${parent.name} names ${windows.length} win32-x64 packages, not one`
      );
      continue;
    }
    for (const n of carried) {
      accounted.add(n);
    }
    const win = windows[0] ?? "";
    siblings.set(win, parent.optionalDependencies?.[win] ?? "");
  }
  for (const p of platform) {
    if (!accounted.has(p.name)) {
      problems.push(`${p.name} is a platform package no parent replaces`);
    }
    if (!/(?:darwin-(?:arm64|x64)|linux-x64)(?:-|$)/u.test(p.name)) {
      problems.push(`${p.name} is not a build host's`);
    }
  }
  for (const [name, version] of siblings) {
    if (!/^\d+\.\d+\.\d+(?:-[\w.]+)?$/u.test(version)) {
      problems.push(`${name} has no exact version (${version})`);
    }
  }
  refuse(problems);
  return [...siblings]
    .map(([name, version]) => ({ name, version }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Tarball entries: every one a regular file or folder under `package/`, none climbing out. Pure. */
export function tarballProblems(listing: string[], kinds: string[]): string[] {
  return [
    ...(kinds.length === listing.length && listing.length > 0
      ? []
      : ["the tarball's listing is unreadable"]),
    ...kinds
      .filter((k) => k !== "-" && k !== "d")
      .map((k) => `the tarball holds a ${k} entry`),
    ...listing
      .filter(
        (p) =>
          !p.startsWith("package/") ||
          p.split("/").includes("..") ||
          p.includes("\\")
      )
      .map((p) => `the tarball holds ${p}`),
  ];
}

/** `name@version`'s npm tarball, checked against `integrity` (sha512), kept in `cache` under its digest. */
async function npmTarball(
  name: string,
  version: string,
  integrity: Buffer,
  cache: string
) {
  const file = `${basename(name)}-${version}.tgz`;
  const dir = join(cache, integrity.toString("hex").slice(0, 32));
  const path = join(dir, file);
  const matches = async (p: string) =>
    new Bun.CryptoHasher("sha512").update(await readFile(p)).digest("hex") ===
    integrity.toString("hex");
  if (existsSync(path) && (await matches(path))) {
    return path;
  }
  await mkdir(dir, { recursive: true });
  const url = `https://registry.npmjs.org/${name}/-/${file}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  if (!res.ok) {
    throw new Error(`${url}: ${res.status}`);
  }
  const part = `${path}.${randomUUID().slice(0, 8)}.part`;
  try {
    await writeFile(part, Buffer.from(await res.arrayBuffer()));
    refuse((await matches(part)) ? [] : [`${url} does not match the lockfile`]);
    await rename(part, path);
  } finally {
    await rm(part, { force: true });
  }
  return path;
}

async function unpackTarball(tgz: string, dest: string) {
  const lines = (t: string) => t.split("\n").filter(Boolean);
  const listing = lines(
    await execOk(["tar", "-tzf", tgz], { timeout: TOOL_TIMEOUT })
  );
  const kinds = lines(
    await execOk(["tar", "-tvzf", tgz], { timeout: TOOL_TIMEOUT })
  ).map((l) => l.charAt(0));
  refuse(tarballProblems(listing, kinds).map((p) => `${basename(tgz)}: ${p}`));
  await mkdir(dest, { recursive: true });
  await execOk(["tar", "-xzf", tgz, "-C", dest, "--strip-components", "1"], {
    timeout: TOOL_TIMEOUT,
  });
}

/** Refuses a source build that is not the pin's, or whose `dist/` or server entry no longer matches its own record. */
export async function verifiedSourceBuild(from: string, pin: EmbeddedT3Pin) {
  const record = sourceRecord.parse(
    JSON.parse(await readFile(join(from, RECORD), "utf8"))
  );
  refuse([
    ...(record.host.startsWith("darwin-") || record.host === "linux-x64"
      ? []
      : [`${from} is a ${record.host} build, not a Mac's or Linux's`]),
    ...(isDeepStrictEqual(record.revision, pin.production)
      ? []
      : [`${from} is not the pinned production revision`]),
    ...(isDeepStrictEqual(record.patches, pin.patches)
      ? []
      : [`${from} does not carry the pinned patches`]),
  ]);
  const dist = await manifestOf(join(from, "dist"));
  refuseUnlessDigest("dist/", record.artifact.distSha256, treeDigest(dist));
  refuseUnlessDigest(
    "the server entry",
    record.artifact.binSha256,
    await sha256Of(join(from, record.artifact.bin))
  );
  const top = await regularFilesOf(from);
  refuse(secretPathProblems(top));
  return record;
}

/** The staged packages under `nodeModules`, each by its own `package.json`. */
async function packagesIn(nodeModules: string) {
  const out: { dir: string; pkg: Installed }[] = [];
  const visit = async (dir: string) => {
    for (const name of await readdir(dir)) {
      const at = join(dir, name);
      if (name.startsWith("@")) {
        await visit(at);
      } else if (existsSync(join(at, "package.json"))) {
        out.push({
          dir: at,
          pkg: installed.parse(
            JSON.parse(await readFile(join(at, "package.json"), "utf8"))
          ),
        });
        if (existsSync(join(at, "node_modules"))) {
          await visit(join(at, "node_modules"));
        }
      }
    }
  };
  await visit(nodeModules);
  return out;
}

interface StageOptions {
  /** The Mac or Linux build to start from: `embedded-t3-build.ts`'s `<out>`. */
  from: string;
  out: string;
  pin?: EmbeddedT3Pin;
  /** Where verified downloads stay between runs. */
  root?: string;
}

/** The Windows x64 T3 bundle in `out`, from the build `from` (see the file's header); returns its record. */
export async function stageWindowsT3(o: StageOptions) {
  const pin = o.pin ?? EMBEDDED_T3_PIN;
  const from = resolve(o.from);
  const out = resolve(o.out);
  const root = resolve(o.root ?? T3_ROOT);
  const source = await verifiedSourceBuild(from, pin);
  const nodePin = pin.node.binaries[WIN_HOST];
  const work = `${out}.partial-${randomUUID().slice(0, 8)}`;
  try {
    // The pinned lockfile, from the pinned source archive: the sha512 of each Windows package comes from it.
    const archive = await cachedDownload(
      pin.production.source,
      join(root, "downloads")
    );
    refuseUnlessDigest(
      "source archive",
      pin.production.source.sha256,
      await sha256Of(archive)
    );
    const lock = await execOk(
      [
        "tar",
        "-xzOf",
        archive,
        `t3code-${pin.production.commit}/pnpm-lock.yaml`,
      ],
      { timeout: TOOL_TIMEOUT }
    );
    refuseUnlessDigest(
      "pnpm-lock.yaml",
      pin.production.lockfileSha256,
      sha256Hex(lock)
    );

    const stage = join(work, "t3");
    const unpacked = join(work, "unpacked");
    await mkdir(stage, { recursive: true });
    await cp(from, stage, {
      filter: (file) => {
        const rel = relative(from, file);
        return !(rel === join("bin", "node") || rel === RECORD);
      },
      recursive: true,
      verbatimSymlinks: true,
    });
    const nm = join(stage, "node_modules");
    const staged = await packagesIn(nm);
    const siblings = windowsSiblingsOf(staged.map((s) => s.pkg));
    // The build host's platform packages out, their Windows x64 siblings in.
    await Promise.all(
      staged
        .filter((s) => PLATFORM_PACKAGE.test(s.pkg.name))
        .map((s) => rm(s.dir, { recursive: true }))
    );
    await Promise.all(
      FOREIGN_FOLDERS.map((f) =>
        rm(join(nm, f), { force: true, recursive: true })
      )
    );
    const npmCache = join(root, "downloads", "npm");
    const fetches = [
      ...siblings.map((s) => ({ ...s, parts: [""] })),
      ...Object.entries(WINDOWS_PREBUILDS).map(([name, parts]) => {
        const found = staged.find((s) => s.pkg.name === name);
        refuse(
          found === undefined ? [`${name} is not in the source build`] : []
        );
        return { name, parts, version: found?.pkg.version ?? "" };
      }),
    ];
    for (const f of fetches) {
      const tgz = await npmTarball(
        f.name,
        f.version,
        lockIntegrityOf(lock, f.name, f.version),
        npmCache
      );
      const into = join(unpacked, `${f.name}@${f.version}`);
      if (!existsSync(into)) {
        await unpackTarball(tgz, into);
      }
      for (const part of f.parts) {
        const src = join(into, part);
        refuse(
          existsSync(src) ? [] : [`${f.name}@${f.version} has no ${part}`]
        );
        await cp(src, join(nm, f.name, part), { recursive: true });
      }
    }
    // node-pty ships ConPTY for every Windows arch; this bundle is x64.
    const conpty = join(nm, "node-pty", "third_party", "conpty");
    if (existsSync(conpty)) {
      const arm = (
        await readdir(conpty, { recursive: true, withFileTypes: true })
      )
        .filter((e) => e.isDirectory() && e.name === CONPTY_ARM)
        .map((e) => join(e.parentPath, e.name));
      await Promise.all(
        arm.map((d) => rm(d, { force: true, recursive: true }))
      );
    }

    // The pinned Windows Node and its licence.
    const zip = await cachedDownload(nodePin, join(root, "downloads"));
    refuseUnlessDigest("node.exe's zip", nodePin.sha256, await sha256Of(zip));
    const nodeDir = join(work, "node");
    await mkdir(nodeDir, { recursive: true });
    const top = `node-v${pin.node.version}-win-x64`;
    const members = [`${top}/node.exe`, `${top}/LICENSE`];
    // GNU tar reads no zip; macOS's bsdtar does.
    await execOk(
      process.platform === "linux"
        ? ["unzip", "-q", zip, ...members, "-d", nodeDir]
        : ["tar", "-xf", zip, "-C", nodeDir, ...members],
      { timeout: TOOL_TIMEOUT }
    );
    await mkdir(join(stage, "bin"), { recursive: true });
    await cp(join(nodeDir, top, "node.exe"), join(stage, "bin", "node.exe"));
    await cp(join(nodeDir, top, "LICENSE"), join(stage, "node-LICENSE"));

    const files = await manifestOf(stage);
    refuse(secretPathProblems(files.map((f) => f.path)));
    await refuseForeignBinaries(
      stage,
      files.map((f) => f.path)
    );
    const runtimePackages = (await packagesIn(nm))
      .map((s) => `${s.pkg.name}@${s.pkg.version}`)
      .sort((a, b) => a.localeCompare(b));
    const record = {
      artifact: {
        ...source.artifact,
        nodeSha256: await sha256Of(join(stage, "bin", "node.exe")),
        runtimePackages,
      },
      crossBuild: {
        from: source.host,
        fromRecordSha256: await sha256Of(join(from, RECORD)),
        note: "the build host's verified dist/ and pure-JS packages; Windows x64 Node and native packages checked against the pin and its lockfile",
      },
      files,
      filesSha256: treeDigest(files),
      host: WIN_HOST,
      node: { ...nodePin, version: pin.node.version },
      patches: pin.patches,
      revision: pin.production,
      upstream: pin.upstream,
      windowsPackages: siblings.map((s) => `${s.name}@${s.version}`),
    };
    await writeFile(
      join(stage, RECORD),
      `${JSON.stringify(record, null, 2)}\n`
    );
    await rm(out, { force: true, recursive: true });
    await mkdir(dirname(out), { recursive: true });
    await rename(stage, out);
    return record;
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

/**
 * Refuses `bundle` unless it is a Windows x64 build of the pin whose tree is exactly its record's files (no file more or
 * less, each at its sha256, nothing but regular files). Returns the record.
 */
export async function verifiedWindowsT3(
  bundle: string,
  pin: EmbeddedT3Pin = EMBEDDED_T3_PIN
) {
  const dir = resolve(bundle);
  const raw: unknown = JSON.parse(await readFile(join(dir, RECORD), "utf8"));
  const parsed = windowsRecord.safeParse(raw);
  refuse(parsed.success ? [] : [`${dir} is not a Windows x64 T3 bundle`]);
  const record = windowsRecord.parse(raw);
  refuse([
    ...(isDeepStrictEqual(record.revision, pin.production)
      ? []
      : ["the bundle is not the pinned production revision"]),
    ...(isDeepStrictEqual(record.patches, pin.patches)
      ? []
      : ["the bundle does not carry the pinned patches"]),
    ...(isDeepStrictEqual(record.node, {
      ...pin.node.binaries[WIN_HOST],
      version: pin.node.version,
    })
      ? []
      : ["the bundle's Node is not the pinned win-x64 Node"]),
  ]);
  const onDisk = await manifestOf(dir, [RECORD]);
  const want = new Map(record.files.map((f) => [f.path, f.sha256]));
  const have = new Map(onDisk.map((f) => [f.path, f.sha256]));
  refuse([
    ...onDisk
      .filter((f) => !want.has(f.path))
      .map((f) => `${f.path} is not in the bundle's record`),
    ...record.files
      .filter((f) => !have.has(f.path))
      .map((f) => `${f.path} is missing`),
    ...onDisk
      .filter((f) => want.has(f.path) && want.get(f.path) !== f.sha256)
      .map((f) => `${f.path} changed`),
    ...secretPathProblems(record.files.map((f) => f.path)),
    ...(want.has("bin/node.exe") && want.has("dist/bin.mjs")
      ? []
      : ["the bundle has no bin/node.exe or dist/bin.mjs"]),
  ]);
  return record;
}

/**
 * windows.ts's opt-in: nothing without `bundle`; otherwise the verified bundle copied to `dest` (`<app>\t3`, where
 * life.exe finds it).
 */
export async function copyWindowsT3(bundle: string | undefined, dest: string) {
  if (bundle === undefined || bundle === "") {
    return false;
  }
  await verifiedWindowsT3(bundle);
  await rm(dest, { force: true, recursive: true });
  await cp(resolve(bundle), dest, { recursive: true });
  // What landed is what was verified.
  await verifiedWindowsT3(dest);
  process.stdout.write(`windows: embedded T3 from ${bundle}\n`);
  return true;
}

/** The Mac build app.ts makes and reuses for this chip: `out/<key>` under the build cache. */
async function defaultSourceBuild() {
  const key = digest(
    "sha256",
    JSON.stringify([
      EMBEDDED_T3_PIN,
      await readFile(join(import.meta.dir, "embedded-t3-build.ts"), "utf8"),
      process.arch,
    ]),
    16
  );
  return join(T3_ROOT, "out", key);
}

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: { from: { type: "string" }, out: { type: "string" } },
    usage:
      "usage: bun scripts/packaging/windows-t3.ts [--from <embedded T3 build>] [--out <folder>]",
  });
  const from = values.from ?? (await defaultSourceBuild());
  if (!existsSync(join(from, RECORD))) {
    throw new Error(
      `no embedded T3 build of this computer at ${from}: bun scripts/packaging/embedded-t3-build.ts --out ${from}`
    );
  }
  const key = digest(
    "sha256",
    JSON.stringify([
      EMBEDDED_T3_PIN,
      await readFile(import.meta.path, "utf8"),
      await sha256Of(join(from, RECORD)),
    ]),
    16
  );
  const out = resolve(values.out ?? join(T3_ROOT, WIN_HOST, key));
  let reused = false;
  if (existsSync(join(out, RECORD))) {
    try {
      await verifiedWindowsT3(out);
      reused = true;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      process.stdout.write(`windows-t3: rebuilding ${out}: ${why}\n`);
    }
  }
  if (!reused) {
    await stageWindowsT3({ from, out });
    await verifiedWindowsT3(out);
  }
  process.stdout.write(
    `windows-t3: ${reused ? "reused" : "staged"} ${out}\n` +
      `then: LIFE_WINDOWS_T3_BUNDLE=${out} bun scripts/packaging/windows.ts [version]\n`
  );
}
