import { cpSync, existsSync, mkdtempSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { isMainThread } from "node:worker_threads";
import { IS_COMPILED_HELPER } from "./helper-environment";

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
  "agent-service",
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
/** The agent service's store (`apps/server/src/agent-service/`): his registered agents, their waits, turns and queued events. Host reads it read-only. */
export const AGENT_SERVICE_STORE = join(LIFE_STATE_DIR, "desk", "desk.sqlite");
/** Why the agent service's helper last parked: the store step's error and when (`agent-service.ts`); the Agents card reads it against the helper's start. */
export const AGENT_SERVICE_PARKED = join(LIFE_STATE_DIR, "desk", "parked.json");
/** Chat changes (`host/messaging/chat-changes.ts`): `chat-sync`'s one file of `chat.changed` facts; rebuildable, never exported. */
export const CHAT_CHANGES = join(LIFE_STATE_DIR, "chat-changes.sqlite");
/** Rewritten by `chat-sync` after each commit to `CHAT_CHANGES`: the held poll's signal (a watch never hears SQLite's WAL). No content. */
export const CHAT_CHANGES_WRITTEN = join(LIFE_STATE_DIR, "chat-changes.stamp");
/** Quick suggestions (`host/messaging/quick-suggestions.ts`): one file per chat state, written once whole, swept after 14 days; rebuildable, never exported. */
export const QUICK_SUGGESTIONS = join(LIFE_STATE_DIR, "quick-suggestions");
/** The suggestion pushes, by `pushId`: written by `chat-sync` alone (`host/messaging/suggestion-sync.ts`), read by the gateway; never exported. */
export const SUGGESTION_PUSHES = join(LIFE_STATE_DIR, "suggestion-pushes.json");
/** The chats his phone has open now: `{<chat ref>: <until ms>}`, a 60 s lease each `read_messaging_chat_page {watch: true}` takes (`host/messaging/chat-leases.ts`, the gateway its one writer), read by `chat-sync` for iMessage typing. Rebuildable. */
export const CHAT_LEASES = join(LIFE_STATE_DIR, "chat-leases.json");
/** Agents' acts beyond reading, one line each (`core/agent-acts.ts`). */
export const AGENT_ACTS = join(LIFE_STATE_DIR, "desk", "agent-acts.jsonl");
/** Where an agent started with no folder runs: a folder of its own, `<agt_…>`, made by the agent service. */
export const AGENT_SERVICE_AGENT_FOLDERS = join(
  LIFE_STATE_DIR,
  "desk",
  "agents"
);
/** A coding agent's own git worktree of its project's repo, on any runtime, `<agt_…>` (`agent-service/t3/coding-worktree.ts`): where its sessions run, never his checkout. */
export const AGENT_SERVICE_WORKTREES = join(
  LIFE_STATE_DIR,
  "desk",
  "worktrees"
);
/** One-off projects' work folders, `<id>/` each with its own repo: where its agent's sessions run, made when it registers, kept after it ends (the owner, 28 Nov 2026: outside his agents repo). */
export const PROJECT_WORK_FOLDERS = join(LIFE_STATE_DIR, "projects");
/** Where the agent service's pi keeps its sessions (`sessions/`) and its agent folder (`agent-service/runtimes/pi/pi-runtime.ts`). */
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
