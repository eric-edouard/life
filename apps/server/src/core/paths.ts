import { cpSync, existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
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
/** The file of a skill Life ships for its agents. */
export const lifeSkillFileOf = (name: "frontend-design" | "web-automation") =>
  join(LIFE_CODE_DIR, "assets", "default-skills", name, "SKILL.md");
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
/**
 * Whether this process is Bun's test runner: its entry (`Bun.main`) is a test file. Read apart from NODE_ENV, which
 * `bun test` sets only when the shell left it unset: a test run under an inherited NODE_ENV (any value, even empty)
 * once resolved his real `~/Life` and a test's cleanup deleted `memory/corrections.jsonl` (Dec 2026).
 */
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/u;
export const isTestRunnerOf = (main: string) => TEST_FILE.test(main);
/** `bun test`: tests never touch the real log or data, nor mail with his key (a test sets its own). */
export const TEST = process.env.NODE_ENV === "test" || isTestRunnerOf(Bun.main);
if (TEST) {
  process.env.NODE_ENV = "test";
  delete process.env.RESEND_PERSONAL_API_KEY;
}
/** The made-up data tests read (apps/server/src/test-data). */
export const FIXTURES = join(import.meta.dir, "..", "test-data");
/** A path with its links resolved, or as it is when it doesn't exist. */
export const real = (p: string) => (existsSync(p) ? realpathSync(p) : p);
/** Where a test's copy of the made-up data is named for its worker threads (a worker starts with its spawner's env). */
const TEST_DATA_COPY = "LIFE_TEST_DATA_COPY";
/** Set by a test on the second process it spawns (`test-data/owner-requests-second-process.ts`) to share its copy. */
export const TEST_SHARES_COPY = "LIFE_TEST_SHARES_COPY";
/**
 * A test's own copy of the made-up data; a worker thread (the search's), or a test's second process that asks for it,
 * reads its spawner's, never a fresh one. Only ever a test's copy: this runs in a test alone.
 */
function testDataCopy() {
  const spawners = process.env[TEST_DATA_COPY];
  if ((!isMainThread || process.env[TEST_SHARES_COPY] === "1") && spawners) {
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
if (TEST) {
  // A child a test spawns with its own NODE_ENV resolves the copy too, unless it names its own folders.
  process.env.LIFE_OWNER_DATA_DIR = OWNER_DATA_DIR;
  process.env.LIFE_STATE_DIR = LIFE_STATE_DIR;
}
const stateFile = (name: string): string => join(LIFE_STATE_DIR, name);
const agentServicePath = (name: string): string =>
  join(LIFE_STATE_DIR, "agent-service", name);
/** Rebuilt from active T3 tasks. No prompt or result text. */
export const ACTIVE_HELPERS = agentServicePath("active-helpers.json");
/** The agent service's store (`apps/server/src/agent-service/`): his registered agents, their waits, turns and queued events. Host reads it read-only. */
export const AGENT_SERVICE_STORE = agentServicePath("agent-service.sqlite");
/** The embedded T3 server's private base folder (`--base-dir`, `agent-service/runtimes/t3/t3-server.ts`): its settings, auth state, provider homes, journals and transient secrets. Never exported or restored. */
export const EMBEDDED_T3_BASE = agentServicePath("t3");
/** The agent choices T3 offers now (`AgentChoices`, `agent-service-reads/agent-choices.ts`): its ready, signed-in instances, their models and options; written by the agent service from T3's catalog, read by the phone's settings. Rebuildable. */
export const AGENT_CHOICES = agentServicePath("agent-choices.json");
/** Latest memory-provider subscription quota reading written by `quota()` (`models/llm.ts`). Rebuildable. */
export const CACHE_OBSERVATIONS = stateFile("cache-observations.json");
export const MEMORY_QUOTA_STATE = stateFile("memory-quota.json");
/** What Life would say first when he opens the app, or that it would say nothing (`host/life-thread/first-message.ts`). Rebuildable, never exported. */
export const FIRST_MESSAGE_STATE = stateFile("first-message.json");
/** Rebuildable host-local folder for generated visuals (`visuals/asks/`, `visuals/matters/`, `visuals/people/`; `KEPT_OUT`, `.claude/rules/derived.md`). */
export const VISUALS_STATE_DIR = stateFile("visuals");
/** Why the agent service's helper last parked: the store step's error and when (`agent-service.ts`); the Agents card reads it against the helper's start. */
export const AGENT_SERVICE_PARKED = agentServicePath("parked.json");
/** Ephemeral predicted follow-up for the latest completed main-session reply (`{ entry, text }`). */
export const AGENT_SERVICE_PROMPT_SUGGESTION = agentServicePath(
  "prompt-suggestion.json"
);
/** Ephemeral main-session T3 snapshot (context usage, compaction, cache state) for the phone's session pill. Rebuildable. */
export const AGENT_SERVICE_MAIN_SESSION_STATUS = agentServicePath(
  "main-session-status.json"
);
/** Chat changes (`host/messaging/chat-changes.ts`): `chat-sync`'s one file of `chat.changed` facts; rebuildable, never exported. */
export const CHAT_CHANGES = stateFile("chat-changes.sqlite");
/** Rewritten by `chat-sync` after each commit to `CHAT_CHANGES`: the held poll's signal (a watch never hears SQLite's WAL). No content. */
export const CHAT_CHANGES_WRITTEN = stateFile("chat-changes.stamp");
/** What a model made of each chat against his chat filters (`host/messaging/chat-filters.ts`); rebuildable, never exported. */
export const CHAT_FILTER_READINGS = stateFile("chat-filter-readings.json");
/** Received messages in his language (`host/messaging/message-translations.ts`): kept translations and those still to make; rebuildable, never exported. */
export const MESSAGE_TRANSLATIONS = stateFile("message-translations.sqlite");
/** Rewritten after a commit to `MESSAGE_TRANSLATIONS` that its worker or `chat-sync` must hear. No content. */
export const MESSAGE_TRANSLATIONS_WRITTEN = stateFile(
  "message-translations.stamp"
);
/** The chats his phone has open now: `{<chat ref>: <until ms>}`, a 60 s lease each `read_messaging_chat_page {watch: true}` takes (`host/messaging/chat-leases.ts`, the gateway its one writer), read by `chat-sync` for iMessage typing. Rebuildable. */
export const CHAT_LEASES = stateFile("chat-leases.json");
/** Agents' acts beyond reading, one line each (`core/agent-acts.ts`). */
export const AGENT_ACTS = agentServicePath("agent-acts.jsonl");
/** The delegated tasks' threads the runtime follows now, each with its root turn's session (`core/agent-acts.ts`). Rebuildable. */
export const ROOT_SESSIONS = agentServicePath("root-sessions.json");
/** Each turn session's allowed recipients, by its matter's scope (`core/agent-acts.ts`). Rebuildable. */
export const TURN_RECIPIENTS = agentServicePath("turn-recipients.json");
/** Where an agent started with no folder runs: a folder of its own, `<agt_…>`, made by the agent service. */
export const AGENT_SERVICE_AGENT_FOLDERS = agentServicePath("agents");
/** One-off projects' work folders, `<id>/` each with its own repo: where its agent's sessions run, made when it registers, kept after it ends (the owner, 28 Nov 2026: outside his agents repo). */
export const PROJECT_WORK_FOLDERS = join(LIFE_STATE_DIR, "projects");
/** Where `imessage-cli` is unpacked once he turns iMessage automation on, and keeps its own state. */
export const IMESSAGE_CLI_DIR = join(LIFE_STATE_DIR, "imessage-cli");
/** A worker's files saved from a signed-in site, one folder per card, deleted with its browser (`sign-in-by-his-word.ts`); never exported. */
export const SIGN_IN_FILES = join(LIFE_STATE_DIR, "sign-in-files");
/** An assistant's export he gave Life's window on Windows, while it waits for Import (`host/windows/overview/export-upload.ts`). Never exported: his own file is where he chose it. */
export const EXPORT_UPLOADS_DIR = join(LIFE_STATE_DIR, "export-uploads");
/** Private artifact drafts, preferences and local publication state (`host/artifacts/artifact-store.ts`), outside memory and imports. */
export const ARTIFACTS_DIR = join(LIFE_STATE_DIR, "artifacts");
// A test run's goes with its temp folder (`scripts/shared/test-temp.ts`). A process it spawned gets the outer temp folder
// and removes its own at exit (that hook never fires under `bun test`).
function copied(from: string) {
  const to = mkdtempSync(join(tmpdir(), "life-test-"));
  cpSync(from, to, { recursive: true });
  process.on("exit", () => rmSync(to, { force: true, recursive: true }));
  return to;
}
