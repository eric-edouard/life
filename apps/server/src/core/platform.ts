import { dlopen, FFIType } from "bun:ffi";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

import { clock } from "./clock";
import { cmdBehindOtherWork, runThreadAheadOfOtherWork } from "./cpu-priority";
import { appMachineDir } from "./helper-environment";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  real,
  TEST,
} from "./paths";

// The differences between the systems Life runs on (macOS, Windows) that it handles so far, in one place, so a new
// system is one more case here rather than a branch in every module (the rest are listed in
// docs/plans/2026-10-22-platforms.md). Linux is not a target. Sources that exist only on the Mac say so in their
// descriptor (`macOnly`); their stores' paths stay with their readers.

export const WINDOWS = process.platform === "win32";
export const isMac = process.platform === "darwin";
/** A refused send can open this pane on the current Mac. A moved card cannot open it on another platform. */
export const automationPermissionStep = isMac
  ? "permission:automation"
  : undefined;

export { USER_PORT_OFFSET, userPortOffset } from "./helper-environment";
const SYSTEM_DIRECTORY = /^[A-Za-z]:\\.+/u;
const MAX_PATH = 260;

/** Windows' system folder as Windows itself says it, never the environment, which any program of the account can set. */
const readSystemDirectory = (): string => {
  let said = "";
  if (WINDOWS) {
    try {
      const { symbols } = dlopen("kernel32.dll", {
        GetSystemDirectoryW: {
          args: [FFIType.ptr, FFIType.u32],
          returns: FFIType.u32,
        },
      });
      const path = new Uint16Array(MAX_PATH);
      const length = symbols.GetSystemDirectoryW(path, MAX_PATH);
      said = String.fromCharCode(...path.subarray(0, length));
    } catch {
      // No answer: the usual folder below.
    }
  }
  return SYSTEM_DIRECTORY.test(said) ? said : "C:\\Windows\\System32";
};

/** Windows' system folder, asked once. */
export const WINDOWS_SYSTEM = readSystemDirectory();

/**
 * Runs the calling thread ahead of ordinary work: what answers the owner. A worker is a thread of its own and calls it
 * itself; what it spawns stays ordinary.
 */
export const runAheadOfOtherWork = (): void =>
  runThreadAheadOfOtherWork(process.platform);

/** `cmd` run behind ordinary work, with everything it starts: heavy work nobody waits on. */
export const behindOtherWork = (cmd: string[]): string[] =>
  cmdBehindOtherWork(cmd, process.platform);

/** Whether a file can be deleted while a process holds it open: Windows deletes none, so a store kept open would block its rebuild. */
export const canDeleteOpenFiles = !WINDOWS;
/** Path passed to SQLite `ATTACH`: Linux bun:sqlite builds without SQLITE_USE_URI reject `file:...?mode=ro`. */
export const sqliteAttachPath = (path: string): string =>
  isMac ? `file:${path}?mode=ro` : path;
/** Life.app's permissions helper (`life-eventkit`, set by the app): what Life checks, asks and writes in EventKit on the Mac through; none outside the app. */
export const permissionsHelperPath = () => {
  const helper = process.env.LIFE_EVENTKIT;
  return typeof helper === "string" && helper !== "" ? helper : undefined;
};

/** A relative path with `/` between its parts, as git, an export and a test name it on every system. */
export const slashed = (p: string) => p.split(sep).join("/");

/**
 * The home folder every store path starts from. A test run has one of its own, inside its copy of the data, so no test
 * ever reads this computer's messages, mail, contacts or repos.
 */
export const HOME = TEST ? join(LIFE_STATE_DIR, "home") : homedir();
/** A Windows folder its variable names, else its default under `HOME`; a test run's is always under its own `HOME`. */
const winDir = (name: string, ...parts: string[]) =>
  (TEST ? undefined : process.env[name]) ?? join(HOME, ...parts);
/** Where apps keep their own data: Application Support on the Mac, roaming AppData on Windows. */
export const APP_DATA = WINDOWS
  ? winDir("APPDATA", "AppData", "Roaming")
  : join(HOME, "Library", "Application Support");

/**
 * Life's own folder on this computer: its data, its state, the archive, Codex's home, the backup's staging and the services'
 * locks. Local AppData on Windows (`%LOCALAPPDATA%\Life`, never the Velopack install's `LifeApp`, which is only the exe),
 * Application Support on the Mac: never synced to another PC.
 */
export const APP_MACHINE_DIR = appMachineDir(
  process.platform,
  TEST ? {} : process.env,
  HOME
);

/** Where Windows' setup page answers (`serveSetup`), its key in the fragment: a second start, and a Mac step, open it. */
export const SETUP_PAGE_FILE = join(APP_MACHINE_DIR, "setup.url");
/** Where Life's process logs go: the Mac's `~/Library/Logs`, Life's own folder on Windows (its supervisor writes them there). */
export const LOGS = WINDOWS
  ? join(APP_MACHINE_DIR, "Logs")
  : join(HOME, "Library", "Logs");
/** Life.app's own data and state folders (`Helper.swift` passes them to every helper). */
export const APP_FOLDERS = {
  data: join(APP_MACHINE_DIR, "data"),
  state: join(APP_MACHINE_DIR, "state"),
};

/** Is `state` the app's own state, which a checkout never rewrites (the app may be running on it): a store step skips it. */
export const isAppState = (state: string) =>
  existsSync(join(LIFE_CODE_DIR, ".git")) &&
  real(state) === real(APP_FOLDERS.state);

/** Whether `target` (file or directory) resolves inside `APP_FOLDERS.state` while running from a git checkout. */
export const isPathInAppState = (target: string): boolean => {
  if (!existsSync(join(LIFE_CODE_DIR, ".git"))) {
    return false;
  }
  const appState = real(APP_FOLDERS.state);
  const isInside = (candidate: string): boolean => {
    const r = relative(appState, candidate);
    return !(r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r));
  };
  return isInside(real(target)) || isInside(real(dirname(target)));
};

/** Whether `target` (file or directory) resolves inside `APP_MACHINE_DIR` while running from a git checkout. */
export const isPathInAppMachineDir = (target: string): boolean => {
  if (!existsSync(join(LIFE_CODE_DIR, ".git"))) {
    return false;
  }
  const appMachine = real(APP_MACHINE_DIR);
  const isInside = (candidate: string): boolean => {
    const r = relative(appMachine, candidate);
    return !(r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r));
  };
  return isInside(real(target)) || isInside(real(dirname(target)));
};

/** Is `archive` the app's own archive, which a checkout never migrates (the app runs its archive step itself). */
export const isAppArchive = (archive: string) =>
  existsSync(join(LIFE_CODE_DIR, ".git")) &&
  real(archive) === real(join(APP_MACHINE_DIR, "archive"));

/**
 * Is `data` his own Life, not a second Life beside it (a demo, a copy to experiment on, a test's): the app's data folder,
 * or `~/Life` (a checkout's default). What only a second Life may take (`LIFE_LLM`, `LIFE_MACHINE_DIR`, `LIFE_PORT`)
 * or must not have (a registered agent's run as he set Claude up) asks this.
 */
export const isOwnLife = (data = OWNER_DATA_DIR) =>
  [APP_FOLDERS.data, join(homedir(), "Life")].some(
    (p) => real(p) === real(data)
  );

/**
 * Life's folder on this computer, shared by every install on it (the checkout's and the app's). `LIFE_MACHINE_DIR`
 * gives a second Life its own, so it takes none of the app's locks; never with his own data.
 */
export const MACHINE_DIR = (() => {
  const set = process.env.LIFE_MACHINE_DIR;
  if (typeof set === "string" && set !== "" && isOwnLife()) {
    throw new Error(
      "LIFE_MACHINE_DIR is for a second Life, never his own data"
    );
  }
  return set ?? APP_MACHINE_DIR;
})();

/** Local parked-for-move marker (`host/backups/move-lease.ts` writes it; supervisors and voice stop while present). */
export const MOVE_PARKED_FILE = join(MACHINE_DIR, "move-parked.json");

const MOVE_GATE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const MOVE_GATE_MAX_PID = 2_147_483_647;

/** Whether a transient `move-preparing.json` or `move-restoring.json` gate is held by a live PID within its max age. */
export function isMoveSuppressedOnDisk(machineDir = MACHINE_DIR): boolean {
  for (const kind of ["preparing", "restoring"] as const) {
    const file = join(machineDir, `move-${kind}.json`);
    if (!existsSync(file)) {
      continue;
    }
    try {
      const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
      if (typeof raw !== "object" || raw === null) {
        continue;
      }
      const pid = "pid" in raw ? raw.pid : undefined;
      const startedAt = "startedAt" in raw ? raw.startedAt : undefined;
      if (
        typeof pid !== "number" ||
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        pid > MOVE_GATE_MAX_PID ||
        typeof startedAt !== "string"
      ) {
        continue;
      }
      const startedMs = Date.parse(startedAt);
      if (
        !Number.isFinite(startedMs) ||
        clock().getTime() - startedMs > MOVE_GATE_MAX_AGE_MS
      ) {
        continue;
      }
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        if (
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          error.code === "EPERM"
        ) {
          return true;
        }
      }
    } catch {
      // Corrupt or concurrently removed gate file: ignore cleanly.
    }
  }
  return false;
}

// A frozen or replayed clock (`clock.ts`, which imports only node's own, so pi's extension can load it) is a second Life's alone.
for (const clockSet of ["LIFE_NOW", "LIFE_REPLAY_CLOCK"]) {
  const value = process.env[clockSet];
  if (typeof value === "string" && value !== "" && isOwnLife()) {
    throw new Error(`${clockSet} is for a second Life, never his own data`);
  }
}

/**
 * The packaged restic binary under the app's helpers folder (`Contents/Helpers/restic` on macOS,
 * `tools/bin/restic.exe` beside `life.exe` on Windows): shared by packaging and `host/processes/voice.ts`.
 */
export function resticBinaryPath(
  helpers: string,
  platform: NodeJS.Platform = process.platform
) {
  return platform === "win32"
    ? join(helpers, "tools", "bin", "restic.exe")
    : join(helpers, "restic");
}

/**
 * The environment a model CLI needs to run, by name: the Unix ones and Windows' own (absent ones are skipped). No API
 * key and none of Life's secrets.
 */

/** This process's `MODEL_ENV` variables: what a CLI Life starts gets, and nothing else. */

/** The system's own time zone: on the Mac whatever TZ the process runs with; on Windows `Intl`'s, which follows TZ when set. */
export const systemZone = (): string | undefined =>
  WINDOWS
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : readlinkSync("/etc/localtime").split("zoneinfo/")[1];

/** llama.cpp's server, for the describer: the app's bundled one (`LIFE_LLAMA_SERVER`), else the one on PATH (a checkout). */
export const llamaServer = () =>
  process.env.LIFE_LLAMA_SERVER ?? Bun.which("llama-server");

/**
 * A bridge's program built into the app: in `LIFE_BRIDGES_DIR` (the Mac app names it, `scripts/packaging/app.ts`; a
 * checkout may), else `bridges\<network>.exe` beside Windows' `life.exe`; none in a Mac checkout without it.
 */
export const bundledBridge = (network: string) => {
  const named = process.env.LIFE_BRIDGES_DIR ?? "";
  if (named === "" && !WINDOWS) {
    return undefined;
  }
  const dir = named === "" ? join(dirname(process.execPath), "bridges") : named;
  return join(dir, WINDOWS ? `${network}.exe` : network);
};

/**
 * The embedded T3 server built into the app (`LIFE_EMBEDDED_T3_DIR`: `Contents/Resources/t3`, by `scripts/packaging/app.ts`),
 * or a checkout's build (`bun scripts/packaging/embedded-t3-build.ts --out <folder>`); none otherwise, never a personal T3.
 */
export const embeddedT3Dir = () => {
  const dir = process.env.LIFE_EMBEDDED_T3_DIR;
  return typeof dir === "string" && dir !== "" ? dir : undefined;
};

/** ffmpeg's options before `-i`: a received file that names an address (a playlist) never makes it open one. */
export const LOCAL_FILES_ONLY = ["-protocol_whitelist", "file"];

/**
 * ffmpeg's H.264 encoder and its options here: one the ffmpeg Life ships has, which has no GPL part (libx264). On a Mac, macOS's
 * own, by software where there is no chip for it (a virtual Mac). Linux has no package and uses its distribution's.
 */
export const H264_ENCODER: readonly string[] =
  process.platform === "darwin"
    ? ["h264_videotoolbox", "-allow_sw", "1"]
    : [WINDOWS ? "libopenh264" : "libx264"];
