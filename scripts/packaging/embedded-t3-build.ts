import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

import { sha256Hex, sha256Of } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { cachedDownload } from "@life/server/src/core/pinned";
import { execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import type { EmbeddedT3Pin, T3BuildHost } from "./embedded-t3-pin";
import {
  archiveKindProblems,
  archiveProblems,
  buildHostOf,
  EMBEDDED_T3_PATCHES,
  EMBEDDED_T3_PIN,
  patchProblems,
  pinProblems,
  refuseUnlessDigest,
  treeDigestOf,
  upstreamPackageJson,
  upstreamProblems,
} from "./embedded-t3-pin";

// The embedded T3 server's build from its pin (`embedded-t3-pin.ts`), in staging outside Life's tree; it fails closed.
// It fetches the pinned source archive, Node and pnpm (each checked against its sha256), unpacks the source into a
// fresh staging folder of its own (`stage-<commit>-<run>`), checks the lockfile, applies the pinned patches in order (each
// whole or the build stops), installs the server package's dependencies from the frozen lock, builds only that package
// (`pnpm --filter t3 build:bundle`) and writes into `<out>` what runs it: the pinned Node (`bin/node`), `dist/`, the
// packages the bundle loads from disk (`node_modules/`, upstream's own list of runtime externals), upstream's and Node's
// licences and a build record. `<out>` appears only when everything passed; a failure leaves no staging and no
// `<out>.partial`. Each long step runs as its own process group, killed whole on its timeout. Life.app carries `<out>` as
// `Contents/Resources/t3` (`scripts/packaging/app.ts`); the agent service launches it (`agent-service/runtimes/t3/t3-server.ts`).
// `bun scripts/packaging/embedded-t3-build.ts [--root <folder>] [--out <folder>]`.

/** What the build keeps between runs: verified downloads and pnpm's content-addressed store. */
const DEFAULT_ROOT = join(
  homedir(),
  "Library",
  "Caches",
  "app.life.build",
  "embedded-t3"
);
const INSTALL_TIMEOUT = 1_800_000;
const BUILD_TIMEOUT = 900_000;
const TOOL_TIMEOUT = 300_000;

/** Every regular file under `dir`, with its path from `dir` and its sha256. */
async function filesOf(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((e) => e.isFile());
  return await Promise.all(
    files.map(async (e) => {
      const file = join(e.parentPath, e.name);
      return { path: relative(dir, file), sha256: await sha256Of(file) };
    })
  );
}

const isInside = (child: string, parent: string) =>
  child === parent || child.startsWith(parent + sep);

/** Staging is never Life's tree. A run removes only the staging folder it made itself (`stage-<commit>-<run>`). */
async function refuseStagingIn(root: string) {
  const real = existsSync(root) ? await realpath(root) : resolve(root);
  if (isInside(real, LIFE_CODE_DIR)) {
    throw new Error(`staging ${real} is inside ${LIFE_CODE_DIR}`);
  }
}

/**
 * Unpacked source holds only files and folders: each symbolic link (GitHub lists links in the repository) is removed
 * before anything reads staging, and any other kind refuses the build. Returns how many links were removed.
 */
async function keepFilesAndFolders(dir: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const links = entries.filter((e) => e.isSymbolicLink());
  const others = entries.filter(
    (e) => !(e.isSymbolicLink() || e.isFile() || e.isDirectory())
  );
  fail(
    others.map(
      (e) =>
        `unpacked ${relative(dir, join(e.parentPath, e.name))} is neither a file nor a folder`
    )
  );
  await Promise.all(links.map((e) => unlink(join(e.parentPath, e.name))));
  return links.length;
}

/** Runs in the pinned Node, handed over as its source: the server's dependencies upstream's rule leaves on disk. */
async function listRuntimeExternals(rule: string, manifest: string) {
  const isRuleModule = (
    v: unknown
  ): v is { isRuntimeExternalCliDependency: (id: string) => boolean } =>
    typeof v === "object" &&
    v !== null &&
    "isRuntimeExternalCliDependency" in v &&
    typeof v.isRuntimeExternalCliDependency === "function";
  const upstream: unknown = await import(rule);
  if (!isRuleModule(upstream)) {
    throw new TypeError(`Missing isRuntimeExternalCliDependency in ${rule}`);
  }
  const { readFileSync } = await import("node:fs");
  const pkg: unknown = JSON.parse(readFileSync(manifest, "utf8"));
  const deps =
    typeof pkg === "object" &&
    pkg !== null &&
    "dependencies" in pkg &&
    typeof pkg.dependencies === "object" &&
    pkg.dependencies !== null
      ? pkg.dependencies
      : {};
  const names = Object.keys(deps).filter((name) =>
    upstream.isRuntimeExternalCliDependency(name)
  );
  process.stdout.write(JSON.stringify(names));
}

/**
 * The server's dependencies the bundle leaves on disk, by upstream's own rule (`scripts/lib/cli-external-packages.ts`,
 * the list its CLI archive stages), read by the pinned Node from the staged source.
 */
async function runtimeExternalsOf(
  src: string,
  env: Record<string, string>,
  node: string
): Promise<string[]> {
  const rule = pathToFileURL(
    join(src, "scripts", "lib", "cli-external-packages.ts")
  ).href;
  const manifest = join(src, "apps", "server", "package.json");
  const code = `(${listRuntimeExternals.toString()})(${JSON.stringify(rule)}, ${JSON.stringify(manifest)})`;
  const names = z.array(z.string()).parse(
    JSON.parse(
      await execOk([node, "--input-type=module", "-e", code], {
        cwd: src,
        env,
        timeout: TOOL_TIMEOUT,
      })
    )
  );
  fail(names.length === 0 ? ["upstream lists no runtime externals"] : []);
  return names;
}

const installedPackage = z.looseObject({
  dependencies: z.record(z.string(), z.string()).optional(),
  name: z.string(),
  optionalDependencies: z.record(z.string(), z.string()).optional(),
  version: z.string(),
});

/**
 * Copies `names` and everything they depend on from a hoisted `node_modules` (`from`) into `to`, each package at its
 * own path, without `.bin` folders or another platform's node-pty prebuilds; a missing optional dependency is skipped,
 * a missing required one refuses the build. Returns each package copied, `name@version`, sorted.
 */
async function copyRuntimePackages(
  from: string,
  names: string[],
  to: string,
  host: T3BuildHost
): Promise<string[]> {
  const found = new Map<string, string>();
  const resolveFrom = (name: string, pkgDir: string) => {
    for (let dir = pkgDir; isInside(dir, from); dir = dirname(dir)) {
      const candidate = join(dir, "node_modules", name);
      if (existsSync(join(candidate, "package.json"))) {
        return candidate;
      }
    }
    const top = join(from, name);
    return existsSync(join(top, "package.json")) ? top : undefined;
  };
  const queue = names.map((name) => ({ name, optional: false, parent: from }));
  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) {
      break;
    }
    const dir = resolveFrom(next.name, next.parent);
    const hasDir = dir !== undefined && dir !== "";
    fail(
      hasDir || next.optional
        ? []
        : [`runtime package ${next.name} is not in the deploy`]
    );
    if (!hasDir || found.has(dir)) {
      continue;
    }
    const pkg = installedPackage.parse(
      await Bun.file(join(dir, "package.json")).json()
    );
    found.set(dir, `${pkg.name}@${pkg.version}`);
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      queue.push({ name: dep, optional: false, parent: dir });
    }
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) {
      queue.push({ name: dep, optional: true, parent: dir });
    }
  }
  // Outer packages before the ones nested in them, one at a time: a nested copy lands inside its parent's.
  const dirs = [...found.keys()].sort(
    (a, b) => a.split(sep).length - b.split(sep).length
  );
  for (const dir of dirs) {
    await cp(dir, join(to, relative(from, dir)), {
      filter: (file) => {
        const inside = relative(dir, file).split(sep);
        return !(inside[0] === "node_modules" || inside.includes(".bin"));
      },
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  // Another platform's native binaries, as upstream's archive prunes them (`scripts/build-cli-archive.ts`).
  const [platform] = host.split("-");
  const foreignIn = async (dir: string, keep: string) =>
    existsSync(dir)
      ? (await readdir(dir)).filter((d) => d !== keep).map((d) => join(dir, d))
      : [];
  const onnx = join(to, "onnxruntime-node", "bin");
  const foreign = [
    ...(await foreignIn(join(to, "node-pty", "prebuilds"), host)),
    ...(
      await Promise.all(
        (existsSync(onnx) ? await readdir(onnx) : []).map((napi) =>
          foreignIn(join(onnx, napi), platform ?? host)
        )
      )
    ).flat(),
  ];
  await Promise.all(
    foreign.map((d) => rm(d, { force: true, recursive: true }))
  );
  return [...found.values()].sort((a, b) => a.localeCompare(b));
}

const fail = (problems: string[]) => {
  if (problems.length > 0) {
    throw new Error(`embedded T3 build refused:\n  ${problems.join("\n  ")}`);
  }
};

interface BuildOptions {
  out: string;
  patchesDir?: string;
  root?: string;
}

/** Refuses the build unless `patchesDir` holds exactly the pinned `patches`, each at its pinned sha256. */
export async function refuseChangedPatches(
  patches: EmbeddedT3Pin["patches"],
  patchesDir: string
) {
  const onDisk = existsSync(patchesDir)
    ? await Promise.all(
        (await readdir(patchesDir)).map(async (file) => ({
          file,
          sha256: await sha256Of(join(patchesDir, file)),
        }))
      )
    : [];
  fail(patchProblems(patches, onDisk));
}

/** Applies the pinned `patches` to `src` in their order, each whole or the build stops; `ceiling` bounds git's search. */
export async function applyPatches(
  src: string,
  patches: EmbeddedT3Pin["patches"],
  patchesDir: string,
  ceiling: string
) {
  // `git apply` is all or nothing per patch; the ceiling keeps it from finding a repository above staging.
  const gitEnv = {
    GIT_CEILING_DIRECTORIES: ceiling,
    HOME: join(ceiling, "home"),
    PATH: "/usr/bin:/bin",
  };
  for (const p of patches) {
    const file = join(patchesDir, p.file);
    await execOk(["git", "apply", "--check", file], {
      cwd: src,
      env: gitEnv,
    }).catch((e: unknown) => {
      throw new Error(
        `patch ${p.file} does not apply: ${e instanceof Error ? e.message : String(e)}`
      );
    });
    await execOk(["git", "apply", file], { cwd: src, env: gitEnv });
  }
}

/** Proven build-only file suffixes removed from staged embedded T3 (`dist/` and `node_modules/`). */
const BUILD_WASTE_SUFFIXES = [".map", ".d.ts", ".d.mts", ".d.cts"] as const;

/**
 * Strips proven build-only waste (`*.map`, `*.d.ts`, `*.d.mts`, `*.d.cts`) from `dir` without touching
 * runtime modules, native binaries, manifests, or license files.
 */
export async function pruneEmbeddedT3BuildWaste(dir: string): Promise<{
  bytesRemoved: number;
  filesRemoved: number;
}> {
  if (!existsSync(dir)) {
    return { bytesRemoved: 0, filesRemoved: 0 };
  }
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  let filesRemoved = 0;
  let bytesRemoved = 0;
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    if (!BUILD_WASTE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
      continue;
    }
    const filePath = join(entry.parentPath, entry.name);
    const info = await stat(filePath);
    await unlink(filePath);
    filesRemoved += 1;
    bytesRemoved += info.size;
  }
  return { bytesRemoved, filesRemoved };
}

const ONNX_ALIAS_DYLIB = /^libonnxruntime\.(\d+)\.dylib$/u;
const ONNX_VERSIONED_DYLIB = (major: string) =>
  new RegExp(`^libonnxruntime\\.${major}\\.\\d+(?:\\.\\d+)+\\.dylib$`, "u");

/**
 * Deduplicates identical `libonnxruntime.<major>.dylib` and `libonnxruntime.<major>.<minor>.<patch>.dylib`
 * copies under `node_modules/onnxruntime-node/bin/**\/darwin/**` by replacing the short-name copy with a
 * relative symlink to the versioned library ONLY when both are regular files with identical SHA-256 digests.
 */
export async function dedupeOnnxRuntimeDylibs(nodeModulesDir: string): Promise<{
  bytesSaved: number;
  deduped: string[];
}> {
  const onnxBin = join(nodeModulesDir, "onnxruntime-node", "bin");
  if (!existsSync(onnxBin)) {
    return { bytesSaved: 0, deduped: [] };
  }
  const entries = await readdir(onnxBin, {
    recursive: true,
    withFileTypes: true,
  });
  const deduped: string[] = [];
  let bytesSaved = 0;
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const match = ONNX_ALIAS_DYLIB.exec(entry.name);
    const major = match?.[1];
    if (major === undefined || major === "") {
      continue;
    }
    const parent = entry.parentPath;
    if (!parent.split(sep).includes("darwin")) {
      continue;
    }
    const versionedPattern = ONNX_VERSIONED_DYLIB(major);
    const siblings = await readdir(parent);
    const versionedName = siblings
      .filter((name) => versionedPattern.test(name))
      .sort()[0];
    if (versionedName === undefined) {
      continue;
    }
    const aliasPath = join(parent, entry.name);
    const versionedPath = join(parent, versionedName);
    const [aliasStat, versionedStat] = await Promise.all([
      lstat(aliasPath),
      lstat(versionedPath),
    ]);
    if (!(aliasStat.isFile() && versionedStat.isFile())) {
      continue;
    }
    if (aliasStat.size !== versionedStat.size) {
      continue;
    }
    const [aliasHash, versionedHash] = await Promise.all([
      sha256Of(aliasPath),
      sha256Of(versionedPath),
    ]);
    if (aliasHash !== versionedHash) {
      continue;
    }
    await unlink(aliasPath);
    await symlink(versionedName, aliasPath);
    deduped.push(relative(nodeModulesDir, aliasPath));
    bytesSaved += aliasStat.size;
  }
  return { bytesSaved, deduped };
}

/**
 * Verifies the bundled Node runtime can `dlopen` `onnxruntime-node` (including its deduplicated
 * `libonnxruntime` symlink) after code signing. Refuses the build if native loading fails.
 */
export async function verifyOnnxRuntimeLoad(t3Dir: string): Promise<void> {
  const onnxDir = join(t3Dir, "node_modules", "onnxruntime-node");
  if (!existsSync(onnxDir)) {
    return;
  }
  const nodeBin = join(t3Dir, "bin", "node");
  if (!existsSync(nodeBin)) {
    throw new Error(`embedded T3 missing Node binary at ${nodeBin}`);
  }
  const out = (
    await execOk(
      [
        nodeBin,
        "-e",
        'const ort = require("./node_modules/onnxruntime-node"); if (typeof ort.InferenceSession !== "function") { throw new Error("onnxruntime-node missing InferenceSession"); } process.stdout.write("ok");',
      ],
      { cwd: t3Dir, timeout: TOOL_TIMEOUT }
    )
  ).trim();
  if (out !== "ok") {
    throw new Error(`onnxruntime-node native load check returned: ${out}`);
  }
}

/** `pin`'s production revision built into `out` (see the file's header); returns the build record. */
export async function buildEmbeddedT3(pin: EmbeddedT3Pin, o: BuildOptions) {
  fail(pinProblems(pin));
  const root = resolve(o.root ?? DEFAULT_ROOT);
  const out = resolve(o.out);
  await refuseStagingIn(root);
  await refuseStagingIn(out);
  const host = buildHostOf(process.platform, process.arch);
  const rev = pin.production;
  const downloads = join(root, "downloads");
  const stage = join(root, `stage-${rev.commit}-${randomUUID().slice(0, 8)}`);
  const src = join(stage, "src");
  const tools = join(stage, "tools");
  const partial = `${out}.partial`;
  let done = false;
  try {
    await mkdir(src, { recursive: true });
    await mkdir(join(tools, "node"), { recursive: true });
    await mkdir(join(tools, "pnpm"), { recursive: true });
    await mkdir(join(stage, "home"), { recursive: true });
    // `cachedDownload` keeps a file only once its sha256 matches; a cached one is checked again here.
    const [archive, nodeArchive, pnpmArchive] = await Promise.all([
      cachedDownload(rev.source, downloads),
      cachedDownload(pin.node.binaries[host], downloads),
      cachedDownload(pin.packageManager.binaries[host], downloads),
    ]);
    refuseUnlessDigest(
      "source archive",
      rev.source.sha256,
      await sha256Of(archive)
    );
    refuseUnlessDigest(
      "node",
      pin.node.binaries[host].sha256,
      await sha256Of(nodeArchive)
    );
    refuseUnlessDigest(
      "pnpm",
      pin.packageManager.binaries[host].sha256,
      await sha256Of(pnpmArchive)
    );

    const lines = (text: string) => text.split("\n").filter(Boolean);
    const listing = lines(
      await execOk(["tar", "-tzf", archive], { timeout: TOOL_TIMEOUT })
    );
    const kinds = lines(
      await execOk(["tar", "-tvzf", archive], { timeout: TOOL_TIMEOUT })
    ).map((line) => line.charAt(0));
    fail([
      ...archiveProblems(listing, rev.commit),
      ...archiveKindProblems(kinds, listing.length),
    ]);
    await execOk(
      ["tar", "-xzf", archive, "-C", src, "--strip-components", "1"],
      { timeout: TOOL_TIMEOUT }
    );
    const linksRemoved = await keepFilesAndFolders(src);
    await execOk(
      [
        "tar",
        "-xzf",
        nodeArchive,
        "-C",
        join(tools, "node"),
        "--strip-components",
        "1",
      ],
      { timeout: TOOL_TIMEOUT }
    );
    await execOk(
      [
        "tar",
        "-xzf",
        pnpmArchive,
        "-C",
        join(tools, "pnpm"),
        "--strip-components",
        "1",
      ],
      { timeout: TOOL_TIMEOUT }
    );

    const readJson = async (file: string) =>
      upstreamPackageJson.parse(await Bun.file(join(src, file)).json());
    fail(
      upstreamProblems(
        pin,
        await readJson("package.json"),
        await readJson("apps/server/package.json")
      )
    );

    const patchesDir = o.patchesDir ?? EMBEDDED_T3_PATCHES;
    await refuseChangedPatches(pin.patches, patchesDir);
    // The lockfile the pin names, checked before any patch touches the source.
    refuseUnlessDigest(
      "pnpm-lock.yaml",
      rev.lockfileSha256,
      await sha256Of(join(src, "pnpm-lock.yaml"))
    );
    await applyPatches(src, pin.patches, patchesDir, stage);

    // Only the pinned tools on the PATH, in a home of staging's own: no developer config, token or global store.
    const env = {
      CI: "1",
      HOME: join(stage, "home"),
      PATH: `${join(tools, "node", "bin")}:/usr/bin:/bin`,
    };
    const pnpm = join(tools, "pnpm", "pnpm");
    const nodeBin = join(tools, "node", "bin", "node");
    const nodeVersion = (await execOk([nodeBin, "--version"], { env })).trim();
    const pnpmVersion = (await execOk([pnpm, "--version"], { env })).trim();
    fail([
      ...(nodeVersion === `v${pin.node.version}`
        ? []
        : [`node reports ${nodeVersion}`]),
      ...(pnpmVersion === pin.packageManager.version
        ? []
        : [`pnpm reports ${pnpmVersion}`]),
    ]);
    const filter = pin.server.packageName;
    const install = [
      ...[pnpm, "install", "--frozen-lockfile", "--filter", `${filter}...`],
      ...["--store-dir", join(root, "pnpm-store")],
      "--config.manage-package-manager-versions=false",
    ];
    const build = [pnpm, "--filter", filter, pin.server.buildScript];
    await execOk(install, {
      cwd: src,
      env,
      group: true,
      timeout: INSTALL_TIMEOUT,
    });
    await execOk(build, { cwd: src, env, group: true, timeout: BUILD_TIMEOUT });
    // The packages the bundle loads from disk, from a production deploy of the server package off the same frozen lock.
    const deployed = join(stage, "deploy");
    const deploy = [
      ...[pnpm, "--filter", filter, "deploy", "--prod", "--frozen-lockfile"],
      ...["--store-dir", join(root, "pnpm-store")],
      "--config.node-linker=hoisted",
      "--config.manage-package-manager-versions=false",
      deployed,
    ];
    await execOk(deploy, {
      cwd: src,
      env,
      group: true,
      timeout: INSTALL_TIMEOUT,
    });
    const externals = await runtimeExternalsOf(src, env, nodeBin);

    await rm(partial, { force: true, recursive: true });
    await mkdir(dirname(partial), { recursive: true });
    await cp(join(src, "apps", "server", "dist"), join(partial, "dist"), {
      recursive: true,
    });
    await cp(
      join(src, "apps", "server", "package.json"),
      join(partial, "package.json")
    );
    await cp(join(src, "LICENSE"), join(partial, "LICENSE"));
    await mkdir(join(partial, "bin"), { recursive: true });
    await cp(nodeBin, join(partial, "bin", "node"));
    await cp(join(tools, "node", "LICENSE"), join(partial, "node-LICENSE"));
    const runtimePackages = await copyRuntimePackages(
      join(deployed, "node_modules"),
      externals,
      join(partial, "node_modules"),
      host
    );
    await pruneEmbeddedT3BuildWaste(join(partial, "dist"));
    await pruneEmbeddedT3BuildWaste(join(partial, "node_modules"));
    if (existsSync(join(src, "third-party-licenses"))) {
      await cp(
        join(src, "third-party-licenses"),
        join(partial, "third-party-licenses"),
        { recursive: true }
      );
    }
    const dist = await filesOf(join(partial, "dist"));
    const record = {
      artifact: {
        bin: pin.server.bin,
        binSha256: await sha256Of(join(partial, pin.server.bin)),
        distFiles: dist.length,
        distSha256: treeDigestOf(dist, sha256Hex),
        nodeSha256: await sha256Of(join(partial, "bin", "node")),
        runtimePackages,
        licenses: (await filesOf(partial))
          .filter(
            (f) =>
              /(?:^|\/)(?:LICEN[CS]E|NOTICE|COPYING)[^/]*$/iu.test(f.path) ||
              f.path.startsWith(`third-party-licenses${sep}`)
          )
          .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path))),
      },
      // Paths in the record are staging-relative: it names no machine.
      commands: [install, build, deploy].map((c) =>
        c
          .slice(1)
          .map((arg) => arg.replace(stage, "<stage>").replace(root, "<root>"))
      ),
      linksNotUnpacked: linksRemoved,
      host,
      node: { ...pin.node.binaries[host], version: pin.node.version },
      packageManager: {
        ...pin.packageManager.binaries[host],
        name: pin.packageManager.name,
        version: pin.packageManager.version,
      },
      patches: pin.patches,
      revision: rev,
      upstream: pin.upstream,
    };
    await writeFile(
      join(partial, "build-record.json"),
      `${JSON.stringify(record, null, 2)}\n`
    );
    await rm(out, { force: true, recursive: true });
    await rename(partial, out);
    done = true;
    return record;
  } finally {
    await rm(stage, { force: true, recursive: true });
    if (!done) {
      await rm(partial, { force: true, recursive: true });
    }
  }
}

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: { out: { type: "string" }, root: { type: "string" } },
    usage:
      "usage: bun scripts/packaging/embedded-t3-build.ts [--root <staging folder>] [--out <folder>]",
  });
  const root = values.root ?? DEFAULT_ROOT;
  const record = await buildEmbeddedT3(EMBEDDED_T3_PIN, {
    out: values.out ?? join(root, "out", EMBEDDED_T3_PIN.production.commit),
    root,
  });
  process.stdout.write(`${JSON.stringify(record.artifact, null, 2)}\n`);
}
