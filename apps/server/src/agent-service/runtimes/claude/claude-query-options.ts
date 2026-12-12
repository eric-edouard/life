import { statSync } from "node:fs";
import type {
  HookCallback,
  McpServerConfig,
  Options,
} from "@anthropic-ai/claude-agent-sdk";
import { cliEnv } from "../../../core/cli-env";
import { clock } from "../../../core/clock";
import { RULES_HEADING } from "../../../core/life-names";
import { exec } from "../../../core/proc";
import { settings } from "../../../core/settings";
import { readClaudeAuthStatus } from "../../../models/runtime-auth";
import { hostReadsOf, isSecondLifeReading } from "../connector-reads";
import type { Agent } from "../contract";
import {
  AGENT_CONTEXT_TOKENS,
  READS_SERVER,
  SILENT_MODEL_MS,
} from "../contract";
import { loginEnvLess, readSendFacts } from "../host-sessions";
import type { SendFacts } from "../send-guard";
import { SEND_GUARD_HOOK, sendRefusalOf } from "../send-guard";
import { pruneResults } from "../tool-results";
import {
  agentActHook,
  CLAUDE_RESULTS,
  OUTSIDE_MATCHER,
  resultHookOf,
} from "./claude-result-hook";
import { replayProxyOf } from "./claude-sessions";
import { denyPreToolUse } from "./claude-turn-hooks";

// The SDK `Options` for one Claude session (`claudeSdkRuntime`'s open): its environment, MCP servers, tools and hooks.
// Security invariant: `sendRefusalOf` runs in `hooks.PreToolUse` (never `canUseTool`, which `bypassPermissions` skips)
// and fails closed on any error.

const CLAUDE_ENGINE_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
];

/**
 * Claude Code's own tools the main session keeps (`Agent.isMainSession`): a shell and a file reader, for his CLIs and a
 * read Claude Code saved to a file. Its ~30 others are about 27k tokens on every request; deep work goes to an agent.
 */
export const MAIN_SESSION_TOOLS = ["Bash", "Read", "WebSearch", "WebFetch"];

/**
 * The oldest Claude Code the agent service runs: it takes the agent tool server's servers at `initialize`, their key never in its arguments
 * or environment, so an agent's shell can't read it. An older one would need the key in `LIFE_DESK_KEY`: refused.
 */
const MIN_CLAUDE_VERSION = [2, 1, 261] as const;

/** A tool's bare name: what follows an allowed prefix in a second Life's session. */
const BARE_TOOL = /^\w+$/;
const SEMVER = /(\d+)\.(\d+)\.(\d+)/;

/** Whether a `claude --version` string is at least `MIN_CLAUDE_VERSION`. */
export function isClaudeNewEnough(versionOutput: string): boolean {
  const m = SEMVER.exec(versionOutput);
  if (!m) {
    return false;
  }
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [rMaj, rMin, rPat] = MIN_CLAUDE_VERSION;
  return (
    maj > rMaj ||
    (maj === rMaj && (min > rMin || (min === rMin && pat >= rPat)))
  );
}

const claudeBlocks = new Map<string, Promise<string | undefined>>();

/**
 * Why Claude Code at `program` can't run agents: its version's block (`readVersionBlock`), or the agent service's login
 * (`desk.claudeLogin`) signed out or on another account than the one named, so no session ever runs on the wrong
 * account (26 Nov 2026: hours of "monthly spend limit" on the wrong one). The login is asked afresh each time (a local
 * read, ~150 ms): at each open and once a poll (`writeRuntimeBlocks`).
 */
export async function readClaudeBlock(program: string, timeout = 5000) {
  const block = await readVersionBlock(program, timeout);
  const login = settings().desk?.claudeLogin;
  if (block || !login) {
    return block;
  }
  return claudeLoginBlockOf(
    await readClaudeAuthStatus(program, login.configDir),
    login
  );
}

/** Why `status` (`readClaudeAuthStatus`) is not `login` signed in, or none. */
export function claudeLoginBlockOf(
  status: { email?: string; loggedIn: boolean },
  login: { configDir: string; email: string }
) {
  if (!status.loggedIn) {
    return `Claude Code is not signed in under ${login.configDir}: sign in there as ${login.email} (\`CLAUDE_CONFIG_DIR=${login.configDir} claude\`, then /login).`;
  }
  return status.email?.toLowerCase() === login.email.toLowerCase()
    ? undefined
    : `Claude Code under ${login.configDir} is signed in as ${status.email ?? "an account with no email"}, not ${login.email}: no agent runs on the wrong account. Sign in there as ${login.email}.`;
}

/**
 * Why Claude Code at `program` is too old or fails `--version`; asked again whenever the program changed (an update
 * unblocks it with no restart). A `--version` that times out (a loaded Mac) is no block, and is asked again.
 */
function readVersionBlock(program: string, timeout: number) {
  const at = `${program}@${statSync(program, { throwIfNoEntry: false })?.mtimeMs}`;
  const asked = claudeBlocks.get(at);
  if (asked) {
    return asked;
  }
  const block = exec([program, "--version"], { env: cliEnv(), timeout })
    .then((r) => {
      if (r.code !== 0) {
        claudeBlocks.delete(at); // a failed ask is asked again, never kept
        return r.timedOut
          ? undefined
          : `claude --version failed: ${r.stderr.slice(-200) || r.code}`;
      }
      return isClaudeNewEnough(r.stdout)
        ? undefined
        : `Claude Code ${r.stdout.trim()} is too old: Life needs ${MIN_CLAUDE_VERSION.join(".")} or later, so the agent tool server's key never reaches an agent's shell. Update Claude Code.`;
    })
    .catch((e) => {
      claudeBlocks.delete(at);
      return `claude --version failed: ${e}`;
    });
  claudeBlocks.set(at, block);
  return block;
}

/**
 * The `PreToolUse` hook enforcing Life's send guard (for `isOwn`) or the second-Life tool prefix allowlist (for
 * `!isOwn`). Runs under `bypassPermissions` and fails closed on any unexpected error.
 */
export function sendGuardHookOf(
  isOwn: boolean,
  facts: SendFacts,
  allowedPrefixes?: string[]
): HookCallback {
  // biome-ignore lint/suspicious/useAwait: SDK HookCallback returns Promise<HookJSONOutput>
  return async (input) => {
    try {
      if (input.hook_event_name !== "PreToolUse") {
        return {};
      }
      if (!isOwn) {
        const name = input.tool_name;
        const ok = (allowedPrefixes ?? []).some(
          (p) => name.startsWith(p) && BARE_TOOL.test(name.slice(p.length))
        );
        return ok
          ? {}
          : denyPreToolUse(
              `This session may only call its registered agent tools (${(allowedPrefixes ?? []).join(", ")}).`
            );
      }
      const why = sendRefusalOf(
        {
          isHelper: input.agent_id !== undefined,
          tool_input: input.tool_input,
          tool_name: input.tool_name,
        },
        facts
      );
      return why === undefined ? {} : denyPreToolUse(why);
    } catch (error) {
      return denyPreToolUse(
        `Life's send guard failed, so this call is refused: ${String(error)}`
      );
    }
  };
}

function claudeMcpServersOf(
  a: Agent,
  reads: ReturnType<typeof hostReadsOf>
): Record<string, McpServerConfig> {
  // Given at `initialize`, never in Claude's arguments or environment (`MIN_CLAUDE_VERSION`).
  const bearer = `Bearer ${a.agentToolConnection.key}`;
  return {
    desk: {
      headers: { Authorization: bearer },
      type: "http",
      url: a.agentToolConnection.url,
    },
    ...(reads
      ? {
          [READS_SERVER]: {
            headers: { Authorization: bearer },
            type: "http",
            url: reads.url,
          },
        }
      : {}),
  };
}

async function readClaudeSessionEnv(
  a: Agent,
  isOwn: boolean
): Promise<Record<string, string | undefined>> {
  const proxy = isOwn ? undefined : replayProxyOf();
  const login = settings().desk?.claudeLogin;
  return {
    ...cliEnv(),
    ...(isOwn ? await loginEnvLess(CLAUDE_ENGINE_KEYS) : {}),
    // The agent service's login (`desk.claudeLogin`), as `readClaudeBlock` checked it.
    ...(login ? { CLAUDE_CONFIG_DIR: login.configDir } : {}),
    // An agent's session compacts past `AGENT_CONTEXT_TOKENS`, in a turn and idle between wakes (Claude Code's own: near
    // 400k in a turn, 200k idle).
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(AGENT_CONTEXT_TOKENS),
    CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: String(AGENT_CONTEXT_TOKENS),
    CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: String(SILENT_MODEL_MS),
    LIFE_DESK_AGENT: a.id,
    ...(isOwn && a.isMainSession
      ? { CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1" }
      : {}),
    ...(isOwn
      ? {}
      : {
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
          CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          ...(proxy ? { ANTHROPIC_BASE_URL: proxy } : {}),
        }),
  };
}

/** Builds the SDK `Options` for one Claude session (`open`). Pure aside from login env / version lookup. */
export async function readClaudeQueryOptions(
  a: Agent,
  opts: {
    isAsk?: boolean;
    /** Life's own compaction run (`Runtime.compact`): the one process that may run a slash command, `/compact`. */
    isCompact?: boolean;
    isOwn: boolean;
    program: string;
    ref: string;
    resume?: string;
    /** The connection's own hooks on the running turn (`turnHooksOf`): its spending stop, his context again. */
    turnHooks?: { post: HookCallback; pre: HookCallback };
    /** The running model's window in tokens (`windowOfSession`). */
    windowOf?: () => Promise<number | undefined>;
  }
): Promise<Options> {
  const { isAsk, isCompact, isOwn, program, ref, resume, turnHooks, windowOf } =
    opts;
  const reads = hostReadsOf(a, isOwn);
  const allowedPrefixes = isOwn
    ? undefined
    : [
        "mcp__desk__",
        ...(isSecondLifeReading() ? [`mcp__${READS_SERVER}__`] : []),
      ];
  const facts = isOwn ? readSendFacts() : { ownAddresses: [], postRepos: [] };
  const hook = sendGuardHookOf(isOwn, facts, allowedPrefixes);
  pruneResults(CLAUDE_RESULTS, clock().getTime());
  return {
    cwd: a.folder,
    env: await readClaudeSessionEnv(a, isOwn),
    extraArgs: {
      name: a.title,
      // His words never run a command; only Life's own compaction prompts `/compact`.
      ...(isOwn && a.isMainSession && !isCompact
        ? { "disable-slash-commands": null }
        : {}),
    },
    hooks: {
      PostToolUse: [
        {
          hooks: [resultHookOf(CLAUDE_RESULTS, windowOf)],
          matcher: OUTSIDE_MATCHER,
        },
        ...(turnHooks ? [{ hooks: [turnHooks.post], matcher: ".*" }] : []),
        ...(isOwn ? [{ hooks: [agentActHook], matcher: ".*" }] : []),
      ],
      PreToolUse: [
        { hooks: [hook], matcher: SEND_GUARD_HOOK.matcher },
        ...(turnHooks ? [{ hooks: [turnHooks.pre], matcher: ".*" }] : []),
      ],
    },
    includePartialMessages: true,
    mcpServers: claudeMcpServersOf(a, reads),
    mcpServersDelivery: "initialize",
    pathToClaudeCodeExecutable: program,
    stderr: (data: string) => {
      process.stderr.write(data);
    },
    ...(a.model ? { model: a.model } : {}),
    ...(a.effort ? { effort: a.effort as Options["effort"] } : {}),
    ...(resume ? { resume } : { sessionId: ref }),
    ...(a.rules
      ? {
          systemPrompt: {
            append: `${RULES_HEADING}\n\n${a.rules}`,
            preset: "claude_code" as const,
            type: "preset" as const,
            ...(isAsk ? { snapshot: false } : {}),
          },
        }
      : {}),
    ...(isOwn
      ? {
          allowDangerouslySkipPermissions: true,
          permissionMode: "bypassPermissions" as const,
          // The main session reads none of his own Claude settings (his plugins' hooks cost ~18 s a fresh session
          // and rewrote Life's results; 6 Dec 2026): his login stays (`CLAUDE_CONFIG_DIR`).
          ...(a.isMainSession
            ? {
                settingSources: [],
                strictMcpConfig: true,
                tools: MAIN_SESSION_TOOLS,
              }
            : {}),
        }
      : {
          allowedTools: [
            "mcp__desk",
            ...(isSecondLifeReading() ? [`mcp__${READS_SERVER}`] : []),
          ],
          permissionMode: "default" as const,
          settingSources: [],
          strictMcpConfig: true,
          tools: [],
        }),
  };
}
