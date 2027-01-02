import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { digest, sha256Hasher } from "@life/server/src/core/hash";
import {
  cachedDownload,
  FFMPEG_SOURCE,
  FFMPEG_VERSION,
  GIT_SOURCE,
  GIT_VERSION,
  GOG_SOURCE,
  GOG_VERSION,
  MATURIN,
  OPUS_SOURCE,
  OPUS_VERSION,
  RUST_PARTS,
  SYNAPSE_SOURCE,
  SYNAPSE_VERSION,
} from "@life/server/src/core/pinned";
import { H264_ENCODER, LOCAL_FILES_ONLY } from "@life/server/src/core/platform";
import { allowlistEnv, exec, execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";

import { parseScriptArgs } from "../shared/script-cli";
import {
  CATALYST_EMBED_REL,
  CATALYST_MACOS_MINIMUM,
  OUTER_MACOS_MINIMUM,
  versionExceeds,
} from "./catalyst";

// The programs Life runs that a new Mac does not have, built at a pinned version for Life.app (scripts/packaging/app.ts):
// git (macOS has none until the developer tools are installed, #1515) gog and ffmpeg in `Helpers/tools/bin`, one folder on the
// PATH of the helper and its agents (`apps/mac/Sources/LifeApp/Helper.swift`), and each messaging bridge in
// `Helpers/bridges/<network>` (`bundledBridge`, `host/bridges/bridges.ts`), so nothing is built with `go` on the user's Mac.
// The bridges' homeserver, Synapse, is a wheel in `Resources/life/synapse` (`bundleSynapse`), which uv installs from there.
// Each is for the build machine's chip. A bridge's pinned git ref is in `NETWORKS` (`ref`, a release tag or full commit SHA): bump one there to ship a newer
// bridge. Built binaries are cached unsigned under `<cache>` (`git-*`, `gog-*`, `ffmpeg-*`, `bridges-bin/*`, `synapse-*`) so repeat builds only copy and sign.
// A checkout builds the bridges and Synapse alone: `bun scripts/packaging/bundled-tools.ts <folder>`, then
// `LIFE_BRIDGES_DIR=<folder>` and `UV_FIND_LINKS=<folder>`.

/** Programs git runs as separate files that we keep: the rest of its install is scripts, extra tools and the manual. */
const GIT_KEPT = ["git", "git-remote-http", "git-http-fetch"];

/** The oldest macOS Life.app opens on (`LSMinimumSystemVersion`). */
export const MACOS_MINIMUM = OUTER_MACOS_MINIMUM;
/** Without a target, a C or Go program needs the build machine's own macOS. Go's flags replace its defaults, so they keep `-O2 -g`. */
const CGO_FLAGS = `-O2 -g -mmacosx-version-min=${MACOS_MINIMUM}`;
export const MAC_TARGET_ENV = {
  CGO_CFLAGS: CGO_FLAGS,
  CGO_LDFLAGS: CGO_FLAGS,
  MACOSX_DEPLOYMENT_TARGET: MACOS_MINIMUM,
};

/**
 * The C compiler and macOS SDK a build uses, for its cache key. Never `cc --version` whole: its `Target:` line names the
 * build machine's own macOS, so a release retried on GitHub's other Mac image found none of its builds.
 */
export const macCompiler = async (env?: Record<string, string | undefined>) => {
  const [compiler, sdk] = await Promise.all([
    execOk(["cc", "--version"], { env }),
    execOk(["xcrun", "--sdk", "macosx", "--show-sdk-build-version"], { env }),
  ]);
  return [compiler.split("\n", 1)[0], sdk.trim()];
};

/** Throws when the program `file` needs a newer macOS than `maximum`, or does not say which it needs. */
export async function checkMacOSMinimum(file: string, maximum = MACOS_MINIMUM) {
  // One per chip in a universal file; `LC_VERSION_MIN_MACOSX` is how programs built for macOS 10.13 and older say it.
  const needs = [
    ...(await execOk(["otool", "-ml", file])).matchAll(
      /\bminos (\S+)|LC_VERSION_MIN_MACOSX\n.*\n\s*version (\S+)/gu
    ),
  ].map((m) => m[1] ?? m[2] ?? "");
  const newer = needs.find((v) => versionExceeds(v, maximum));
  if (needs.length === 0 || newer !== undefined) {
    throw new Error(
      `${file} needs macOS ${newer ?? "(unknown)"}, allowed minimum is ${maximum}`
    );
  }
}

/** Mach-O's magic numbers, either byte order, and 32/64-bit universal binaries. */
export const MACH_O_MAGICS = new Set([
  "feedface",
  "feedfacf",
  "cefaedfe",
  "cffaedfe",
  "cafebabe",
  "bebafeca",
  "cafebabf",
]);

/** True when `file` starts with a 4-byte Mach-O or universal binary magic number. */
export async function isMachOFile(file: string): Promise<boolean> {
  const f = await open(file, "r");
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await f.read(head, 0, 4, 0);
    return bytesRead === 4 && MACH_O_MAGICS.has(head.toString("hex"));
  } finally {
    await f.close();
  }
}

/** Throws when any program or library in the folder `app` needs a newer macOS than Life.app opens on, whoever built it.
 * The embedded Mac Catalyst client (`Contents/Helpers/Life.app`) has its own 26.5 floor. */
export async function checkAppMacOSMinimum(app: string) {
  const catalystPrefix = `${join(app, CATALYST_EMBED_REL)}/`;
  const entries = await readdir(app, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const file = join(entry.parentPath, entry.name);
    if (entry.isFile() && (await isMachOFile(file))) {
      const floor = file.startsWith(catalystPrefix)
        ? CATALYST_MACOS_MINIMUM
        : MACOS_MINIMUM;
      await checkMacOSMinimum(file, floor);
    }
  }
}

/** `file` is the program of this name in `dir`, signed by `sign`. */
type Sign = (file: string) => Promise<unknown>;

/**
 * No Rust, gettext, Perl, Python, expat or OpenSSL: Life needs none of what they add. RUNTIME_PREFIX makes the
 * install relocatable; symlinks, not hard links, for the 150 programs that are the one binary.
 */
const GIT_MAKE = [
  ...["make", "-j", "6", "prefix=/usr", "RUNTIME_PREFIX=1", "NO_RUST=1"],
  ...["NO_GETTEXT=1", "NO_TCLTK=1", "NO_PERL=1", "NO_PYTHON=1", "NO_EXPAT=1"],
  ...["NO_OPENSSL=1", "NO_PCRE2=1", "NO_INSTALL_HARDLINKS=1"],
];

/**
 * git's install, built from its pinned source once per source, make line, macOS target, chip, compiler and SDK, and kept in `cache`
 * (unsigned: a build signs its own copy). It lands whole or not at all.
 */
async function builtGit(cache: string) {
  const compiler = await macCompiler();
  const key = digest(
    "sha256",
    JSON.stringify([
      GIT_SOURCE.sha256,
      GIT_MAKE,
      MAC_TARGET_ENV,
      process.arch,
      compiler,
    ]),
    16
  );
  const built = join(cache, `git-${GIT_VERSION}-${key}`);
  if (existsSync(built)) {
    return built;
  }
  const partial = `${built}.partial`;
  const src = join(partial, "src");
  const stage = join(partial, "stage");
  await rm(partial, { force: true, recursive: true });
  await mkdir(src, { recursive: true });
  await execOk([
    ...["tar", "-xJf", await cachedDownload(GIT_SOURCE, cache)],
    ...["-C", src, "--strip-components", "1"],
  ]);
  await execOk([...GIT_MAKE, `DESTDIR=${stage}`, "install"], {
    cwd: src,
    env: { ...process.env, ...MAC_TARGET_ENV },
    timeout: 1_800_000,
  });
  await checkMacOSMinimum(join(stage, "usr/bin/git"));
  await rename(stage, built);
  await rm(partial, { force: true, recursive: true });
  return built;
}

/** git, from its pinned source, into `tools` (bin/git, libexec/git-core/…: it finds its helpers beside itself; no templates, which a signed app cannot hold: the helper's `GIT_TEMPLATE_DIR` is empty). */
export async function bundleGit(tools: string, cache: string, sign: Sign) {
  const stage = await builtGit(cache);
  await mkdir(join(tools, "bin"), { recursive: true });
  await execOk([
    "ditto",
    "--norsrc",
    join(stage, "usr", "libexec"),
    join(tools, "libexec"),
  ]);
  await execOk([
    "ditto",
    "--norsrc",
    join(stage, "usr", "bin", "git"),
    join(tools, "bin", "git"),
  ]);
  const kept = join(tools, "libexec", "git-core");
  const entries = await readdir(kept, { withFileTypes: true });
  await Promise.all(
    entries
      .filter((f) => !(f.isSymbolicLink() || GIT_KEPT.includes(f.name)))
      .map((f) => rm(join(kept, f.name), { force: true, recursive: true }))
  );
  await Promise.all(
    [join(tools, "bin", "git"), ...GIT_KEPT.map((k) => join(kept, k))].map(
      (f) => sign(f)
    )
  );
}

const COMMIT_SHA = /^[0-9a-f]{40}$/i;
/** The source's own bytes: Git for Windows otherwise rewrites line ends, which a bridge embeds in its program. */
const AS_WRITTEN = ["-c", "core.autocrlf=false"];

/** `url` at `ref` (a release tag or full commit SHA) in `src`: a clone already there is reused (a slow network fails `git clone`); a new one lands whole or not at all. */
export async function cloneAtRef(url: string, ref: string, src: string) {
  const at = await exec([
    ...["git", `--git-dir=${join(src, ".git")}`, "rev-parse"],
    ...["HEAD", `${ref}^{commit}`],
  ]);
  const [head, pinned] = at.stdout.split("\n");
  if (at.code === 0 && head === pinned) {
    return;
  }
  const partial = `${src}.partial`;
  await rm(partial, { force: true, recursive: true });
  if (COMMIT_SHA.test(ref)) {
    await execOk(["git", "init", "-q", partial]);
    await execOk(
      ["git", "-C", partial, "fetch", "-q", "--depth", "1", url, ref],
      {
        timeout: 300_000,
      }
    );
    await execOk([
      ...["git", ...AS_WRITTEN, "-C", partial],
      ...["checkout", "-q", "FETCH_HEAD"],
    ]);
  } else {
    await execOk(
      [
        ...[
          "git",
          ...AS_WRITTEN,
          "clone",
          "-q",
          "--depth",
          "1",
          "--branch",
          ref,
        ],
        ...[url, partial],
      ],
      { timeout: 300_000 }
    );
  }
  await rm(src, { force: true, recursive: true });
  await rename(partial, src);
}

const BRIDGE_GO_BUILD = [
  "build",
  "-p",
  "2",
  "-trimpath",
  "-ldflags=-s -w",
  "-tags",
  "goolm",
];
const BRIDGE_KEY_HEX_LEN = 16;

interface BridgePlan {
  bin: string;
  cachedBin: string;
  cmd: string;
  ref: string;
  repo: string;
  src: string;
}

/** The computer a set of bridges is built for: what differs between Life.app and the Windows package. */
export interface BridgeTarget {
  /** Throws when the built program `file` would not run on a user's computer. */
  check: (
    file: string,
    built: { cmd: string; src: string }
  ) => Promise<unknown>;
  /** The program's file ending. */
  exe: "" | ".exe";
  /** Go's flags that this one bridge needs more than the others. */
  flags?: (built: { cmd: string; src: string }) => Promise<string[]>;
  /** What the build depends on beside the source and `BRIDGE_GO_BUILD`: a change of any builds again. */
  key: () => Promise<unknown[]>;
  /** Go and the environment it builds in, asked for only when something is built. */
  tools: () => Promise<{ env: Record<string, string | undefined>; go: string }>;
}

const MAC_BRIDGES: BridgeTarget = {
  check: (file) => checkMacOSMinimum(file),
  exe: "",
  key: async () => [
    MAC_TARGET_ENV,
    process.arch,
    ...(await Promise.all([execOk(["go", "version"]), macCompiler()])),
  ],
  tools: () =>
    Promise.resolve({ env: { ...process.env, ...MAC_TARGET_ENV }, go: "go" }),
};

const buildUncachedBridges = async (
  uncached: BridgePlan[],
  binCache: string,
  target: BridgeTarget
): Promise<void> => {
  const repos = new Map<string, { ref: string; repo: string }>();
  for (const { ref, repo, src } of uncached) {
    if (!repos.has(src)) {
      repos.set(src, { ref, repo });
    }
  }
  const [{ env, go }] = await Promise.all([
    target.tools(),
    mkdir(binCache, { recursive: true }),
    ...[...repos.entries()].map(([src, { ref, repo }]) =>
      cloneAtRef(`https://github.com/${repo}`, ref, src)
    ),
  ]);
  for (const { cachedBin, cmd, src } of uncached) {
    const partial = `${cachedBin}.partial`;
    await rm(partial, { force: true });
    const flags = (await target.flags?.({ cmd, src })) ?? [];
    await execOk(
      [go, ...BRIDGE_GO_BUILD, ...flags, "-o", partial, `./${cmd}`],
      { cwd: src, env, timeout: 1_800_000 }
    );
    await target.check(partial, { cmd, src });
    await rename(partial, cachedBin);
  }
};

/**
 * Every network's bridge, built from its pinned ref's source (Go, on this machine) into `dest/<network>` (`.exe` on
 * Windows). Source clones live in `<cache>/bridges-src` and compiled unsigned binaries in `<cache>/bridges-bin`, keyed by
 * repo, ref, command, flags and the target's own key. Each network's cached program is returned.
 */
export async function bundleBridges(
  dest: string,
  cache: string,
  { sign, target = MAC_BRIDGES }: { sign?: Sign; target?: BridgeTarget } = {}
) {
  await mkdir(dest, { recursive: true });
  const srcCache = join(cache, "bridges-src");
  const binCache = join(cache, "bridges-bin");
  const targetKey = await target.key();
  const plans = NETWORKS.map((n) => {
    const key = digest(
      "sha256",
      JSON.stringify([n.repo, n.ref, n.cmd, BRIDGE_GO_BUILD, ...targetKey]),
      BRIDGE_KEY_HEX_LEN
    );
    return {
      bin: join(dest, `${n.name}${target.exe}`),
      cachedBin: join(binCache, `${n.name}-${key}`),
      cmd: n.cmd,
      name: n.name,
      ref: n.ref,
      repo: n.repo,
      src: join(srcCache, `${n.repo.replace("/", "-")}-${n.ref}`),
    };
  });
  const present = await Promise.all(
    plans.map((p) => Bun.file(p.cachedBin).exists())
  );
  const uncached = plans.filter((_, i) => present[i] !== true);
  if (uncached.length > 0) {
    await buildUncachedBridges(uncached, binCache, target);
  }
  await Promise.all(
    plans.map(async ({ bin, cachedBin }) => {
      await copyFile(cachedBin, bin);
      await sign?.(bin);
    })
  );
  return plans.map(({ cachedBin, name }) => ({ cachedBin, name }));
}

const GOG_GO_BUILD = [
  ...["go", "build", "-p", "2", "-trimpath"],
  `-ldflags=-s -w -X github.com/openclaw/gogcli/internal/cmd.version=v${GOG_VERSION}`,
];

/** gog, from its pinned source, into `tools/bin`: its own release needs macOS 15. Built once per source, flags, macOS target, chip, Go, C compiler and SDK, as the bridges are. */
export async function bundleGog(tools: string, cache: string, sign: Sign) {
  const compilers = await Promise.all([
    execOk(["go", "version"]),
    macCompiler(),
  ]);
  const key = digest(
    "sha256",
    JSON.stringify([
      GOG_SOURCE,
      GOG_GO_BUILD,
      MAC_TARGET_ENV,
      process.arch,
      compilers,
    ]),
    16
  );
  const built = join(cache, `gog-${GOG_VERSION}-${key}`);
  if (!existsSync(built)) {
    const src = join(cache, `gog-src-${GOG_SOURCE.commit}`);
    const partial = `${built}.partial`;
    await mkdir(cache, { recursive: true });
    await cloneAtRef(GOG_SOURCE.url, GOG_SOURCE.commit, src);
    await rm(partial, { force: true });
    await execOk([...GOG_GO_BUILD, "-o", partial, "./cmd/gog"], {
      cwd: src,
      // cgo on, as in gog's own Mac release.
      env: { ...process.env, ...MAC_TARGET_ENV, CGO_ENABLED: "1" },
      timeout: 1_800_000,
    });
    await checkMacOSMinimum(partial);
    await rename(partial, built);
  }
  await mkdir(join(tools, "bin"), { recursive: true });
  await copyFile(built, join(tools, "bin", "gog"));
  await sign(join(tools, "bin", "gog"));
}

/** Opus as a static library alone. */
const OPUS_CONFIGURE = [
  ...["./configure", "--disable-shared", "--enable-static"],
  ...["--disable-doc", "--disable-extra-programs"],
];
/**
 * ffmpeg alone, for local files: its own decoders, Opus, and macOS's H.264 encoder and zlib. No GPL part, no library found
 * by chance on the build machine, no network.
 */
const FFMPEG_CONFIGURE = [
  ...["./configure", "--disable-autodetect", "--disable-network"],
  ...["--disable-doc", "--disable-debug", "--disable-ffplay"],
  ...["--disable-ffprobe", "--disable-x86asm"],
  ...["--enable-libopus", "--enable-videotoolbox", "--enable-zlib"],
];

/**
 * ffmpeg finds Opus only through pkg-config, which a Mac has not: this one answers for the Opus just built. `configure`
 * first asks its version, and takes a refusal for no pkg-config at all.
 */
export const OPUS_PKG_CONFIG = `#!/bin/sh
case "$*" in --version | *opus*) ;; *) exit 1 ;; esac
[ "$1" != --libs ] || echo "-lopus -lm"
`;

/** ffmpeg, from its pinned source, into `tools/bin`, and its licence with Opus's at `license`. Built once per source, configuration, macOS target, chip, C compiler and SDK. */
export async function bundleFfmpeg(
  tools: string,
  license: string,
  cache: string,
  sign: Sign
) {
  const key = digest(
    "sha256",
    JSON.stringify([
      [FFMPEG_SOURCE, OPUS_SOURCE],
      [OPUS_CONFIGURE, FFMPEG_CONFIGURE],
      MAC_TARGET_ENV,
      process.arch,
      await macCompiler(),
    ]),
    16
  );
  const built = join(cache, `ffmpeg-${FFMPEG_VERSION}-${key}`);
  if (!existsSync(built)) {
    const partial = `${built}.partial`;
    const opus = join(partial, "opus");
    const src = join(partial, "src");
    const installed = join(partial, "installed");
    await rm(partial, { force: true, recursive: true });
    await Promise.all([opus, src].map((d) => mkdir(d, { recursive: true })));
    const env = { ...process.env, ...MAC_TARGET_ENV };
    const make = async (cwd: string, configure: string[], target: string) => {
      const o = { cwd, env, timeout: 1_800_000 };
      await execOk(configure, o);
      await execOk(["make", "-j", "6", target], o);
    };
    for (const [pin, dir] of [
      [OPUS_SOURCE, opus],
      [FFMPEG_SOURCE, src],
    ] as const) {
      await execOk([
        ...["tar", "-xf", await cachedDownload(pin, cache)],
        ...["-C", dir, "--strip-components", "1"],
      ]);
    }
    await make(opus, [...OPUS_CONFIGURE, `--prefix=${installed}`], "install");
    const pkgConfig = join(partial, "pkg-config");
    await writeFile(pkgConfig, OPUS_PKG_CONFIG, { mode: 0o755 });
    await make(
      src,
      [
        ...FFMPEG_CONFIGURE,
        `--pkg-config=${pkgConfig}`,
        `--extra-cflags=-I${join(installed, "include")} -I${join(installed, "include", "opus")}`,
        `--extra-ldflags=-L${join(installed, "lib")}`,
      ],
      "ffmpeg"
    );
    const program = join(src, "ffmpeg");
    await checkMacOSMinimum(program);
    await checkConverts(program);
    const licenses = [join(src, "COPYING.LGPLv2.1"), join(opus, "COPYING")];
    const texts = await Promise.all(licenses.map((f) => readFile(f, "utf8")));
    await writeFile(`${built}-LICENSE`, texts.join("\n\n"));
    await rename(program, built);
    await rm(partial, { force: true, recursive: true });
  }
  await mkdir(join(tools, "bin"), { recursive: true });
  await copyFile(built, join(tools, "bin", "ffmpeg"));
  await copyFile(`${built}-LICENSE`, license);
  await sign(join(tools, "bin", "ffmpeg"));
}

/** Throws unless `ffmpeg` makes what Life asks of it: Ogg Opus, AAC, a JPEG and H.264, from made-up sound and picture. */
export async function checkConverts(ffmpeg: string) {
  const dir = await mkdtemp(join(tmpdir(), "life-ffmpeg-"));
  const make = (args: string[], out: string) =>
    execOk([ffmpeg, "-loglevel", "error", "-y", ...args, join(dir, out)]);
  try {
    await make(
      ["-f", "lavfi", "-i", "sine=duration=1", "-c:a", "aac"],
      "a.m4a"
    );
    await make(
      [
        ...LOCAL_FILES_ONLY,
        "-i",
        join(dir, "a.m4a"),
        "-c:a",
        "libopus",
        "-b:a",
        "32k",
      ],
      "a.ogg"
    );
    await make(
      [
        ...["-f", "lavfi", "-i", "testsrc=duration=1:size=640x480"],
        ...["-c:v", ...H264_ENCODER, "-pix_fmt", "yuv420p"],
      ],
      "v.mp4"
    );
    await make(
      [
        ...LOCAL_FILES_ONLY,
        "-i",
        join(dir, "v.mp4"),
        "-frames:v",
        "1",
        "-c:v",
        "mjpeg",
      ],
      "v.jpg"
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

/** maturin's arguments. */
const SYNAPSE_BUILD = [
  "build",
  "--release",
  "--locked",
  "--strip",
  "--jobs",
  "6",
];
/**
 * All the build is given, so nothing else on the machine (a key in its environment, a compiler flag, another Rust) reaches
 * it or changes the wheel unseen by its cache key: macOS's own programs, Life's target and the developer tools in use.
 */
const synapseBuildEnv = () =>
  allowlistEnv(["DEVELOPER_DIR"], {
    ...MAC_TARGET_ENV,
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  });
/** Synapse's one compiled file, inside its wheel. */
const SYNAPSE_LIBRARY = "synapse/synapse_rust.abi3.so";

/**
 * Synapse's wheel, unpacked in a folder of its own name, built from its pinned source with pinned tools (its crates are
 * checked against the source's own `Cargo.lock`) once per pin, build line, macOS target, C compiler and SDK, and kept in
 * `cache` (unsigned). The tools go with the build: only the wheel is kept. It builds in the system's temporary folder: cargo
 * reads a `.cargo/config.toml` in every folder above the source, so under a home folder it would read that person's.
 */
async function builtSynapse(cache: string) {
  if (process.arch !== "arm64") {
    throw new Error("Synapse's wheel is built on Apple silicon only");
  }
  const env = synapseBuildEnv();
  const key = digest(
    "sha256",
    JSON.stringify([
      [SYNAPSE_SOURCE, MATURIN, ...RUST_PARTS],
      SYNAPSE_BUILD,
      env,
      await macCompiler(env),
    ]),
    16
  );
  const built = join(cache, `synapse-${SYNAPSE_VERSION}-${key}`);
  if (existsSync(built)) {
    return built;
  }
  const partial = `${built}.partial`;
  const work = await mkdtemp(join(tmpdir(), "life-synapse-"));
  try {
    const src = join(work, "src");
    const rust = join(work, "rust");
    const wheels = join(work, "wheels");
    await rm(partial, { force: true, recursive: true });
    await Promise.all(
      [src, join(rust, "bin"), partial].map((d) =>
        mkdir(d, { recursive: true })
      )
    );
    // Unpacked in turn: Rust's parts share one folder.
    for (const [pin, dir, strip] of [
      [SYNAPSE_SOURCE, src, "1"],
      [MATURIN, join(rust, "bin"), "0"],
      ...RUST_PARTS.map((part) => [part, rust, "2"] as const),
    ] as const) {
      const file = await cachedDownload(pin, work);
      await execOk(
        ["tar", "-xf", file, "-C", dir, "--strip-components", strip],
        { timeout: 300_000 }
      );
    }
    const maturin = join(rust, "bin", "maturin");
    await execOk([maturin, ...SYNAPSE_BUILD, "--out", wheels], {
      cwd: src,
      env: {
        ...env,
        CARGO_HOME: join(work, "cargo"),
        HOME: work,
        PATH: `${join(rust, "bin")}:${env.PATH}`,
        TMPDIR: work,
      },
      timeout: 1_800_000,
    });
    const [wheel] = await readdir(wheels);
    if (wheel === undefined) {
      throw new Error("maturin built no Synapse wheel");
    }
    const files = join(partial, wheel);
    await execOk(["ditto", "-x", "-k", join(wheels, wheel), files]);
    await checkMacOSMinimum(join(files, SYNAPSE_LIBRARY));
    await rename(partial, built);
  } finally {
    await rm(work, { force: true, recursive: true });
  }
  return built;
}

/**
 * Synapse's wheel in the folder `dest`, its compiled file signed by `sign`: Apple's notarization looks inside archives,
 * and the app's own scan and signature do not. The wheel's list of its files (`RECORD`) says the signed file's digest.
 */
export async function bundleSynapse(dest: string, cache: string, sign?: Sign) {
  await packSynapse(await builtSynapse(cache), dest, sign);
}

/** The wheel unpacked in `built`, its compiled file signed and listed again, packed into `dest`. */
export async function packSynapse(built: string, dest: string, sign?: Sign) {
  const [wheel] = await readdir(built);
  if (wheel === undefined) {
    throw new Error(`no Synapse wheel in ${built}`);
  }
  const files = join(dest, ".unpacked");
  await mkdir(dest, { recursive: true });
  await execOk(["ditto", "--norsrc", join(built, wheel), files]);
  await sign?.(join(files, SYNAPSE_LIBRARY));
  const library = await readFile(join(files, SYNAPSE_LIBRARY));
  const sha256 = sha256Hasher().update(library).digest("base64url");
  const record = join(
    files,
    `matrix_synapse-${SYNAPSE_VERSION}.dist-info`,
    "RECORD"
  );
  const lines = (await readFile(record, "utf-8")).split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${SYNAPSE_LIBRARY},`));
  if (at === -1) {
    throw new Error(`${wheel} does not list ${SYNAPSE_LIBRARY}`);
  }
  lines[at] = `${SYNAPSE_LIBRARY},sha256=${sha256},${library.length}`;
  await writeFile(record, lines.join("\n"));
  const out = resolve(dest, wheel);
  await rm(out, { force: true });
  await execOk(["zip", "-qrXD", out, "."], { cwd: files });
  await rm(files, { force: true, recursive: true });
}

/** Each bridge's licence and where its source is; `changed` says what a target changed in one. */
export const bridgeNotices = (
  changed: Partial<Record<(typeof NETWORKS)[number]["name"], string>> = {}
) =>
  NETWORKS.map(
    (n) =>
      `${n.label} bridge ${n.ref}, AGPL v3 (mautrix) or its own licence: built ${changed[n.name] ?? "unchanged"} from https://github.com/${n.repo}/tree/${n.ref}`
  );

/** The licences and sources a copy of these programs carries (GPL v2 for git, AGPL for the mautrix bridges and Synapse). */
export const bundledNotice = () =>
  [
    `git ${GIT_VERSION}, GPL v2: built unchanged from ${GIT_SOURCE.url}`,
    `gog ${GOG_VERSION}, MIT: built unchanged from ${GOG_SOURCE.url}/tree/${GOG_SOURCE.commit}`,
    `ffmpeg ${FFMPEG_VERSION}, LGPL v2.1 or later: built unchanged from ${FFMPEG_SOURCE.url}, with Opus ${OPUS_VERSION}, BSD: ${OPUS_SOURCE.url}`,
    `Synapse ${SYNAPSE_VERSION}, AGPL v3: built unchanged from ${SYNAPSE_SOURCE.url}`,
    ...bridgeNotices(),
    "",
  ].join("\n");

if (import.meta.main) {
  const {
    positionals: [dest],
  } = parseScriptArgs({ allowPositionals: true });
  if (dest === undefined || dest === "") {
    throw new Error(
      "usage: bun scripts/packaging/bundled-tools.ts <folder for the bridges and Synapse>"
    );
  }
  await bundleBridges(dest, join(dest, ".build"));
  await bundleSynapse(dest, join(dest, ".build"));
}
