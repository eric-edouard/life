import { existsSync } from "node:fs";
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
  GOG_WINDOWS,
  MIN_GIT_WINDOWS,
  RESTIC_WINDOWS,
} from "@life/server/src/core/pinned";
import { resticBinaryPath, WINDOWS } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";
import {
  DEFAULT_VERSION,
  FEED_FILE,
  PACKAGE_ID,
} from "@life/server/src/host/windows/update";

import { buildServer } from "../../apps/voice-server/scripts/build-server";
import { parseScriptArgs } from "../shared/script-cli";
import { copyGoogleClient } from "./google-client";
import { buildResources, COMPILE_FLAGS } from "./helper";
import { REPORTING_FLAGS } from "./reporting-flags";
import { writeRollbackShape } from "./rollback-shape";
import { windowsFeedWith } from "./windows-feed";
import { copyWindowsT3 } from "./windows-t3";
import UV_WINDOWS from "./windows-uv.json" with { type: "json" };

// The Windows package, built from the Mac or Linux (packaging bundle W): `life.exe` (the supervisor, the helper commands
// and the agent service in one Bun binary), the resources it reads beside it, its tools (`tools\bin`, MinGit's `tools\git\cmd`) and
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
  outDir,
  packDir,
  platform,
  version,
}: {
  icon: string;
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
    "--shortcuts",
    "StartMenuRoot",
  ];
}

/** The zips' downloads, kept between builds. */
const CACHE = join(OUT, "downloads");

/** The tar that reads zip: Windows' own (bsdtar) by full path, since Git's GNU tar on a runner's PATH reads `D:\…` as a
 * remote host; the system's elsewhere. */
const TAR = WINDOWS
  ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
  : "tar";

/** `pin`'s zip, checked against its sha256, unpacked into `dest` (`TAR`, which reads zip on the Mac, Linux and Windows). */
async function unzip(pin: Pin, dest: string) {
  await mkdir(dest, { recursive: true });
  const zip = await cachedDownload(pin, CACHE);
  await execOk([TAR, "-xf", zip, "-C", dest], { timeout: 300_000 });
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
  if (!only || rest.length > 0) {
    const count = only ? rest.length + 1 : 0;
    throw new Error(
      `windows: expected one restic_*.exe in ${dir}, found ${count}`
    );
  }
  await rename(join(dir, only), join(dir, target));
}

/** The build only includes the service. Life installs the chosen weights on the PC. */
export async function stageLocalSpeech(app: string, root = ROOT) {
  const project = join(app, "resources", "identity");
  await mkdir(join(project, "fixtures"), { recursive: true });
  const hash = sha256Hasher();
  const runtime = sha256Hasher();
  for (const name of [
    "app.py",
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

// Ship the exact source and licenses beside the GPL-linked helper. Build
// from that tree so a missing dependency breaks packaging immediately.
export async function stageWhatsApp(app: string) {
  const cwd = join(ROOT, "apps", "whatsapp-link");
  const source = join(app, "whatsapp-link-source");
  const env = {
    ...process.env,
    CGO_ENABLED: "0",
    GOARCH: "amd64",
    GOOS: "windows",
    GOTOOLCHAIN: "auto",
    GOWORK: "off",
  };
  await mkdir(source);
  for (const name of [
    "go.mod",
    "go.sum",
    "main.go",
    "main_test.go",
    "README.md",
  ]) {
    await copyFile(join(cwd, name), join(source, name));
  }
  await copyFile(join(ROOT, "LICENSE"), join(source, "LICENSE"));
  const goRoot = (await execOk(["go", "env", "GOROOT"], { cwd, env })).trim();
  await copyFile(join(goRoot, "LICENSE"), join(source, "LICENSE-Go"));
  await execOk(["go", "mod", "vendor", "-o", join(source, "vendor")], {
    cwd,
    env,
    timeout: 600_000,
  });
  await execOk(
    [
      "go",
      "build",
      "-mod=vendor",
      "-trimpath",
      "-buildvcs=false",
      "-o",
      join(app, "whatsapp-link.exe"),
      ".",
    ],
    { cwd: source, env, timeout: 600_000 }
  );
  await execOk(
    [TAR, "-czf", "whatsapp-link-source.tar.gz", "whatsapp-link-source"],
    { cwd: app, timeout: 300_000 }
  );
  await rm(source, { force: true, recursive: true });
}

async function build(version: string) {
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
  await rm(OUT, { force: true, recursive: true });
  await mkdir(APP, { recursive: true });

  // life.exe: the Mac's helper, for Windows, with its own console, icon and version. The feed it updates from is baked
  // in (nothing sets a variable on his PC): the release's own, of the repo this build ships from.
  // Bun writes the exe's icon and version metadata only when it compiles ON Windows: off Windows the exe has none, and
  // Setup.exe's icon comes from vpk. `--windows-hide-console` is not Windows-host-only, so it always applies.
  const isWindows = process.platform === "win32";
  const repo = process.env.LIFE_RELEASES_REPO;
  const feed = repo
    ? `https://github.com/${repo}/releases/latest/download/${FEED_FILE}`
    : undefined;
  await execOk(
    [
      "bun",
      "build",
      ...COMPILE_FLAGS,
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
      ...(feed
        ? ["--define", `process.env.LIFE_UPDATE_FEED_URL="${feed}"`]
        : []),
    ],
    { timeout: 300_000 }
  );
  if (!isWindows) {
    console.log(
      "windows: built off Windows, so this life.exe gets no icon or version metadata (Setup.exe's icon comes from vpk)"
    );
  }
  if (!feed) {
    console.log(
      "windows: no LIFE_RELEASES_REPO, so this life.exe checks no updates"
    );
  }

  // The files it reads, its pinned tools and voice's server, all beside the exe (`core/paths.ts` puts `tools\bin` first
  // on the PATH its children inherit).
  await buildResources(join(APP, "resources"));
  const shape = writeRollbackShape(join(APP, "resources"));
  await copyGoogleClient(join(APP, "resources"));
  await copyFile(
    join(ROOT, "scripts", "voice", "retrain-wake-model.py"),
    join(APP, "resources", "retrain-wake-model.py")
  );
  await copyFile(
    join(ROOT, "apps", "voice-server", "assets", "lk_ship_std.onnx"),
    join(APP, "resources", "lk_ship_std.onnx")
  );
  await mkdir(join(APP, "licenses"), { recursive: true });
  await copyFile(
    join(ROOT, "licenses", "Apache-2.0.txt"),
    join(APP, "licenses", "Apache-2.0.txt")
  );
  await copyWindowsT3(process.env.LIFE_WINDOWS_T3_BUNDLE, join(APP, "t3"));
  const resticDest = resticBinaryPath(APP, "win32");
  const bin = dirname(resticDest);
  const tools = join(APP, "tools");
  await unzip(RESTIC_WINDOWS, bin);
  await renameRestic(bin, basename(resticDest));
  await unzip(GOG_WINDOWS, bin);
  await unzip(MIN_GIT_WINDOWS, join(tools, "git"));
  if (process.env.LIFE_WINDOWS_LOCAL_SPEECH === "1") {
    await stageLocalSpeech(APP);
    const uv = await cachedDownload(UV_WINDOWS, CACHE);
    await execOk([TAR, "-xf", uv, "-C", APP, "uv.exe"], { timeout: 300_000 });
  }
  await stageWhatsApp(APP);
  await buildServer(join(APP, "resources", "voice-server"));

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
  console.log(
    `windows: ${RELEASES} (Setup.exe, the full package, ${FEED_FILE})`
  );
}

if (import.meta.main) {
  const {
    positionals: [version = process.env.LIFE_VERSION ?? DEFAULT_VERSION],
  } = parseScriptArgs({
    allowPositionals: true,
    usage: "Usage: bun scripts/packaging/windows.ts [version]",
  });
  await build(version);
}
