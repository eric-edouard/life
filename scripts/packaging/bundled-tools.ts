import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { digest } from "@life/server/src/core/hash";
import {
  cachedDownload,
  GIT_SOURCE,
  GIT_VERSION,
  GOG_VERSION,
  gogRelease,
} from "@life/server/src/core/pinned";
import { exec, execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";
import { parseArgsOrThrow } from "../shared/script-cli";

// The programs Life runs that a new Mac does not have, built or fetched at a pinned version for Life.app (scripts/packaging/app.ts):
// git (macOS has none until the developer tools are installed, #1515) and gog in `Helpers/tools/bin`, one folder on the
// PATH of the helper and its agents (`apps/mac/Sources/LifeApp/Helper.swift`), and each messaging bridge in
// `Helpers/bridges/<network>` (`bundledBridge`, `host/messaging/bridges.ts`), so nothing is built with `go` on the user's Mac.
// Each is for the build machine's chip. A bridge's pinned git ref is in `NETWORKS` (`ref`, a release tag or full commit SHA): bump one there to ship a newer
// bridge. A checkout builds the bridges alone: `bun scripts/packaging/bundled-tools.ts <folder>`, then `LIFE_BRIDGES_DIR=<folder>`.

/** Programs git runs as separate files that we keep: the rest of its install is scripts, extra tools and the manual. */
const GIT_KEPT = ["git", "git-remote-http", "git-http-fetch"];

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
 * git's install, built from its pinned source once per source, make line, chip and compiler, and kept in `cache`
 * (unsigned: a build signs its own copy). It lands whole or not at all.
 */
async function builtGit(cache: string) {
  const compiler = await execOk(["cc", "--version"]);
  const key = digest(
    "sha256",
    JSON.stringify([GIT_SOURCE.sha256, GIT_MAKE, process.arch, compiler]),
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
    timeout: 900_000,
  });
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
    join(stage, "usr", "libexec"),
    join(tools, "libexec"),
  ]);
  await execOk([
    "ditto",
    join(stage, "usr", "bin", "git"),
    join(tools, "bin", "git"),
  ]);
  const kept = join(tools, "libexec", "git-core");
  for (const f of await readdir(kept, { withFileTypes: true })) {
    if (!(f.isSymbolicLink() || GIT_KEPT.includes(f.name))) {
      // biome-ignore lint/performance/noAwaitInLoops: one small removal each
      await rm(join(kept, f.name), { force: true, recursive: true });
    }
  }
  for (const f of [
    join(tools, "bin", "git"),
    ...GIT_KEPT.map((k) => join(kept, k)),
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: signing order is not important, one file each
    await sign(f);
  }
}

/** gog, from its pinned release, into `tools/bin`. */
export async function bundleGog(tools: string, cache: string, sign: Sign) {
  const pin = gogRelease(process.arch === "arm64" ? "arm64" : "amd64");
  await mkdir(join(tools, "bin"), { recursive: true });
  await execOk([
    ...["tar", "-xzf", await cachedDownload(pin, cache)],
    ...["-C", join(tools, "bin"), "gog"],
  ]);
  await sign(join(tools, "bin", "gog"));
}

const COMMIT_SHA = /^[0-9a-f]{40}$/i;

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
    await execOk(["git", "-C", partial, "checkout", "-q", "FETCH_HEAD"]);
  } else {
    await execOk(
      [
        ...["git", "clone", "-q", "--depth", "1", "--branch", ref],
        ...[url, partial],
      ],
      { timeout: 300_000 }
    );
  }
  await rm(src, { force: true, recursive: true });
  await rename(partial, src);
}

/** Every network's bridge, built from its pinned ref's source (Go, on this machine) into `dest/<network>`. */
export async function bundleBridges(dest: string, cache: string, sign?: Sign) {
  await mkdir(dest, { recursive: true });
  const cloned = new Set<string>();
  for (const n of NETWORKS) {
    const { ref } = n;
    const src = join(cache, `${n.repo.replace("/", "-")}-${ref}`);
    if (!cloned.has(src)) {
      cloned.add(src);
      // biome-ignore lint/performance/noAwaitInLoops: the builds share the machine's cores
      await cloneAtRef(`https://github.com/${n.repo}`, ref, src);
    }
    const bin = join(dest, n.name);
    await execOk(
      [
        "go",
        "build",
        "-trimpath",
        "-ldflags=-s -w",
        "-tags",
        "goolm",
        "-o",
        bin,
        `./${n.cmd}`,
      ],
      { cwd: src, timeout: 900_000 }
    );
    await sign?.(bin);
  }
}

/** The licences and sources a copy of these programs carries (GPL v2 for git, AGPL for the mautrix bridges). */
export const bundledNotice = () =>
  [
    `git ${GIT_VERSION}, GPL v2: built unchanged from ${GIT_SOURCE.url}`,
    `gog ${GOG_VERSION}, MIT: https://github.com/steipete/gogcli/tree/v${GOG_VERSION}`,
    ...NETWORKS.map(
      (n) =>
        `${n.label} bridge ${n.ref}, AGPL v3 (mautrix) or its own licence: built unchanged from https://github.com/${n.repo}/tree/${n.ref}`
    ),
    "",
  ].join("\n");

if (import.meta.main) {
  const {
    positionals: [dest],
  } = parseArgsOrThrow({ allowPositionals: true });
  if (!dest) {
    throw new Error(
      "usage: bun scripts/packaging/bundled-tools.ts <folder for the bridges>"
    );
  }
  await bundleBridges(dest, join(dest, ".build"));
}
