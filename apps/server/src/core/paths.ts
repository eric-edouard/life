import { cpSync, existsSync, mkdtempSync, realpathSync } from "node:fs";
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
/**
 * Life.app's own folder on this computer: its data, its state, the archive, Codex's home, the backup's staging and the
 * services' locks. Local AppData on Windows, which is never synced to another PC; Application Support on the Mac.
 * `platform.ts`'s `APP_FOLDERS` is this, so the compiled exe's defaults and the app's own folders never part.
 */
export const appMachineDir = (
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
) =>
  platform === "win32"
    ? join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Life")
    : join(home, "Library", "Application Support", "Life");

/**
 * Whether the PATH a process was started with already puts the exe's own `tools\bin` first: the re-run's child does, so
 * it runs Life; one started bare (Velopack's shortcut, the Start menu, a plain shell) does not.
 */
export const isToolsFirstOnPath = (
  path: string | undefined,
  toolsDir: string
) => path?.split(";")[0]?.toLowerCase() === toolsDir.toLowerCase();
/**
 * The compiled Windows exe runs with no environment set (Velopack's installer and its shortcuts start it bare): its code
 * is the `resources` folder beside it and its data and state Life.app's own folders, as `Helper.swift` passes them on the
 * Mac; its pinned tools come first on `PATH` (`tools\bin`, MinGit's own `tools\git\cmd`), which every child it starts
 * inherits. Set before the reads below, so they are what the rest of Life sees.
 *
 * It then starts once more, when it did not start with its tools already first: Bun on Windows resolves a bare program
 * name (`Bun.spawn`/`Bun.spawnSync` with no `env`, `Bun.which`) against the environment the process STARTED with, never
 * this mutated `process.env` (`process.env.Path` included), so `git` would stay not found for Life's own calls and for
 * any child it starts without an explicit env. The child has the tools and a starting PATH that begins with them, so it
 * runs Life and never re-runs. In a compiled Bun exe `process.argv` is `["bun", "/$bunfs/root/<name>", ...args]`
 * (`["bun", "B:\~BUN\root\<name>", ...args]` on Windows): the user's arguments follow the embedded entry.
 */
if (IS_COMPILED_HELPER && process.platform === "win32") {
  const exe = dirname(process.execPath);
  const tools = join(exe, "tools", "bin");
  const app = appMachineDir(process.platform, process.env, homedir());
  process.env.LIFE_CODE_DIR ??= join(exe, "resources");
  process.env.LIFE_OWNER_DATA_DIR ??= join(app, "data");
  process.env.LIFE_STATE_DIR ??= join(app, "state");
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
/**
 * Life's own files (prompts, assets): the checkout, or the app's resources (`LIFE_CODE_DIR`). The app's compiled helper
 * has no checkout around it and runs only with the app's environment (its paths and Keychain secrets): run by hand, it
 * stops here; by hand, use the checkout's `bun life`.
 */
export const LIFE_CODE_DIR =
  process.env.LIFE_CODE_DIR ?? join(import.meta.dir, "..", "..", "..", "..");
/** Life's entry in a checkout (`bun life`): the compiled exe carries its own. */
const LIFE_ENTRY = join(
  LIFE_CODE_DIR,
  "apps",
  "server",
  "src",
  "desk",
  "life-entry.ts"
);
/**
 * How to run this same program with `args`: the compiled exe, or a checkout's bun and Life's entry. The one answer, for
 * the supervisor's children and the connector's reads beside them.
 */
export const selfCommandOf = (args: string[]): [string, ...string[]] => {
  // Named first: `scripts/gates/imports.test.ts` reads an array beginning with `process.execPath` as a model call.
  const program = process.execPath;
  return [program, ...(IS_COMPILED_HELPER ? [] : [LIFE_ENTRY]), ...args];
};
/** `bun test` sets NODE_ENV=test: tests never touch the real log or data, nor mail with his key (a test sets its own). */
export const TEST = process.env.NODE_ENV === "test";
if (TEST) {
  delete process.env.RESEND_PERSONAL_API_KEY;
}
/** The made-up data tests read (apps/server/src/test-data). */
export const FIXTURES = join(import.meta.dir, "..", "test-data");
/** A path with its links resolved, or as it is when it doesn't exist. */
export const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
/** Where a test's copy of the made-up data is named for its worker threads (a worker starts with its spawner's env). */
const TEST_DATA_COPY = "LIFE_TEST_DATA_COPY";
/** A test's own copy of the made-up data; a worker thread (the search's) reads its spawner's, never a fresh one. */
function testDataCopy() {
  const spawners = process.env[TEST_DATA_COPY];
  if (!isMainThread && spawners) {
    return spawners;
  }
  const dir = copied(FIXTURES);
  process.env[TEST_DATA_COPY] = dir;
  return dir;
}
/**
 * His data: a local git repo of its own (memory/ and truth/), never pushed. Resolved once, here, like `LIFE_STATE_DIR`: when
 * `~/Life` is a link (to the app's folder), every path Life makes is the real one, so nothing copies or removes
 * through a link. A test run reads its own copy of the
 * made-up data, outside any repo: two runs at once (a push's check beside another session's tests) share no lock or
 * ledger, and none can commit.
 */
export const OWNER_DATA_DIR = real(
  TEST
    ? testDataCopy()
    : (process.env.LIFE_OWNER_DATA_DIR ?? join(homedir(), "Life"))
);
/**
 * Life's own state, never his: its settings, log, the watcher's store, the runs and the search index. A checkout keeps
 * it in its own derived/ (each worktree apart from production); the app sets `LIFE_STATE_DIR`. A test run keeps it in its
 * copy of the data.
 */
export const LIFE_STATE_DIR = real(
  TEST
    ? join(OWNER_DATA_DIR, "state")
    : (process.env.LIFE_STATE_DIR ?? join(LIFE_CODE_DIR, "derived"))
);
/** The desk's store (`apps/server/src/desk/`): his registered agents, their waits, turns and queued events. Host reads it read-only. */
export const DESK_STORE = join(LIFE_STATE_DIR, "desk", "desk.sqlite");
/** Why the desk's helper last parked: the store step's error and when (`desk-helper.ts`); the Agents card reads it against the helper's start. */
export const DESK_PARKED = join(LIFE_STATE_DIR, "desk", "parked.json");
/** Chat changes (`host/messaging/chat-changes.ts`): `chat-sync`'s one file of `chat.changed` facts; rebuildable, never exported. */
export const CHAT_CHANGES = join(LIFE_STATE_DIR, "chat-changes.sqlite");
/** Rewritten by `chat-sync` after each commit to `CHAT_CHANGES`: the held poll's signal (a watch never hears SQLite's WAL). No content. */
export const CHAT_CHANGES_WRITTEN = join(LIFE_STATE_DIR, "chat-changes.stamp");
/** Quick suggestions (`host/messaging/quick-suggestions.ts`): one file per chat state, written once whole, swept after 14 days; rebuildable, never exported. */
export const QUICK_SUGGESTIONS = join(LIFE_STATE_DIR, "quick-suggestions");
/** The suggestion pushes, by `pushId`: written by `chat-sync` alone (`host/messaging/suggestion-sync.ts`), read by the gateway; never exported. */
export const SUGGESTION_PUSHES = join(LIFE_STATE_DIR, "suggestion-pushes.json");
/** The chats his phone has open now: `{<chat ref>: <until ms>}`, a 60 s lease each `read_chat_page {watch: true}` takes (`host/messaging/chat-leases.ts`, the gateway its one writer), read by `chat-sync` for iMessage typing. Rebuildable. */
export const CHAT_LEASES = join(LIFE_STATE_DIR, "chat-leases.json");
/** Agents' acts beyond reading, one line each (`core/agent-acts.ts`). */
export const AGENT_ACTS = join(LIFE_STATE_DIR, "desk", "agent-acts.jsonl");
/** Where an agent started with no folder runs: a folder of its own, `<agt_…>`, made by the desk. */
export const DESK_AGENT_FOLDERS = join(LIFE_STATE_DIR, "desk", "agents");
/** A coding agent's own git worktree of its project's repo, on any runtime, `<agt_…>` (`desk/t3/coding-worktree.ts`): where its sessions run, never his checkout. */
export const DESK_WORKTREES = join(LIFE_STATE_DIR, "desk", "worktrees");
/** One-off projects' work folders, `<id>/` each with its own repo: where its agent's sessions run, made when it registers, kept after it ends (the owner, 28 Nov 2026: outside his agents repo). */
export const PROJECT_WORK_FOLDERS = join(LIFE_STATE_DIR, "projects");
/** Where the desk's pi keeps its sessions (`sessions/`) and its agent folder (`desk/runtimes/pi/pi-runtime.ts`). */
export const PI_DIR = join(LIFE_STATE_DIR, "desk", "pi");
/** Where `imessage-cli` is unpacked once he turns iMessage automation on, and keeps its own state. */
export const IMESSAGE_CLI_DIR = join(LIFE_STATE_DIR, "imessage-cli");
// ponytail: each run leaves its ~24 KB copy for the OS to clear (an exit hook doesn't fire under bun test); delete
// old ones here if the temp folder ever matters.
function copied(from: string) {
  const to = mkdtempSync(join(tmpdir(), "life-test-"));
  cpSync(from, to, { recursive: true });
  return to;
}
