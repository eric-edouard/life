import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { HOUR, MIN } from "../../core/clock";
import { sha256Of } from "../../core/hash";
import { settings } from "../../core/settings";

// Velopack's updates, without its SDK: the installed app reads the release's feed (`releases.win.json`), downloads the
// package the newest Full asset names into Velopack's own `packages`, checks its sha256 and size, and hands it to
// `Update.exe`, which waits for the supervisor to exit and starts the new `life.exe` (the Mac's Sparkle, in Life.app).

/** Velopack's package id: never `Life`, whose uninstall deletes `%LOCALAPPDATA%\Life`, which holds his data. */
export const PACKAGE_ID = "LifeApp";
/** The feed's name in the release (`scripts/packaging/windows.ts` packs it there). */
export const FEED_FILE = "releases.win.json";

/** One asset of the feed, Velopack's own shape: a Full package, or a Delta against one already on this PC. */
export interface FeedAsset {
  FileName: string;
  PackageId: string;
  SHA256: string;
  Size: number;
  Type: string;
  Version: string;
}

/** Whether `a` is a higher version than `b`, part by part: Velopack's feed carries no prerelease. */
export function isNewerVersion(a: string, b: string) {
  const parts = (v: string) =>
    v.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [theirs, ours] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(theirs.length, ours.length); i += 1) {
    if ((theirs[i] ?? 0) !== (ours[i] ?? 0)) {
      return (theirs[i] ?? 0) > (ours[i] ?? 0);
    }
  }
  return false;
}

/** The newest Full package of `assets` above `current`, or none: a Delta needs the package it patches already here. */
export const newestUpdateOf = (current: string, assets: FeedAsset[]) =>
  assets
    .filter((a) => a.Type === "Full" && isNewerVersion(a.Version, current))
    .reduce<FeedAsset | undefined>(
      (best, a) =>
        best && !isNewerVersion(a.Version, best.Version) ? best : a,
      undefined
    );

/**
 * Where the feed is: `LIFE_UPDATE_FEED`, a local folder holding the feed and its packages (tests, `docs/operations.md`),
 * else `LIFE_UPDATE_FEED_URL`, the release's own, which `scripts/packaging/windows.ts` bakes into the exe (nothing sets it on his PC).
 */
export const updateFeed = () =>
  process.env.LIFE_UPDATE_FEED ?? process.env.LIFE_UPDATE_FEED_URL;

/** A file of the feed's own folder: a local folder as a path, the release as the address beside its feed. */
const inFeed = (source: string, name: string) =>
  source.includes("://") ? new URL(name, source).href : join(source, name);

/** The feed's assets, read from that folder or over the network. */
export async function readFeed(source: string) {
  const at = inFeed(source, FEED_FILE);
  const text = at.includes("://")
    ? await (await fetch(at)).text()
    : await readFile(at, "utf8");
  return ((JSON.parse(text) as { Assets?: FeedAsset[] }).Assets ?? []).filter(
    (a) => a.PackageId === PACKAGE_ID
  );
}

/**
 * `asset`'s package into `packages` (Velopack's own folder), copied from the feed's folder or downloaded beside it, its
 * sha256 and size checked: a file that is not the one the feed names is removed and refused, never installed.
 */
export async function downloadUpdate(
  asset: FeedAsset,
  source: string,
  packages: string
): Promise<string> {
  const file = join(packages, asset.FileName);
  const from = inFeed(source, asset.FileName);
  await mkdir(packages, { recursive: true });
  if (from.includes("://")) {
    const res = await fetch(from);
    if (!res.ok) {
      throw new Error(`${from}: ${res.status}`);
    }
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
  } else {
    await copyFile(from, file);
  }
  const { size } = statSync(file);
  const sum = await sha256Of(file);
  if (size !== asset.Size || sum !== asset.SHA256.toLowerCase()) {
    await rm(file, { force: true });
    throw new Error(
      `${asset.FileName} is not the file the feed names (${size} bytes, ${sum})`
    );
  }
  return file;
}

/**
 * Where Velopack installed Life (`%LOCALAPPDATA%\LifeApp`), or none when it did not install it: its `Update.exe` sits two
 * folders above the exe (`current\life.exe`). A checkout or a copied exe is updated by hand, never by this.
 */
export const velopackRoot = (exe = process.execPath) => {
  const root = dirname(dirname(exe));
  return existsSync(join(root, "Update.exe")) ? root : undefined;
};

/**
 * `Update.exe` applies `file` once this process is gone: detached, waiting on this pid, and it starts the new `life.exe`
 * itself. The supervisor stops its children and exits right after (`supervise.ts`).
 */
export function applyUpdate(packageFile: string, root: string) {
  Bun.spawn(
    [
      join(root, "Update.exe"),
      "apply",
      "--waitPid",
      String(process.pid),
      "--package",
      packageFile,
    ],
    {
      detached: true,
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
      windowsHide: true,
    }
  ).unref();
}

/** The version Life reports when the build names none (`LIFE_VERSION`): one place, for the update's look and the build. */
export const DEFAULT_VERSION = "0.1.0";

/** What the update loop does to this PC: a test gives its own, so a tick installs nothing and reaches no feed. */
export interface UpdateMachine {
  /** Applies the package once the supervisor quits; false where Velopack did not install Life, so it is kept. */
  apply: (file: string) => boolean;
  /** The newest package downloaded, or none: no feed, no network, `updateChecks` off, or Velopack did not install Life. */
  look: () => Promise<string | undefined>;
}

/** The newest release's Full package, downloaded and checked, or none: a look that failed changes nothing. */
const lookForUpdate = async (): Promise<string | undefined> => {
  let file: string | undefined;
  try {
    const root = velopackRoot();
    const source = updateFeed();
    if (!(root && source) || settings().updateChecks === false) {
      return file;
    }
    const asset = newestUpdateOf(
      process.env.LIFE_VERSION ?? DEFAULT_VERSION,
      await readFeed(source)
    );
    if (asset) {
      file = await downloadUpdate(asset, source, join(root, "packages"));
    }
  } catch {
    // No feed, no network, or a package that is not the one the feed names: nothing is installed.
  }
  return file;
};

/** `lookForUpdate`'s package handed to `Update.exe`, where Velopack installed Life. */
const applyToVelopack = (file: string) => {
  const root = velopackRoot();
  if (!root) {
    return false;
  }
  applyUpdate(file, root);
  return true;
};

/** How often the supervisor looks for a Velopack update: six hours. */
const UPDATE_MINUTES = (6 * HOUR) / MIN;

/**
 * The update loop: at start and every six hours the newest release's Full package, downloaded and checked, then applied
 * at the first minute an update may land (`isIdle`: setup done, no nightly running), the supervisor stopping (`quit`) for
 * `Update.exe` to start the new exe.
 */
export function updateLoopOf(
  { isIdle, quit }: { isIdle: () => boolean; quit: () => void },
  machine: UpdateMachine = { apply: applyToVelopack, look: lookForUpdate }
) {
  let pending: string | undefined;
  let minutes = 0;
  /** The six-hourly look: one package at a time, kept until it lands. */
  const look = async () => {
    pending ??= await machine.look();
  };
  /** The supervisor's minute: the six-hourly look, and the pending package applied once an update may land. */
  const tick = () => {
    minutes += 1;
    if (minutes % UPDATE_MINUTES === 0) {
      look();
    }
    if (!(pending && isIdle() && machine.apply(pending))) {
      return;
    }
    pending = undefined;
    quit();
  };
  return { look, tick };
}
