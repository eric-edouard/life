import { join } from "node:path";

import type { Pin } from "@life/server/src/core/pinned";
import { z } from "zod";

import pinData from "./embedded-t3-pin.json" with { type: "json" };

// The embedded T3 pin: the one upstream T3 revision Life builds its private T3 server from, with every input the build
// (`embedded-t3-build.ts`) checks before it uses it. Changing the server is a reviewed edit here, never a moving branch
// or tag (`docs/releasing.md`, "Moving the embedded T3 pin"). Pure: the checks take what the build read.

/** One upstream revision: its full commit, the source archive at it and the lockfile that archive must carry. */
export interface T3Revision {
  commit: string;
  lockfileSha256: string;
  source: Pin;
}

/** A tracked change to upstream source, applied in list order: its file in `EMBEDDED_T3_PATCHES`, sha256 and one purpose. */
export interface T3Patch {
  file: string;
  purpose: string;
  sha256: string;
}

/** The hosts with pinned binaries: a build runs on a Mac or Linux, and Windows x64 is staged from either. */
export type T3BuildHost =
  | "darwin-arm64"
  | "darwin-x64"
  | "linux-x64"
  | "win-x64";

export interface EmbeddedT3Pin {
  node: { binaries: Record<T3BuildHost, Pin>; version: string };
  packageManager: {
    binaries: Record<T3BuildHost, Pin>;
    name: string;
    version: string;
  };
  patches: T3Patch[];
  /** The revision Life builds and ships. */
  production: T3Revision;
  /** The revision the cutover was tested on (the connection doc's "tested source"); kept apart from `production`. */
  reference: T3Revision;
  /** The one package built, its program and the upstream script that builds it. */
  server: { bin: string; buildScript: string; packageName: string };
  upstream: string;
}

export const EMBEDDED_T3_PATCHES = join(import.meta.dir, "embedded-t3-patches");

const UPSTREAM = "https://github.com/pingdotgg/t3code";

// Privacy: a build on the developer's Mac downloads T3's source from GitHub (`codeload.github.com`), Node from
// `nodejs.org`, and pnpm with T3's locked packages from npm (`registry.npmjs.org`); each sees the build machine's IP
// address, nothing of the owner's. Off: don't build the embedded T3 server. SECURITY.md, "What leaves the Mac".
const sourceOf = (commit: string): Pin["url"] =>
  `https://codeload.github.com/pingdotgg/t3code/tar.gz/${commit}`;
const nodeUrlOf = (version: string, host: T3BuildHost) =>
  `https://nodejs.org/dist/v${version}/node-v${version}-${host}.${host.startsWith("win") ? "zip" : "tar.gz"}`;
const pnpmPackageOf = (host: T3BuildHost) =>
  `exe.${host === "win-x64" ? "win32-x64" : host}`;
const pnpmUrlOf = (version: string, host: T3BuildHost) =>
  `https://registry.npmjs.org/@pnpm/${pnpmPackageOf(host)}/-/${pnpmPackageOf(host)}-${version}.tgz`;

/** The pin itself: the reviewed data in `embedded-t3-pin.json`, checked by `pinProblems` before every build. */
export const EMBEDDED_T3_PIN: EmbeddedT3Pin = pinData;

const HEX64 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const PATCH_FILE = /^(?<order>\d{4})-[a-z0-9-]+\.patch$/u;
const HOSTS: T3BuildHost[] = [
  "darwin-arm64",
  "darwin-x64",
  "linux-x64",
  "win-x64",
];

/** The message of each check that failed. */
const failed = (checks: [boolean, string][]): string[] =>
  checks.filter(([ok]) => !ok).map(([, message]) => message);

const revisionProblems = (name: string, r: T3Revision) =>
  failed([
    [COMMIT.test(r.commit), `${name}: commit is not a full sha`],
    [HEX64.test(r.source.sha256), `${name}: source sha256 malformed`],
    [HEX64.test(r.lockfileSha256), `${name}: lockfile sha256 malformed`],
    [
      r.source.url === sourceOf(r.commit),
      `${name}: source url is not the archive of ${r.commit}`,
    ],
  ]);

const binaryProblems = (
  what: string,
  version: string,
  binaries: Record<T3BuildHost, Pin>,
  urlOf: (version: string, host: T3BuildHost) => string
): string[] =>
  HOSTS.flatMap((h) => {
    if (!Object.hasOwn(binaries, h)) {
      return [`${what} ${h}: missing`];
    }
    const b = binaries[h];
    const url = urlOf(version, h);
    return failed([
      [HEX64.test(b.sha256), `${what} ${h}: sha256 malformed`],
      [b.url === url, `${what} ${h}: url is not ${url}`],
    ]);
  });

/** The number a patch file leads with, or NaN when it is not named `NNNN-<name>.patch`. */
const patchNumberOf = (file: string): number =>
  Number(PATCH_FILE.exec(file)?.groups?.order ?? Number.NaN);

// Patches apply in rising number order; a dropped patch leaves its number unused rather than renaming the rest.
const patchOrderProblems = (patches: T3Patch[]): string[] =>
  patches.flatMap((p, i) => {
    const previous = i === 0 ? 0 : patchNumberOf(patches[i - 1]?.file ?? "");
    return failed([
      [
        patchNumberOf(p.file) > previous,
        `patch ${p.file}: not named NNNN-<name>.patch above the patch before it`,
      ],
      [HEX64.test(p.sha256), `patch ${p.file}: sha256 malformed`],
      [p.purpose.trim() !== "", `patch ${p.file}: no purpose`],
    ]);
  });

/** What is wrong with `pin`, one line each; empty when the build may use it. */
export const pinProblems = (pin: EmbeddedT3Pin): string[] => [
  ...failed([
    [pin.upstream === UPSTREAM, `upstream is not ${UPSTREAM}`],
    [VERSION.test(pin.node.version), "node version malformed"],
    [
      pin.packageManager.name === "pnpm" &&
        VERSION.test(pin.packageManager.version),
      "package manager is not a pnpm version",
    ],
  ]),
  ...revisionProblems("production", pin.production),
  ...revisionProblems("reference", pin.reference),
  ...binaryProblems("node", pin.node.version, pin.node.binaries, nodeUrlOf),
  ...binaryProblems(
    "pnpm",
    pin.packageManager.version,
    pin.packageManager.binaries,
    pnpmUrlOf
  ),
  ...patchOrderProblems(pin.patches),
];

/** Refuses `actual` unless it is the pinned `expected` digest of `what`. */
export function refuseUnlessDigest(
  what: string,
  expected: string,
  actual: string
) {
  if (actual !== expected) {
    throw new Error(`${what}: sha256 ${actual} is not the pinned ${expected}`);
  }
}

/**
 * What is wrong with the patch folder against the pin: `onDisk` is every file there with its sha256. A pinned patch
 * missing or changed, or any file the pin doesn't list (drift), refuses the build.
 */
export function patchProblems(
  pinned: T3Patch[],
  onDisk: { file: string; sha256: string }[]
): string[] {
  const disk = new Map(onDisk.map((f) => [f.file, f.sha256]));
  const listed = new Set(pinned.map((p) => p.file));
  return [
    ...pinned.map((p) => {
      const sum = disk.get(p.file);
      if (sum === undefined) {
        return `patch ${p.file}: missing`;
      }
      return sum === p.sha256
        ? ""
        : `patch ${p.file}: sha256 ${sum} is not the pinned ${p.sha256}`;
    }),
    ...onDisk
      .filter((f) => !listed.has(f.file))
      .map((f) => `patch ${f.file}: not in the pin`),
  ].filter(Boolean);
}

/**
 * What is wrong with the archive's listing for `commit`: every entry sits under GitHub's one `t3code-<commit>/` folder,
 * with no absolute path or `..` step, so stripping that folder lands everything inside staging.
 */
export function archiveProblems(entries: string[], commit: string): string[] {
  const root = `t3code-${commit}/`;
  if (entries.length === 0) {
    return ["archive is empty"];
  }
  return entries
    .filter(
      (e) =>
        !e.startsWith(root) || e.startsWith("/") || e.split("/").includes("..")
    )
    .map((e) => `archive entry outside ${root}: ${e}`);
}

/**
 * What is wrong with the kinds of the archive's entries: `kinds` is the first character of each line of `tar -tv` (one
 * per entry of `archiveProblems`' listing, `count`). A file (`-`) or folder (`d`) is unpacked; a symbolic link (`l`) is
 * listed by GitHub for links in the repository and never unpacked (the build removes each before anything reads
 * staging); any other kind (a hard link, a device, a pipe) refuses the build.
 */
export function archiveKindProblems(kinds: string[], count: number): string[] {
  if (kinds.length !== count) {
    return [`archive lists ${kinds.length} kinds for ${count} entries`];
  }
  const others = [...new Set(kinds.filter((k) => !"-dl".includes(k)))];
  return others.map((k) => `archive holds an entry of kind ${k}`);
}

/** The keys of an upstream `package.json` the build checks; the rest is ignored. */
export const upstreamPackageJson = z.looseObject({
  bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  engines: z.looseObject({ node: z.string().optional() }).optional(),
  name: z.string().optional(),
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});
type PackageJson = z.infer<typeof upstreamPackageJson>;

/** What is wrong with the upstream manifests against the pin: the Node and pnpm versions and the server package built. */
export function upstreamProblems(
  pin: EmbeddedT3Pin,
  root: PackageJson,
  server: PackageJson
): string[] {
  const pm = `${pin.packageManager.name}@${pin.packageManager.version}`;
  const bin =
    (typeof server.bin === "string" ? server.bin : server.bin?.t3) ?? "none";
  const node = root.engines?.node ?? "none";
  return failed([
    [
      root.packageManager === pm,
      `upstream packageManager ${root.packageManager ?? "none"} is not ${pm}`,
    ],
    [
      node === pin.node.version,
      `upstream engines.node ${node} is not ${pin.node.version}`,
    ],
    [
      server.name === pin.server.packageName,
      `apps/server is ${server.name ?? "unnamed"}, not ${pin.server.packageName}`,
    ],
    [bin === pin.server.bin, `apps/server bin ${bin} is not ${pin.server.bin}`],
    [
      Boolean(server.scripts?.[pin.server.buildScript]),
      `apps/server has no ${pin.server.buildScript} script`,
    ],
  ]);
}

/** One digest for a built tree: each file's sha256 and path, in path order, hashed. Pure. */
export function treeDigestOf(
  files: { path: string; sha256: string }[],
  sha256: (text: string) => string
) {
  return sha256(
    [...files]
      .sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)))
      .map((f) => `${f.sha256}  ${f.path}\n`)
      .join("")
  );
}

/**
 * The host a build runs on, or why it can't. Life.app carries only a Mac's build; Linux's exists to stage the Windows
 * bundle, so a Windows check or release never waits for a hosted Mac.
 */
export function buildHostOf(platform: string, arch: string): T3BuildHost {
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return `darwin-${arch}`;
  }
  if (platform === "linux" && arch === "x64") {
    return "linux-x64";
  }
  throw new Error(
    `the embedded T3 build runs on a Mac or Linux x64; this is ${platform}-${arch}`
  );
}
