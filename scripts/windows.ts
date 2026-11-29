import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import {
  download,
  GOG_WINDOWS,
  MIN_GIT_WINDOWS,
  type Pin,
  RESTIC_WINDOWS,
} from "@life/server/src/core/pinned";
import { codexPath } from "@life/server/src/core/platform";
import { execOk } from "@life/server/src/core/proc";
import { buildHost } from "../apps/lifelog/apps/server/scripts/build-host";
import { buildResources } from "./helper";

// The Windows package, built from the Mac or Linux (packaging bundle W): `life.exe` (the supervisor, the helper commands
// and the desk in one Bun binary), the resources it reads beside it, its tools (`tools\bin`, MinGit's `tools\git\cmd`) and
// voice's server, packed by Velopack's `vpk` into `dist/windows/releases`: Setup.exe, the full package and the feed
// `life.exe` updates from. Usage: `bun scripts/windows.ts [version]` (default `LIFE_VERSION`, else 0.1.0).
// The orchestrator runs it; `vpk` comes from `dotnet tool install -g vpk`.

const ROOT = join(import.meta.dir, "..");
const OUT = join(ROOT, "dist", "windows");
const APP = join(OUT, "app");
const RELEASES = join(OUT, "releases");
/** Life's own icon on Windows: the L the tray shows (`host/windows/tray.ico`). */
const ICON = join(ROOT, "apps", "server", "src", "host", "windows", "tray.ico");
/** Velopack's package id: never `Life`, whose uninstall deletes `%LOCALAPPDATA%\Life`, which holds his data. */
const PACK_ID = "LifeApp";
/** Velopack's tool, from its dotnet tool install. */
const VPK = join(homedir(), ".dotnet", "tools", "vpk");

/** `vpk pack`'s arguments: `packDir` as the app `outDir` holds the installer and the feed of (channel `win`). */
export function vpkArgs({
  icon,
  outDir,
  packDir,
  version,
}: {
  icon: string;
  outDir: string;
  packDir: string;
  version: string;
}) {
  return [
    "pack",
    "--packId",
    PACK_ID,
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

/** `pin`'s zip, checked against its sha256, unpacked into `dest` (`unzip`, which both the Mac and the Linux runner have). */
async function unzip(pin: Pin, dest: string) {
  await mkdir(dest, { recursive: true });
  const zip = await download(pin, join(CACHE, basename(pin.url)));
  await execOk(["unzip", "-o", "-q", zip, "-d", dest], { timeout: 300_000 });
}

async function build(version: string) {
  await rm(OUT, { force: true, recursive: true });
  await mkdir(APP, { recursive: true });

  // life.exe: the Mac's helper, for Windows, with its own console, icon and version. The feed it updates from is baked
  // in (nothing sets a variable on his PC): the release's own, of the repo this build ships from.
  const repo = process.env.LIFE_RELEASES_REPO;
  const feed = repo
    ? `https://github.com/${repo}/releases/latest/download/releases.win.json`
    : undefined;
  await execOk(
    [
      "bun",
      "build",
      "--compile",
      "--minify",
      join(ROOT, "apps", "server", "src", "desk", "life-entry.ts"),
      "--outfile",
      join(APP, "life.exe"),
      "--target=bun-windows-x64",
      "--windows-hide-console",
      `--windows-icon=${ICON}`,
      "--windows-title=Life",
      `--windows-version=${version}.0`,
      "--define",
      `process.env.LIFE_VERSION="${version}"`,
      ...(feed
        ? ["--define", `process.env.LIFE_UPDATE_FEED_URL="${feed}"`]
        : []),
    ],
    { timeout: 300_000 }
  );
  if (!feed) {
    console.log(
      "windows: no LIFE_RELEASES_REPO, so this life.exe checks no updates"
    );
  }

  // The files it reads, its pinned tools and voice's server, all beside the exe (`core/paths.ts` puts `tools\bin` first
  // on the PATH its children inherit).
  const codex = codexPath("win32", "x64");
  await buildResources(join(APP, "resources"), codex);
  const tools = join(APP, "tools");
  await unzip(RESTIC_WINDOWS, join(tools, "bin"));
  await unzip(GOG_WINDOWS, join(tools, "bin"));
  await unzip(MIN_GIT_WINDOWS, join(tools, "git"));
  await buildHost(APP, "bun-windows-x64");

  if (!existsSync(VPK)) {
    throw new Error(
      `windows: vpk is not installed: dotnet tool install -g vpk (looked in ${VPK})`
    );
  }
  await execOk(
    [VPK, ...vpkArgs({ icon: ICON, outDir: RELEASES, packDir: APP, version })],
    { timeout: 900_000 }
  );
  console.log(
    `windows: ${RELEASES} (Setup.exe, the full package, releases.win.json)`
  );
}

if (import.meta.main) {
  await build(process.argv[2] ?? process.env.LIFE_VERSION ?? "0.1.0");
}
