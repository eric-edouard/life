import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APIFY_KEY_ENV } from "../../apify/backend";
import { isFrozenCopy, MIN, realTime } from "../../core/clock";
import { linesOf } from "../../core/files";
import { log } from "../../core/log";
import { LIFE_CODE_DIR } from "../../core/paths";
import { cliEnv, HOME, WINDOWS } from "../../core/platform";
import { exec, firstLine, readLoginEnv, readProgram } from "../../core/proc";
import { settings } from "../../core/settings";
import { readOpenSessionRecords } from "../../host/open-session-records";
import { mailedTo } from "../../host/report";
import { CODEX_HOME } from "../../models/llm";
import { readOwnMailAddresses } from "../../sources/mail";
import { SEND_FACTS_ENV, SEND_GUARD_HOOK, type SendFacts } from "../send-guard";
import {
  connectorReadsOf,
  isSecondLifeReading,
} from "./connector-reads-server";
import type { Agent } from "./contract";
import { CONNECTOR_TOOL, DOOR_TOOL, OUTSIDE_NOTICE } from "./tool-results";

// Host-side session, environment, and send-guard helpers shared across the desk's runtimes (`claude-sdk-runtime.ts`,
// `codex-app-runtime.ts`, `pi-runtime.ts`) and door (`desk-door.ts`).

export type SessionState = "running" | "idle" | "gone";

/** `Runtime.block` for a CLI: why `<program> --version` fails, none when it answers. */
export async function readCliBlock(program: string) {
  const r = await exec([readProgram(program), "--version"], {
    env: cliEnv(),
    timeout: 5000,
  });
  return r.code === 0
    ? undefined
    : `${program} --version failed: ${r.stderr.slice(-200) || r.code}`;
}

/** Keys Life holds behind his yes (his word of 22 Nov 2026): an agent reaches their service only through a card he answered. */
export const GATED_KEYS = [APIFY_KEY_ENV];

/**
 * His login environment for an agent of his own Life, less `engine`'s keys (passed through, they would move the agent
 * from his subscription to paid API billing) and the gated keys (`GATED_KEYS`).
 */
export const loginEnvLess = async (engine: string[]) =>
  Object.fromEntries(
    Object.entries(await readLoginEnv()).filter(
      ([k]) => !(engine.includes(k) || GATED_KEYS.includes(k))
    )
  );

// ---- the send guard

/** The guard's script: bundled under the app's resources (`scripts/helper.ts`), the source in a checkout. */
const SEND_GUARD = ["js", "ts"]
  .map((e) =>
    join(LIFE_CODE_DIR, "apps", "server", "src", "desk", `send-guard-hook.${e}`)
  )
  .find(existsSync);

/** His own addresses, as Mail and his Google accounts know them, and Life's mail to him (resend then goes nowhere without one). */
const readOwnAddresses = () => {
  const to = mailedTo();
  return [...readOwnMailAddresses(), ...(to ? [to] : [])];
};

/** What the guard reads beside a call (`SendFacts`): the hook's environment at each spawn, the door's `/guard`. */
export const readSendFacts = (): SendFacts => ({
  ownAddresses: readOwnAddresses(),
  postRepos: settings().desk?.agentPostRepos ?? [],
});

/** The environment the guard's hook reads (`send-guard-hook.ts`), read at each spawn. Throws with no script: no agent starts unguarded. */
export function guardEnv() {
  if (!SEND_GUARD) {
    throw new Error("Life's send guard is missing: no agent starts unguarded");
  }
  return {
    LIFE_BUN: process.execPath,
    [SEND_FACTS_ENV]: JSON.stringify(readSendFacts()),
    LIFE_SEND_GUARD: SEND_GUARD,
  };
}

/** Where Codex's `hooks/list` keys the hooks of the session's flags (`-c hooks=...`). */
const SESSION_FLAGS = "/<session-flags>/";
export const CODEX_GUARD_KEY = `${SESSION_FLAGS}config.toml:pre_tool_use:0:0`;
const codexTrust = new Map<
  string,
  Promise<Record<string, { trusted_hash: string }>>
>();

/** `hooks/list`'s answer, as far as the guard reads it. */
interface HookList {
  result?: { data?: { hooks?: { currentHash?: string; key?: string }[] }[] };
}

/**
 * The outside-result notice on Codex (`tool-results.ts`): its hooks can't rewrite a result (`updatedMCPToolOutput` is
 * refused, a block reads as a failed command; Codex 0.172), so a shell's or an MCP server's result but the door's gets
 * `OUTSIDE_NOTICE` beside it (the connector's reads come wrapped from their source: none). Its web search runs at OpenAI, where no hook sees it.
 */
export const CODEX_NOTICE_HOOK = {
  // The call's JSON parsed for its tool's name alone (its input and result are content); no single quote in the script,
  // which sits in the shell's quotes.
  command: `BUN_BE_BUN=1 "$LIFE_BUN" -e '${[
    "const c = JSON.parse(await Bun.stdin.text());",
    "const t = String(c.tool_name);",
    `if (!(t.startsWith(${JSON.stringify(DOOR_TOOL)}) || t.startsWith(${JSON.stringify(CONNECTOR_TOOL)}))) {`,
    `process.stdout.write(${JSON.stringify(
      JSON.stringify({
        hookSpecificOutput: {
          additionalContext: OUTSIDE_NOTICE,
          hookEventName: "PostToolUse",
        },
      })
    )});`,
    "}",
  ].join(" ")}'`,
  matcher: "Bash|mcp__.*",
};

/** The `-c hooks` TOML entry running `hook` on `event`. */
const codexHookOf = (
  event: string,
  hook: { command: string; matcher: string }
) =>
  `${event}=[{matcher=${JSON.stringify(hook.matcher)},hooks=[{type="command",command=${JSON.stringify(hook.command)}}]}]`;

/** The inner TOML body of Life's Codex hooks (the send guard, the notice), shared by trust hashing and startup flags. */
export const codexHooksBody = () =>
  `${codexHookOf("PreToolUse", SEND_GUARD_HOOK)},${codexHookOf("PostToolUse", CODEX_NOTICE_HOOK)}`;

/** Codex's startup `-c hooks=...` TOML value for Life's hooks. */
export const codexHooksToml = () => `{${codexHooksBody()}}`;

/**
 * The trust Codex needs to run Life's hooks, hooks of the session's flags: the hashes `program` gives them (`hooks/list`
 * of its app server), as `hooks.state`, checked at each start: asked again whenever the program changed (an update),
 * else from this process's last answer. Throws when it gives none for the guard: no agent runs unguarded.
 */
export function readCodexHooksTrust(program: string, env = cliEnv()) {
  const at = `${program}@${statSync(program, { throwIfNoEntry: false })?.mtimeMs}`;
  const asked = codexTrust.get(at);
  if (asked) {
    return asked;
  }
  const trust = (async () => {
    const line = await firstLine(
      [program, "app-server", "-c", `hooks=${codexHooksToml()}`],
      [
        {
          id: 1,
          method: "initialize",
          params: { clientInfo: { name: "life", version: "0" } },
        },
        { method: "initialized" },
        { id: 2, method: "hooks/list", params: { cwds: [HOME] } },
      ]
        .map((m) => `${JSON.stringify(m)}\n`)
        .join(""),
      (l) => l.includes('"id":2'),
      { env, timeout: 30_000 }
    );
    const hashes = Object.fromEntries(
      ((JSON.parse(line ?? "{}") as HookList).result?.data ?? [])
        .flatMap((d) => d.hooks ?? [])
        .filter((h) => h.key?.startsWith(SESSION_FLAGS) && h.currentHash)
        .map((h) => [h.key, { trusted_hash: h.currentHash as string }])
    );
    if (!hashes[CODEX_GUARD_KEY]) {
      codexTrust.delete(at);
      throw new Error(
        "Codex gave no hash for Life's send guard: no agent starts unguarded"
      );
    }
    return hashes;
  })();
  codexTrust.set(at, trust);
  return trust;
}

/**
 * The connector's reads (`connectorReadsOf`) as a stdio MCP server config for Claude and Codex, started in its own
 * folder by `sh` (neither protocol's stdio MCP entry accepts a `cwd`). When `isMcpConfigAnArgument` is true (Claude
 * CLI `--mcp-config` fallback), secrets go in `processEnv` (the child's env) instead of the server's `env` so they
 * stay off argv.
 */
export function readsStdioOf(
  a: Agent,
  isOwn: boolean,
  isMcpConfigAnArgument: boolean
) {
  if (!(a.isMainSession || (!isOwn && isSecondLifeReading()))) {
    return;
  }
  const r = connectorReadsOf();
  // His own Life's reads find their secrets themselves (voice's device token, Life's gog keyring file): none goes into
  // the environment of the main session, whose shell would see it.
  const secrets = a.isMainSession ? {} : r.secrets;
  // A folder of their own needs a `sh`, which Windows has none of there: its reads run from the runtime's own folder.
  const shell = WINDOWS ? undefined : "/bin/sh";
  const env: Record<string, string> = {
    ...r.env,
    ...(isMcpConfigAnArgument ? {} : secrets),
  };
  const processEnv: Record<string, string> = isMcpConfigAnArgument
    ? secrets
    : {};
  return {
    args: shell
      ? ["-c", 'cd "$0" && exec "$@"', r.cwd, r.command, ...r.args]
      : [...r.args],
    command: shell ?? r.command,
    env,
    processEnv,
  };
}

// ---- claude host sessions

const PROJECTS = join(HOME, ".claude", "projects");

/** The session's transcript's path, if Claude wrote one. */
export const transcriptOf = (ref: string) => {
  try {
    const path = new Bun.Glob(`*/${ref}.jsonl`).scanSync(PROJECTS).next().value;
    return path ? join(PROJECTS, path) : undefined;
  } catch (e) {
    if (!isMissing(e)) {
      throw e;
    }
  }
};

/**
 * Whether a process runs Claude on session `ref`: Claude's own record names a live one (his app, a terminal or the
 * desk's own run, between his turns too, however it was opened; `readOpenSessionRecords`), or a Claude command line
 * names it after a resume or session flag. A child naming the id only in a path (a dev server under its scratchpad) is neither.
 * ponytail: a record left by a crash whose pid is reused holds the session until that process ends (a wait, never a loss).
 */
export async function isSessionOpen(ref: string) {
  if (readOpenSessionRecords().has(ref)) {
    return true;
  }
  const { code, stderr } = await exec([
    "pgrep",
    "-f",
    `claude.*(--resume|--session-id|-r)[= ]${ref}`,
  ]);
  // 1: no process; anything else (-1: pgrep could not start) is no answer, never "free".
  if (code !== 0 && code !== 1) {
    throw new Error(`pgrep: ${stderr}`);
  }
  return code === 0;
}

/** Opens his Claude app (`desk.claudeApp`) on session `ref` by its own import of a CLI session (`claude://resume`), in front or not: `open`'s exit code. */
const openInClaudeApp = async (ref: string, isInFront: boolean) =>
  (
    await exec([
      "open",
      ...(isInFront ? [] : ["-g"]),
      "-a",
      settings().desk?.claudeApp ?? "/Applications/Claude.app",
      `claude://resume?session=${ref}`,
    ])
  ).code;

/**
 * `continue_on_mac`: his Claude app in front on session `ref`. Typing there makes the app keep a process on it, which holds
 * the desk's wakes (`isSessionOpen`) until he leaves it (`takeBackIfLeft`).
 */
export async function continueInClaudeApp(_: Agent, ref: string) {
  if ((await openInClaudeApp(ref, true)) !== 0) {
    throw new Error("No answer from your Mac");
  }
}

/**
 * Lists session `ref` in his Claude app's sidebar, in the background (his ask of 26 Nov 2026: "I still want all of the
 * agents to appear in the sidebar"), once its transcript exists. The import starts no process (checked live, 26 Nov
 * 2026); only his typing there does, which the desk's session-open rule and take-back handle. Never throws: a failure is logged.
 */
export async function listInClaudeApp(a: Agent, ref: string) {
  if (!transcriptOf(ref)) {
    return;
  }
  const code = await openInClaudeApp(ref, false);
  if (code !== 0) {
    log("desk.runtime", { agent: a.id, code, ok: false, what: "list" });
  }
}

/** Whether Claude session `ref` is running elsewhere, idle on disk, or gone. */
export async function readClaudeSessionState(
  ref: string
): Promise<SessionState> {
  // A process running it is his live session (or an orphaned run): never a second one beside it, between turns too.
  if (await isSessionOpen(ref)) {
    return "running";
  }
  return transcriptOf(ref) ? "idle" : "gone";
}

/** The hosts of this Mac's loopback, as `URL.hostname` gives them. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Where a frozen copy's Claude turns go (a question case's replay, `scripts/model-replay.ts`): `ANTHROPIC_BASE_URL` when
 * it is on this Mac's loopback, else none: a remote gateway would get the turns and what the reads answered.
 */
export const replayProxyOf = () => {
  const set = process.env.ANTHROPIC_BASE_URL;
  const host = set && isFrozenCopy() ? URL.parse(set)?.hostname : undefined;
  return host && LOOPBACK_HOSTS.includes(host) ? set : undefined;
};

// ---- codex host sessions

/** How long a rollout's open turn counts as his running turn, written to or not. */
const OPEN_FOR = 10 * MIN;

/** Whether a rollout's last turn is open: `task_started` is the last of its turn events (a killed turn leaves one open). */
export const isRolloutTurnOpen = (lines: string[]) =>
  lines
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as { payload?: { type?: string } }];
      } catch {
        return [];
      }
    })
    .findLast((e) =>
      ["task_started", "task_complete", "turn_aborted"].includes(
        e.payload?.type ?? ""
      )
    )?.payload?.type === "task_started";

/** Whether `e` is a file or folder that is not there. */
const isMissing = (e: unknown) => (e as { code?: string }).code === "ENOENT";

/**
 * Whether Codex session `ref` is running his turn (rollout's last turn open and written within `OPEN_FOR`), idle on
 * disk, or gone.
 */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected state
export async function readCodexSessionState(
  ref: string,
  isOwn: boolean
): Promise<SessionState> {
  const home = isOwn ? join(HOME, ".codex") : CODEX_HOME;
  let path: string | undefined;
  try {
    path = new Bun.Glob(`*/*/*/rollout-*-${ref}.jsonl{,.zst}`)
      .scanSync(join(home, "sessions"))
      .next().value;
  } catch (e) {
    if (!isMissing(e)) {
      throw e;
    }
    // no sessions folder yet
  }
  if (!path) {
    return "gone";
  }
  const file = join(home, "sessions", path);
  try {
    if (realTime() - statSync(file).mtimeMs >= OPEN_FOR) {
      return "idle";
    }
    const lines = path.endsWith(".zst")
      ? (() => {
          const all = new TextDecoder()
            .decode(Bun.zstdDecompressSync(readFileSync(file)))
            .split("\n");
          all.pop();
          return all;
        })()
      : linesOf(file);
    return isRolloutTurnOpen(lines) ? "running" : "idle";
  } catch (e) {
    if (isMissing(e)) {
      return "idle";
    }
    throw e;
  }
}
