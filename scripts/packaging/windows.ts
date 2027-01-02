import { existsSync, lstatSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

import { sha256Hasher } from "@life/server/src/core/hash";
import type { Pin } from "@life/server/src/core/pinned";
import {
  cachedDownload,
  GIT_WINDOWS,
  GOG_WINDOWS,
  FFMPEG_WINDOWS,
  isWindowsLlamaRuntimeFile,
  LLAMA_WINDOWS,
  RESTIC_WINDOWS,
} from "@life/server/src/core/pinned";
import { resticBinaryPath, WINDOWS } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";
import { provePageLoads } from "@life/server/src/host/platform/browser-broker";
import {
  DEFAULT_VERSION,
  FEED_FILE,
  PACKAGE_ID,
} from "@life/server/src/host/windows/update";

import { buildServer } from "../../apps/voice-server/scripts/build-server";
import { parseScriptArgs } from "../shared/script-cli";
import { stageChromeForTestingWindows } from "./browser-cft";
import { copyReleaseNotes } from "./bundle-release-notes";
import { checkConverts } from "./bundled-tools";
import { copyGoogleClient } from "./google-client";
import { buildResources, COMPILE_FLAGS, NATIVE_COMPILE_FLAGS } from "./helper";
import {
  checkPicturesAndPdfs,
  stageWindowsImageMagick,
  stageWindowsPoppler,
} from "./picture-pdf-tools";
import { smokeProjectTools, stageProjectTools } from "./project-tools";
import { REPORTING_FLAGS } from "./reporting-flags";
import { writeRollbackShape } from "./rollback-shape";
import { copyTelegramApp } from "./telegram-app";
import { stageWindowsBridges } from "./windows-bridges";
import { windowsFeedWith } from "./windows-feed";
import { stageWindowsSynapse } from "./windows-synapse";
import { copyWindowsT3 } from "./windows-t3";
import UV_WINDOWS from "./windows-uv.json" with { type: "json" };

// The Windows package, built from the Mac or Linux (packaging bundle W): `life.exe` (the supervisor, the helper commands
// and the agent service in one Bun binary), the resources it reads beside it, its tools (`tools\bin`, bundled Git for Windows' `tools\git`) and
// voice's server, packed by Velopack's `vpk` into `dist/windows/releases`: Setup.exe, the full package and the feed
// `life.exe` updates from. It builds on the Mac, Linux or a Windows runner. Usage: `bun scripts/packaging/windows.ts [version]`
// (default `LIFE_VERSION`, else `DEFAULT_VERSION`). The orchestrator runs it; `vpk` comes from `dotnet tool install -g vpk`.

const ROOT = join(import.meta.dir, "../..");
const OUT = join(ROOT, "dist", "windows");
const APP = join(OUT, "app");
const RELEASES = join(OUT, "releases");
/** Life's own icon on Windows: the L the tray shows (`host/windows/tray.ico`). */
const ICON = join(ROOT, "apps", "server", "src", "host", "windows", "tray.ico");
/** Velopack's tool, from its dotnet tool install (`vpk.exe` on Windows). */
const VPK = join(
  homedir(),
  ".dotnet",
  "tools",
  process.platform === "win32" ? "vpk.exe" : "vpk"
);

/** `vpk pack`'s arguments: `packDir` as the app `outDir` holds the installer and the feed of (channel `win`). `vpk` packs
 * for its own host unless the `[win]` directive says otherwise, so a build on another system asks for Windows. */
export function vpkArgs({
  icon,
  noPortable = false,
  outDir,
  packDir,
  platform,
  version,
}: {
  icon: string;
  noPortable?: boolean;
  outDir: string;
  packDir: string;
  platform: string;
  version: string;
}) {
  return [
    ...(platform === "win32" ? [] : ["[win]"]),
    "pack",
    "--packId",
    PACKAGE_ID,
    "--packVersion",
    version,
    "--packDir",
    packDir,
    "--mainExe",
    "life.exe",
    "--packTitle",
    "Life",
    "--icon",
    icon,
    "--outputDir",
    outDir,
    "--channel",
    "win",
    "--skipVeloAppCheck",
    "--framework",
    "vcredist143-x64",
    "--shortcuts",
    "StartMenuRoot",
    ...(noPortable ? ["--noPortable"] : []),
  ];
}

/** The zips' downloads, kept between builds outside `dist/windows` so each build's clean slate never wipes them. */
const CACHE = join(ROOT, "dist", "windows-cache", "downloads");
/** The PDF reader as built, minutes of compiling that `release-cache.yml` keeps between releases. */
const BUILT_PDF_TOOLS = join(
  ROOT,
  "dist",
  "windows-cache",
  "picture-pdf-tools"
);

/** Finds the single `lib/<tfm>` directory inside a Velopack `.nupkg` archive listing that carries `life.exe`. */
export function nupkgAppPrefix(listing: string): string {
  const prefixes = new Set<string>();
  for (const raw of listing.split(/\r?\n/u)) {
    const match = /^(lib\/[^/]+)\/life\.exe$/u.exec(
      raw.trim().replaceAll("\\", "/")
    );
    if (match?.[1] !== undefined) {
      prefixes.add(match[1]);
    }
  }
  if (prefixes.size !== 1) {
    throw new Error(
      `windows: expected one lib/<tfm>/life.exe in nupkg, found ${prefixes.size}`
    );
  }
  return [...prefixes][0] ?? "";
}

/** The tar that reads zip: Windows' own (bsdtar) by full path, since Git's GNU tar on a runner's PATH reads `D:\…` as a
 * remote host; the system's elsewhere. */
const TAR = WINDOWS
  ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
  : "tar";

/** `pin`'s archive (`.zip`, `.7z` or `.tar.bz2`), checked against its sha256, unpacked into `dest` (`TAR`, which reads them on the Mac, Linux and Windows). */
async function unpackArchive(
  pin: Pin,
  dest: string,
  exclude: readonly string[] = []
) {
  await mkdir(dest, { recursive: true });
  const archive = await cachedDownload(pin, CACHE);
  await execOk(
    [
      TAR,
      "-xf",
      archive,
      "-C",
      dest,
      ...exclude.map((pattern) => `--exclude=${pattern}`),
    ],
    { timeout: 300_000 }
  );
}

/** Broken POSIX symlinks inside `Git-*-64-bit.tar.bz2` (`/proc/*`) that fail Windows `tar.exe` / `vpk pack` (MSYS2 provides `/dev` and `/proc` virtually). */
export const EXCLUDED_BUNDLED_GIT_TAR_PATHS = [
  "dev",
  "dev/*",
  "etc/mtab",
] as const;

/** Executables bundled Git for Windows must keep so both Git CLI and Claude Code's Git Bash (`cygpath` included) work offline. */
export const REQUIRED_BUNDLED_GIT_FILES = [
  "cmd/git.exe",
  "bin/bash.exe",
  "usr/bin/bash.exe",
  "usr/bin/cygpath.exe",
  "usr/bin/msys-2.0.dll",
] as const;

/** Non-CLI extras pruned from `Git-*-64-bit.tar.bz2` (HTML docs, Tcl/Tk GUIs, Vim/`vi`, Perl, locales, broken POSIX links) to keep Setup.exe lean without touching Git, Git LFS, or Bash/MSYS2 coreutils. */
const PRUNED_BUNDLED_GIT_PATHS = [
  "cmd/git-gui.exe",
  "cmd/gitk.exe",
  "dev",
  "etc/mtab",
  // Git Bash puts this folder first on the PATH, so Git's own PDF reader would hide Life's.
  "ucrt64/bin/pdftotext.exe",
  "ucrt64/bin/tcl86.dll",
  "ucrt64/bin/tclsh.exe",
  "ucrt64/bin/tk86.dll",
  "ucrt64/bin/wish.exe",
  "ucrt64/lib/dde1.4",
  "ucrt64/lib/reg1.3",
  "ucrt64/lib/tcl8",
  "ucrt64/lib/tcl8.6",
  "ucrt64/lib/tk8.6",
  "ucrt64/share/doc",
  "ucrt64/share/git-gui",
  "ucrt64/share/gitk",
  "ucrt64/share/gitweb",
  "ucrt64/share/locale",
  "usr/bin/ex.exe",
  "usr/bin/perl.exe",
  "usr/bin/rview.exe",
  "usr/bin/rvim.exe",
  "usr/bin/vi",
  "usr/bin/view.exe",
  "usr/bin/vim.exe",
  "usr/bin/vimdiff.exe",
  "usr/lib/perl5",
  "usr/share/doc",
  "usr/share/info",
  "usr/share/locale",
  "usr/share/man",
  "usr/share/perl5",
  "usr/share/vim",
] as const;

const PERL_STUB_PATTERN = /^(?:perl5(?:\.\d+)*\.exe|msys-perl5_\d+\.dll)$/i;

/** Recursively finds any dangling symlinks under `dir` that would break `vpk pack`. */
async function findBrokenSymlinks(dir: string, rel = ""): Promise<string[]> {
  const broken: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink() || lstatSync(full).isSymbolicLink()) {
      if (!existsSync(full)) {
        broken.push(nextRel);
      }
    } else if (entry.isDirectory()) {
      broken.push(...(await findBrokenSymlinks(full, nextRel)));
    }
  }
  return broken;
}

/** Removes non-CLI bloat from unpacked Git for Windows and verifies every required Git/Bash binary is present with zero broken symlinks. */
export async function pruneAndVerifyBundledGit(gitDir: string) {
  await Promise.all(
    PRUNED_BUNDLED_GIT_PATHS.map((rel) =>
      rm(join(gitDir, ...rel.split("/")), { force: true, recursive: true })
    )
  );
  const usrBin = join(gitDir, "usr", "bin");
  if (existsSync(usrBin)) {
    const extras = (await readdir(usrBin)).filter((name) =>
      PERL_STUB_PATTERN.test(name)
    );
    await Promise.all(
      extras.map((name) => rm(join(usrBin, name), { force: true }))
    );
  }
  const brokenLinks = await findBrokenSymlinks(gitDir);
  if (brokenLinks.length > 0) {
    throw new Error(
      `windows: bundled Git for Windows contains broken symlinks: ${brokenLinks.join(", ")}`
    );
  }
  const missing = REQUIRED_BUNDLED_GIT_FILES.filter(
    (rel) => !existsSync(join(gitDir, ...rel.split("/")))
  );
  if (missing.length > 0) {
    throw new Error(
      `windows: bundled Git for Windows is missing required files: ${missing.join(", ")}`
    );
  }
}

/** restic's zip unpacks `restic_0.19.1_windows_amd64.exe`, but `tools\bin` is on the PATH and the code runs `restic`. */
const RESTIC_EXE = /^restic_.*\.exe$/;

export async function renameRestic(
  dir: string,
  target = basename(resticBinaryPath("", "win32"))
) {
  const [only, ...rest] = (await readdir(dir)).filter((name) =>
    RESTIC_EXE.test(name)
  );
  if (only === undefined || rest.length > 0) {
    const count = only !== undefined ? rest.length + 1 : 0;
    throw new Error(
      `windows: expected one restic_*.exe in ${dir}, found ${count}`
    );
  }
  await rename(join(dir, only), join(dir, target));
}

/** Stages `llama-server.exe` and its runtime DLLs into `llama/` and its OpenMP license into `licenses/`, dropping unrelated CLI tools. */
export async function stageWindowsLlama(
  app: string,
  unpack: (pin: Pin, dest: string) => Promise<void> = unpackArchive
) {
  const staging = join(app, ".llama-staging");
  const dest = join(app, "llama");
  const licenses = join(app, "licenses");
  await rm(staging, { force: true, recursive: true });
  try {
    await unpack(LLAMA_WINDOWS, staging);
    await mkdir(dest, { recursive: true });
    await mkdir(licenses, { recursive: true });
    const entries = await readdir(staging);
    for (const name of entries) {
      if (isWindowsLlamaRuntimeFile(name)) {
        await copyFile(join(staging, name), join(dest, name));
      } else if (name === "LICENSE-LLVM-OpenMP") {
        await copyFile(join(staging, name), join(licenses, name));
      }
    }
    if (!existsSync(join(dest, "llama-server.exe"))) {
      throw new Error(
        `windows: bundled llama archive is missing llama-server.exe`
      );
    }
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

/** Stages `ffmpeg.exe` and the DLLs it loads from beside it into `tools/bin`, and its licence into `licenses/`. */
export async function stageWindowsFfmpeg(
  app: string,
  unpack: (pin: Pin, dest: string) => Promise<void> = unpackArchive
) {
  const staging = join(app, ".ffmpeg-staging");
  const dest = join(app, "tools", "bin");
  const licenses = join(app, "licenses");
  await rm(staging, { force: true, recursive: true });
  try {
    await unpack(FFMPEG_WINDOWS, staging);
    const [root] = await readdir(staging);
    if (root === undefined) {
      throw new Error("windows: the ffmpeg archive is empty");
    }
    await Promise.all(
      [dest, licenses].map((d) => mkdir(d, { recursive: true }))
    );
    const from = join(staging, root, "bin");
    for (const name of await readdir(from)) {
      if (name === "ffmpeg.exe" || name.endsWith(".dll")) {
        await copyFile(join(from, name), join(dest, name));
      }
    }
    await copyFile(
      join(staging, root, "LICENSE.txt"),
      join(licenses, "ffmpeg-LICENSE.txt")
    );
    if (!existsSync(join(dest, "ffmpeg.exe"))) {
      throw new Error("windows: the ffmpeg archive has no ffmpeg.exe");
    }
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

/** The build only includes the service. Life installs the chosen weights on the PC. */
export async function stageLocalSpeech(app: string, root = ROOT) {
  const project = join(app, "resources", "identity");
  await mkdir(join(project, "fixtures"), { recursive: true });
  const hash = sha256Hasher();
  const runtime = sha256Hasher();
  for (const name of [
    "app.py",
    "audio.py",
    "check.py",
    "dictation.py",
    "models.py",
    "scheduler.py",
    "server.py",
    "state.py",
    "pyproject.toml",
    "uv.lock",
    "fixtures/two-voices.ogg",
  ]) {
    const source = join(root, "apps", "voice-identity", name);
    const bytes = await readFile(source);
    hash.update(bytes);
    if (name === "pyproject.toml" || name === "uv.lock") {
      runtime.update(bytes);
    }
    await copyFile(source, join(project, name));
  }
  await writeFile(
    join(project, "version.json"),
    JSON.stringify({
      build: hash.digest("hex").slice(0, 16),
      runtime: runtime.digest("hex").slice(0, 16),
    })
  );
}

/** `life-screen.exe` and `life-window.exe` beside `life.exe`, from their pinned toolchain and
 * `Cargo.lock` (apps/windows-screen). They build on Windows alone: a package made elsewhere has none, and Life says so. */
async function stageScreen(app: string) {
  const cwd = join(ROOT, "apps", "windows-screen");
  await execOk(["cargo", "build", "--release", "--locked"], {
    cwd,
    timeout: 900_000,
  });
  for (const name of ["life-screen.exe", "life-window.exe"]) {
    await copyFile(join(cwd, "target", "release", name), join(app, name));
  }
  await copyFile(ICON, join(app, "tray.ico"));
}

function ensureWindowsIroh() {
  // Bun skips foreign optional dependencies on a normal Mac install. A bundle
  // without the Windows binding would install but leave phone pairing unusable.
  try {
    Bun.resolveSync(
      "@number0/iroh-win32-x64-msvc",
      dirname(Bun.resolveSync("@number0/iroh", join(ROOT, "apps/server")))
    );
  } catch {
    throw new Error(
      "Install the locked Windows phone link with bun install --frozen-lockfile --ignore-scripts --os=win32 --cpu=x64 before packaging."
    );
  }
}

async function compileLifeExe(version: string) {
  // life.exe: the Mac's helper, for Windows, with its own console, icon and version. The feed it updates from is baked
  // in (nothing sets a variable on his PC): the release's own, of the repo this build ships from.
  // Bun writes the exe's icon and version metadata only when it compiles ON Windows: off Windows the exe has none, and
  // Setup.exe's icon comes from vpk. `--windows-hide-console` is not Windows-host-only, so it always applies.
  const isWindows = process.platform === "win32";
  const repo = process.env.LIFE_RELEASES_REPO;
  const feed =
    repo !== undefined && repo !== ""
      ? `https://github.com/${repo}/releases/latest/download/${FEED_FILE}`
      : undefined;
  await execOk(
    [
      "bun",
      "build",
      ...(isWindows ? NATIVE_COMPILE_FLAGS : COMPILE_FLAGS),
      ...REPORTING_FLAGS,
      join(ROOT, "apps", "server", "src", "agent-service", "life-entry.ts"),
      join(ROOT, "apps", "server", "src", "host", "search", "search-worker.ts"),
      "--outfile",
      join(APP, "life.exe"),
      "--target=bun-windows-x64",
      "--windows-hide-console",
      ...(isWindows
        ? [
            `--windows-icon=${ICON}`,
            "--windows-title=Life",
            // Task Manager names a process by its description: "Life", not Bun's default.
            "--windows-description=Life",
            `--windows-version=${version}.0`,
          ]
        : []),
      "--define",
      `process.env.LIFE_VERSION="${version}"`,
      ...(feed !== undefined
        ? ["--define", `process.env.LIFE_UPDATE_FEED_URL="${feed}"`]
        : []),
    ],
    { timeout: 300_000 }
  );
  if (!isWindows) {
    process.stdout.write(
      "windows: built off Windows, so this life.exe gets no icon or version metadata (Setup.exe's icon comes from vpk), no life-screen.exe, no PDF reader and no messaging server: a phone can't see this computer's screen and no messaging network can be added\n"
    );
  }
  if (feed === undefined) {
    process.stdout.write(
      "windows: no LIFE_RELEASES_REPO, so this life.exe checks no updates\n"
    );
  }
}

async function packReleases(
  version: string,
  shape: string,
  noPortable = false
) {
  if (!existsSync(VPK)) {
    throw new Error(
      `windows: vpk is not installed: dotnet tool install -g vpk (looked in ${VPK})`
    );
  }
  await execOk(
    [
      VPK,
      ...vpkArgs({
        icon: ICON,
        noPortable,
        outDir: RELEASES,
        packDir: APP,
        platform: process.platform,
        version,
      }),
    ],
    { timeout: 900_000 }
  );
  const feedFile = join(RELEASES, FEED_FILE);
  await writeFile(
    feedFile,
    windowsFeedWith(await readFile(feedFile, "utf-8"), version, {
      RollbackShape: shape,
    })
  );
  process.stdout.write(
    `windows: ${RELEASES} (Setup.exe, the full package, ${FEED_FILE})\n`
  );
}

async function resolveNupkg(fromNupkg: string): Promise<string> {
  if (fromNupkg.endsWith(".nupkg")) {
    return fromNupkg;
  }
  const matches = (await readdir(fromNupkg)).filter((name) =>
    name.endsWith("-full.nupkg")
  );
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error(
      `windows: expected one *-full.nupkg in ${fromNupkg}, found ${matches.length}`
    );
  }
  return join(fromNupkg, matches[0]);
}

/** Repacks an existing `-full.nupkg` for a new version (e.g. N+1 update checks): swaps in a freshly compiled `life.exe` and current rollback shape without rebuilding unchanged tools, bridges, Synapse or Rust helpers. */
async function repackFromNupkg(version: string, fromNupkg: string) {
  ensureWindowsIroh();
  const nupkg = await resolveNupkg(fromNupkg);
  await rm(OUT, { force: true, recursive: true });
  await mkdir(APP, { recursive: true });
  const listing = await execOk([TAR, "-tf", nupkg], { timeout: 300_000 });
  const prefix = nupkgAppPrefix(listing);
  await execOk(
    [TAR, "-xf", nupkg, "-C", APP, "--strip-components", "2", prefix],
    { timeout: 300_000 }
  );
  await rm(join(APP, "sq.version"), { force: true });
  await compileLifeExe(version);
  await Promise.all([
    copyReleaseNotes(join(APP, "resources")),
    process.platform === "win32"
      ? copyFile(process.execPath, join(APP, "bun.exe"))
      : Promise.resolve(),
    copyFile(
      join(
        ROOT,
        "apps",
        "server",
        "src",
        "agent-service",
        "runtimes",
        "send-guard-bunfig.toml"
      ),
      join(
        APP,
        "resources",
        "apps",
        "server",
        "src",
        "agent-service",
        "runtimes",
        "send-guard-bunfig.toml"
      )
    ),
  ]);
  const shape = writeRollbackShape(join(APP, "resources"));
  await packReleases(version, shape, true);
}

async function build(version: string) {
  ensureWindowsIroh();
  await rm(OUT, { force: true, recursive: true });
  await mkdir(APP, { recursive: true });

  const isWindows = process.platform === "win32";
  await compileLifeExe(version);

  // The files it reads, its pinned tools and voice's server, all beside the exe (`core/paths.ts` puts `tools\bin` first
  // on the PATH its children inherit). Independent stages run concurrently.
  const resources = join(APP, "resources");
  const resticDest = resticBinaryPath(APP, "win32");
  const bin = dirname(resticDest);
  const gitDir = join(APP, "tools", "git");

  const [shape] = await Promise.all([
    (async () => {
      await buildResources(resources);
      const nextShape = writeRollbackShape(resources);
      await Promise.all([
        copyReleaseNotes(resources),
        copyGoogleClient(resources),
        copyTelegramApp(resources),
        copyFile(
          join(
            ROOT,
            "apps",
            "voice-server",
            "scripts",
            "retrain-wake-model.py"
          ),
          join(resources, "retrain-wake-model.py")
        ),
        copyFile(
          join(ROOT, "apps", "voice-server", "assets", "lk_ship_std.onnx"),
          join(resources, "lk_ship_std.onnx")
        ),
        process.env.LIFE_WINDOWS_LOCAL_SPEECH === "1"
          ? stageLocalSpeech(APP)
          : Promise.resolve(),
      ]);
      return nextShape;
    })(),
    (async () => {
      await mkdir(join(APP, "licenses"), { recursive: true });
      await Promise.all([
        copyFile(
          join(ROOT, "licenses", "Apache-2.0.txt"),
          join(APP, "licenses", "Apache-2.0.txt")
        ),
        copyFile(join(ROOT, "NOTICE"), join(APP, "licenses", "NOTICE")),
      ]);
    })(),
    copyWindowsT3(process.env.LIFE_WINDOWS_T3_BUNDLE, join(APP, "t3")),
    (async () => {
      await unpackArchive(RESTIC_WINDOWS, bin);
      await renameRestic(bin, basename(resticDest));
      await unpackArchive(GOG_WINDOWS, bin);
    })(),
    stageWindowsLlama(APP),
    stageWindowsFfmpeg(APP),
    stageChromeForTestingWindows(join(resources, "browser"), unpackArchive),
    (async () => {
      await unpackArchive(GIT_WINDOWS, gitDir, EXCLUDED_BUNDLED_GIT_TAR_PATHS);
      await pruneAndVerifyBundledGit(gitDir);
    })(),
    stageWindowsImageMagick(APP, unpackArchive),
    // It installs the messaging server, and local speech where that is packaged, and brings what builds the PDF reader.
    (async () => {
      const uv = await cachedDownload(UV_WINDOWS, CACHE);
      await execOk([TAR, "-xf", uv, "-C", APP, "uv.exe"], { timeout: 300_000 });
      if (isWindows) {
        await stageWindowsPoppler(APP, BUILT_PDF_TOOLS, {
          downloads: CACHE,
          tar: TAR,
          uv: join(APP, "uv.exe"),
        });
      }
    })(),
    ...(isWindows
      ? [
          copyFile(process.execPath, join(APP, "bun.exe")),
          stageScreen(APP),
          stageWindowsSynapse(APP, TAR),
          stageWindowsBridges(APP, join(OUT, "bridge-tools"), unpackArchive),
        ]
      : []),
    buildServer(join(resources, "voice-server")),
  ]);

  if (isWindows) {
    await checkConverts(join(bin, "ffmpeg.exe"));
    await checkPicturesAndPdfs(
      bin,
      join(APP, "tools", "ImageMagick", "magick.exe")
    );
    await provePageLoads({
      executablePath: join(resources, "browser", "chrome.exe"),
      // Its files were checked against their pinned digests as they were staged.
      verify: () => Promise.resolve(),
    });
  }
  if ((process.env.LIFE_WINDOWS_T3_BUNDLE ?? "") !== "") {
    const dir = join(APP, "t3");
    await stageProjectTools(dir, true);
    if (isWindows) {
      await smokeProjectTools(dir, join(APP, "bun.exe"));
    }
  }
  await packReleases(version, shape);
}

if (import.meta.main) {
  const {
    positionals: [version = process.env.LIFE_VERSION ?? DEFAULT_VERSION],
    values,
  } = parseScriptArgs({
    allowPositionals: true,
    options: { "from-nupkg": { type: "string" } },
    usage:
      "Usage: bun scripts/packaging/windows.ts [version] [--from-nupkg <nupkg-or-releases-dir>]",
  });
  await (values["from-nupkg"] !== undefined && values["from-nupkg"] !== ""
    ? repackFromNupkg(version, values["from-nupkg"])
    : build(version));
}
