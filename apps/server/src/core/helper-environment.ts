import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isMainThread } from "node:worker_threads";

// A temp folder that exists, before anything here makes one: a TMPDIR inherited from the process that started the app
// may be gone (1 Dec 2026: the night lost to `ENOENT mkdtemp`); the system's own then.
if (!existsSync(tmpdir())) {
  delete process.env.TMPDIR;
}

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

/** The restarted Windows child already has its bundled tools first. */
export const isToolsFirstOnPath = (
  path: string | undefined,
  toolsDir: string
) => path?.split(";")[0]?.toLowerCase() === toolsDir.toLowerCase();
/**
 * A bare Windows helper sets its resource/data/state paths and bundled tools, then restarts once: Bun resolves bare
 * programs against its initial PATH. The child inherits the corrected PATH, so it runs without another restart.
 * Compiled Bun's argv[1] is the embedded entry; the user's arguments follow it.
 */
// The main thread only: a worker (the search pool's) shares its process's environment, set already, and must never
// start the exe again and exit (on Windows that ended every search worker at its start, exit 0).
if (IS_COMPILED_HELPER && process.platform === "win32" && isMainThread) {
  const exe = dirname(process.execPath);
  const tools = join(exe, "tools", "bin");
  const app = appMachineDir(process.platform, process.env, homedir());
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
  const startingPath = process.env.PATH;
  process.env.PATH = [tools, join(exe, "tools", "git", "cmd"), startingPath]
    .filter(Boolean)
    .join(";");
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
if (!process.env.LIFE_CODE_DIR && IS_COMPILED_HELPER) {
  throw new Error(
    "Life's helper runs from Life.app only; by hand, use `bun life` in a checkout"
  );
}
