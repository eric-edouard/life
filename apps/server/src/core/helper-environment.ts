import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, platform as osPlatform, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep, win32 } from "node:path";
import { isMainThread } from "node:worker_threads";

// A temp folder that exists, before anything here makes one: a TMPDIR inherited from the process that started the app
// may be gone (1 Dec 2026: the night lost to `ENOENT mkdtemp`); the system's own then.
if (!existsSync(tmpdir())) {
  delete process.env.TMPDIR;
}

const PLATFORM = osPlatform();
const MAC_FIRST_USER_UID = 501;
const USER_PORT_STRIDE = 100;
const MAX_USER_PORT_SLOTS = 50;
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/u;
const TEST = process.env.NODE_ENV === "test" || TEST_FILE.test(Bun.main);

/**
 * Deterministic loopback port offset for multi-user Macs (e.g. two Lives on one Mac mini):
 * primary macOS user (UID 501) and Windows get 0; each additional macOS user (UID 502+) gets +100
 * so gateway, voice, identity, embedder, Synapse, and bridge appservice ports never collide.
 */
export function userPortOffset(uid: number | undefined, mac: boolean): number {
  if (!mac || uid === undefined || uid <= MAC_FIRST_USER_UID) {
    return 0;
  }
  const slot = Math.min(uid - MAC_FIRST_USER_UID, MAX_USER_PORT_SLOTS);
  return slot * USER_PORT_STRIDE;
}

export const USER_PORT_OFFSET = TEST
  ? 0
  : userPortOffset(process.getuid?.(), PLATFORM === "darwin");

/** Bun's embedded files' own root: `/$bunfs` on the Mac, a `B:\~BUN` drive on Windows. */
const EMBEDDED = /^(?:\/\$bunfs|[A-Za-z]:[\\/]~BUN)/i;
/** Whether this process is the app's compiled helper (its code in Bun's embedded files), not a checkout's bun. */
export const IS_COMPILED_HELPER = EMBEDDED.test(import.meta.dir);
/** App-local data/state/tools: Local AppData on Windows, Application Support on macOS, never synced across machines. */
export const appMachineDir = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
) =>
  platform === "win32"
    ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Life")
    : join(home, "Library", "Application Support", "Life");

const realOrSelf = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    if (parent === p) {
      return p;
    }
    const base = p.slice(parent.length).replace(/^[\\/]+/, "");
    return join(realOrSelf(parent), base);
  }
};

const isRunningFromGitCheckout = (): boolean => {
  if (IS_COMPILED_HELPER) {
    return false;
  }
  let dir = import.meta.dir;
  for (let i = 0; i < 8; i += 1) {
    if (existsSync(join(dir, ".git"))) {
      return true;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return false;
};

/**
 * Pure checkout-isolation guard usable by voice-server and worker bundles without importing `paths.ts`/`OWNER_DATA_DIR`:
 * returns true iff this process runs from a git checkout and `target` resolves inside Life.app's machine directory.
 */
export function isCheckoutInAppMachineDir(target: string): boolean {
  if (!isRunningFromGitCheckout()) {
    return false;
  }
  const roots = [realOrSelf(appMachineDir(PLATFORM, process.env, homedir()))];
  const testStateDir = TEST ? process.env.LIFE_STATE_DIR : undefined;
  if (testStateDir !== undefined && testStateDir.length > 0) {
    roots.push(
      realOrSelf(appMachineDir(PLATFORM, {}, join(testStateDir, "home")))
    );
  }
  const resolvedTarget = realOrSelf(target);
  const resolvedParent = realOrSelf(dirname(target));
  const isInside = (root: string, candidate: string): boolean => {
    const r = relative(root, candidate);
    return !(r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r));
  };
  return roots.some(
    (root) => isInside(root, resolvedTarget) || isInside(root, resolvedParent)
  );
}

/** The restarted Windows child already has its bundled tools first. */
export const isToolsFirstOnPath = (
  path: string | undefined,
  toolsDir: string
) => path?.split(";")[0]?.toLowerCase() === toolsDir.toLowerCase();

/** Candidate Git Bash paths bundled beside `life.exe`, wrapper first so `usr\bin` is prepared on launch. */
export const windowsBundledGitBashCandidatesOf = (appDir: string): string[] => [
  win32.join(appDir, "tools", "git", "bin", "bash.exe"),
  win32.join(appDir, "tools", "git", "usr", "bin", "bash.exe"),
];

/** Resolves Life's bundled Git Bash executable beside `appDir`, or undefined when not bundled. Pure. */
export const windowsBundledGitBashOf = (
  appDir: string,
  exists: (file: string) => boolean = existsSync
): string | undefined =>
  windowsBundledGitBashCandidatesOf(appDir).find((candidate) =>
    exists(candidate)
  );

/**
 * `CLAUDE_CODE_GIT_BASH_PATH` for Life's managed Windows child environment: preserves an existing valid path,
 * otherwise uses Life's bundled `bash.exe` without touching global user environment variables. Pure.
 */
export const windowsGitBashEnvValueOf = (
  current: string | undefined,
  appDir: string,
  exists: (file: string) => boolean = existsSync
): string | undefined => {
  const trimmed = current?.trim();
  if (trimmed !== undefined && trimmed.length > 0 && exists(trimmed)) {
    return trimmed;
  }
  return windowsBundledGitBashOf(appDir, exists);
};

/**
 * Builds the bundled Windows `PATH`: `tools\bin` and `tools\git\cmd` first, followed by the existing PATH, with
 * `tools\git\usr\bin` appended at the end so MSYS2 utilities like `cygpath.exe` resolve without shadowing Windows'
 * `System32\find.exe` or `System32\sort.exe`. Pure.
 */
export const windowsBundledPathOf = (
  appDir: string,
  startingPath: string | undefined
): string => {
  const tools = win32.join(appDir, "tools", "bin");
  const gitCmd = win32.join(appDir, "tools", "git", "cmd");
  const gitUsrBin = win32.join(appDir, "tools", "git", "usr", "bin");
  const base = [tools, gitCmd, startingPath].filter(Boolean).join(";");
  const parts = base.split(";").filter(Boolean);
  return parts.some((entry) => entry.toLowerCase() === gitUsrBin.toLowerCase())
    ? base
    : [...parts, gitUsrBin].join(";");
};
/**
 * A bare Windows helper sets its resource/data/state paths and bundled tools, then restarts once: Bun resolves bare
 * programs against its initial PATH. The child inherits the corrected PATH, so it runs without another restart.
 * Compiled Bun's argv[1] is the embedded entry; the user's arguments follow it.
 */
// The main thread only: a worker (the search pool's) shares its process's environment, set already, and must never
// start the exe again and exit (on Windows that ended every search worker at its start, exit 0).
if (IS_COMPILED_HELPER && PLATFORM === "win32" && isMainThread) {
  const exe = dirname(process.execPath);
  const tools = join(exe, "tools", "bin");
  const app = appMachineDir(PLATFORM, process.env, homedir());
  process.env.LIFE_CODE_DIR ??= join(exe, "resources");
  process.env.LIFE_OWNER_DATA_DIR ??= join(app, "data");
  process.env.LIFE_STATE_DIR ??= join(app, "state");
  const server = join(exe, "t3");
  if (
    existsSync(join(server, "bin", "node.exe")) &&
    existsSync(join(server, "dist", "bin.mjs"))
  ) {
    process.env.LIFE_EMBEDDED_T3_DIR = server;
  } else {
    delete process.env.LIFE_EMBEDDED_T3_DIR;
  }
  const gitBash = windowsGitBashEnvValueOf(
    process.env.CLAUDE_CODE_GIT_BASH_PATH,
    exe
  );
  if (gitBash !== undefined && gitBash.length > 0) {
    process.env.CLAUDE_CODE_GIT_BASH_PATH = gitBash;
  }
  const startingPath = process.env.PATH;
  process.env.PATH = windowsBundledPathOf(exe, startingPath);
  if (!isToolsFirstOnPath(startingPath, tools)) {
    // The exe re-running itself, not a model call.
    const self = process.execPath;
    const child = Bun.spawnSync([self, ...process.argv.slice(2)], {
      env: process.env,
      stdio: ["inherit", "inherit", "inherit"],
      windowsHide: true,
    });
    process.exit(child.exitCode ?? 1);
  }
}
/**
 * The commands the Mac's packaged helper runs by hand, on the app's own folders: they need no secret an older Life left
 * in the Keychain, which only the app hands over. Any other stops below.
 */
export const isHandCommand = ([command]: readonly string[]) =>
  command === "browser" ||
  command === "events" ||
  command === "pair" ||
  command === "visual";
/**
 * Whether Life.app is copying its folder to an encrypted volume (`conversion.json`, `StorageConversion`), past the step
 * where it only makes one. A command run by hand must then open nothing there: the copy would count as changed.
 */
export const isStorageConverting = (appDir: string): boolean => {
  try {
    const journal: unknown = JSON.parse(
      readFileSync(join(`${appDir} Storage`, "conversion.json"), "utf-8")
    );
    return (
      typeof journal === "object" &&
      journal !== null &&
      "step" in journal &&
      typeof journal.step === "number" &&
      journal.step > 0
    );
  } catch {
    return false;
  }
};
if (
  (process.env.LIFE_CODE_DIR ?? "").length === 0 &&
  IS_COMPILED_HELPER &&
  isMainThread &&
  PLATFORM === "darwin" &&
  isHandCommand(process.argv.slice(2))
) {
  const app = appMachineDir(PLATFORM, process.env, homedir());
  if (isStorageConverting(app)) {
    process.stderr.write(
      "Life is encrypting its files. Try again in a few minutes.\n"
    );
    process.exit(1);
  }
  // As `Helper.swift` sets them; the path may be a link the owner made to the helper.
  process.env.LIFE_CODE_DIR = join(
    dirname(realpathSync(process.execPath)),
    "..",
    "Resources",
    "life"
  );
  process.env.LIFE_OWNER_DATA_DIR = join(app, "data");
  process.env.LIFE_STATE_DIR = join(app, "state");
}
if ((process.env.LIFE_CODE_DIR ?? "").length === 0 && IS_COMPILED_HELPER) {
  throw new Error(
    "By hand, Life.app's helper runs only `browser`, `events`, `pair` and `visual`; for the rest, use `bun life` in a checkout"
  );
}
