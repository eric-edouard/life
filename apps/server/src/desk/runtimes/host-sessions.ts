import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { APIFY_KEY_ENV } from "../../apify/backend";
import { AGENT_ACTS_ENV } from "../../core/agent-acts";
import { isMeasuredCopy, MIN, realTime } from "../../core/clock";
import { linesOf } from "../../core/files";
import { log } from "../../core/log";
import { AGENT_ACTS, LIFE_CODE_DIR } from "../../core/paths";
import { cliEnv, HOME } from "../../core/platform";
import { exec, firstLine, readLoginEnv, readProgram } from "../../core/proc";
import {
  claudeExchangesOf,
  codexExchangesOf,
} from "../../core/session-exchanges";
import { settings } from "../../core/settings";
import { readOpenSessionRecords } from "../../host/open-session-records";
import { mailedTo } from "../../host/report";
import { CODEX_HOME } from "../../models/llm";
import { readOwnMailAddresses } from "../../sources/mail";
import {
  SEND_FACTS_ENV,
  SEND_GUARD_HOOK,
  type SendFacts,
  SPENDING_STOPS_ENV,
} from "../send-guard";
import type { Agent } from "./contract";
import { SPENDING_STOPS_DIR } from "./plan-spending";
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
    [SPENDING_STOPS_ENV]: SPENDING_STOPS_DIR,
    [AGENT_ACTS_ENV]: AGENT_ACTS,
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
 * refused, a block reads as a failed command; Codex 0.172, 0.173), so a shell's or an MCP server's result but the door's gets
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

/** The `-c hooks` TOML entry running each hook on `event`. */
const codexHookOf = (
  event: string,
  ...hooks: { command: string; matcher: string }[]
) =>
  `${event}=[${hooks.map((h) => `{matcher=${JSON.stringify(h.matcher)},hooks=[{type="command",command=${JSON.stringify(h.command)}}]}`).join(",")}]`;

/** The inner TOML body of Life's Codex hooks (the send guard before a call; the notice and the guard's act line after it), shared by trust hashing and startup flags. */
export const codexHooksBody = () =>
  `${codexHookOf("PreToolUse", SEND_GUARD_HOOK)},${codexHookOf("PostToolUse", CODEX_NOTICE_HOOK, SEND_GUARD_HOOK)}`;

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
 * names it after a resume or session flag; Life's own warm process is neither. A child naming the id only in a path (a dev server under its scratchpad) is neither.
 * ponytail: a record left by a crash whose pid is reused holds the session until that process ends (a wait, never a loss).
 */
export async function isSessionOpen(ref: string) {
  const own = await readOwnChildren();
  const r = readOpenSessionRecords().get(ref);
  return (
    (r !== undefined && !own.has(r.pid)) ||
    (await isRunByAnother(
      ["-f", `claude.*(--resume|--session-id|-r)[= ]${ref}`],
      own
    ))
  );
}

/** This process's own children: Life's warm sessions (`session-runtime.ts`), never another process holding one. */
async function readOwnChildren() {
  const { stdout } = await exec(["pgrep", "-P", String(process.pid)]);
  return new Set(stdout.split("\n").filter(Boolean).map(Number));
}

/** Whether a process `pgrep args` finds runs, not one of `own` (this process's children, read when not given). */
export async function isRunByAnother(args: string[], own?: Set<number>) {
  const mine = own ?? (await readOwnChildren());
  const { code, stderr, stdout } = await exec(["pgrep", ...args]);
  // 1: no process; anything else (-1: pgrep could not start) is no answer, never "free".
  if (code !== 0 && code !== 1) {
    throw new Error(`pgrep: ${stderr}`);
  }
  return stdout.split("\n").some((pid) => pid.trim() && !mine.has(Number(pid)));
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

/** Claude session `ref`'s exchanges (`claudeExchangesOf`), none when it has no transcript. */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected read
export async function readClaudeExchanges(ref: string) {
  const file = transcriptOf(ref);
  return file ? claudeExchangesOf(linesOf(file)) : [];
}

/** The bytes of a session file read for its folder: Claude's first lines, Codex's first (`session_meta`), both name it early. */
const HEAD_BYTES = 256 * 1024;
const CWD = /"cwd":("(?:[^"\\]|\\.)*")/;

/** The folder the first of `lines` naming one (`"cwd"`, a top-level field: inside text it is escaped) says. */
export const cwdOf = (lines: string[]) => {
  for (const l of lines) {
    const m = CWD.exec(l);
    if (m?.[1]) {
      return JSON.parse(m[1]) as string;
    }
  }
};

/** The folder Claude session `ref` ran in, as its transcript says; none without one. */
export const readClaudeSessionFolder = (ref: string) => {
  const file = transcriptOf(ref);
  return file
    ? cwdOf(readFileSync(file).subarray(0, HEAD_BYTES).toString().split("\n"))
    : undefined;
};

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
  const host = set && isMeasuredCopy() ? URL.parse(set)?.hostname : undefined;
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

/** Codex session `ref`'s rollout file, if Codex wrote one (`.zst` once Codex compressed it). */
function codexRolloutOf(ref: string, isOwn: boolean) {
  const sessions = join(isOwn ? join(HOME, ".codex") : CODEX_HOME, "sessions");
  try {
    const path = new Bun.Glob(`*/*/*/rollout-*-${ref}.jsonl{,.zst}`)
      .scanSync(sessions)
      .next().value;
    return path ? join(sessions, path) : undefined;
  } catch (e) {
    if (!isMissing(e)) {
      throw e;
    }
    // no sessions folder yet
  }
}

/** A rollout's lines, decompressed when Codex compressed it. */
const rolloutLinesOf = (file: string) => {
  if (!file.endsWith(".zst")) {
    return linesOf(file);
  }
  const all = new TextDecoder()
    .decode(Bun.zstdDecompressSync(readFileSync(file)))
    .split("\n");
  all.pop();
  return all;
};

/** The folder Codex session `ref` ran in, as its rollout's `session_meta` says; none without one. */
export const readCodexSessionFolder = (ref: string, isOwn: boolean) => {
  const file = codexRolloutOf(ref, isOwn);
  return file ? cwdOf(rolloutLinesOf(file).slice(0, 1)) : undefined;
};

/** Codex session `ref`'s exchanges (`codexExchangesOf`), none when it has no rollout. */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected read
export async function readCodexExchanges(ref: string, isOwn: boolean) {
  const file = codexRolloutOf(ref, isOwn);
  return file ? codexExchangesOf(rolloutLinesOf(file)) : [];
}

/**
 * Whether Codex session `ref` is running his turn (rollout's last turn open and written within `OPEN_FOR`), idle on
 * disk, or gone.
 */
// biome-ignore lint/suspicious/useAwait: async, so a read that throws is a rejected state
export async function readCodexSessionState(
  ref: string,
  isOwn: boolean
): Promise<SessionState> {
  const file = codexRolloutOf(ref, isOwn);
  if (!file) {
    return "gone";
  }
  try {
    if (realTime() - statSync(file).mtimeMs >= OPEN_FOR) {
      return "idle";
    }
    return isRolloutTurnOpen(rolloutLinesOf(file)) ? "running" : "idle";
  } catch (e) {
    if (isMissing(e)) {
      return "idle";
    }
    throw e;
  }
}
