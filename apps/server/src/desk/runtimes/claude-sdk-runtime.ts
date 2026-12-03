import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  type HookCallback,
  type McpServerConfig,
  type Options,
  type Query,
  query,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { clock } from "../../core/clock";
import { errorOf, fromModel } from "../../core/log-line";
import { RULES_HEADING } from "../../core/names";
import { LIFE_STATE_DIR } from "../../core/paths";
import { cliEnv, isOwnLife, WINDOWS } from "../../core/platform";
import { exec, readProgram } from "../../core/proc";
import { SEND_GUARD_HOOK, type SendFacts, sendRefusalOf } from "../send-guard";
import { denyPreToolUse, turnHooksOf } from "./claude-turn-hooks";
import { isSecondLifeReading } from "./connector-reads-server";
import {
  type Agent,
  DOOR_KEY_ENV,
  READS_SERVER,
  type Run,
  type Runtime,
  SILENT_MODEL_MS,
  type Update,
  type Usage,
} from "./contract";
import {
  continueInClaudeApp,
  listInClaudeApp,
  loginEnvLess,
  readClaudeSessionState,
  readCliBlock,
  readSendFacts,
  readsStdioOf,
  replayProxyOf,
} from "./host-sessions";
import { providerPause } from "./provider-pause";
import {
  type ActiveTurnBase,
  EXIT_WITHIN_MS,
  LAUNCH_WITHIN_MS,
  type Open,
  type SessionRow,
  sessionRuntime,
  type TurnOutcome,
  turnSlot,
  withinLaunch,
} from "./session-runtime";
import { inTurnSpendingStop } from "./spending-in-turn";
import { pruneResults, resultTextOf } from "./tool-results";

// Claude Code native runtime over `@anthropic-ai/claude-agent-sdk` (`query()`): one subprocess per turn (`start`,
// `send`), or kept open across prompts (`talk`, `keep`) via streaming input (`AsyncIterable<SDKUserMessage>`).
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
export const MAIN_SESSION_TOOLS = ["Bash", "Read"];

/** Minimum Claude Code CLI version that supports `mcpServersDelivery: "initialize"`. */
const MIN_INIT_MCP_VERSION = [2, 1, 261] as const;

/** A tool's bare name: what follows an allowed prefix in a second Life's session. */
const BARE_TOOL = /^\w+$/;
const SEMVER = /(\d+)\.(\d+)\.(\d+)/;

/** Whether a `claude --version` string is at least `2.1.261` (`mcpServersDelivery: "initialize"`). */
export function supportsInitializeMcpVersion(versionOutput: string): boolean {
  const m = SEMVER.exec(versionOutput);
  if (!m) {
    return false;
  }
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const [rMaj, rMin, rPat] = MIN_INIT_MCP_VERSION;
  return (
    maj > rMaj ||
    (maj === rMaj && (min > rMin || (min === rMin && pat >= rPat)))
  );
}

const initMcpSupport = new Map<string, Promise<boolean>>();

/** Cached check of whether `program` supports `mcpServersDelivery: "initialize"`. */
function supportsInitializeMcp(program: string): Promise<boolean> {
  const cached = initMcpSupport.get(program);
  if (cached) {
    return cached;
  }
  const check = exec([program, "--version"], {
    env: cliEnv(),
    timeout: 5000,
  })
    .then((r) =>
      r.code === 0 ? supportsInitializeMcpVersion(r.stdout) : false
    )
    .catch(() => false);
  initMcpSupport.set(program, check);
  return check;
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
              `This session may only call its door tools (${(allowedPrefixes ?? []).join(", ")}).`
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
      return why ? denyPreToolUse(why) : {};
    } catch (error) {
      return denyPreToolUse(
        `Life's send guard failed, so this call is refused: ${String(error)}`
      );
    }
  };
}

/** Where Claude's long outside results are kept (`tool-results.ts`), a day each. */
const CLAUDE_RESULTS = join(LIFE_STATE_DIR, "desk", "claude-results");

/** The tools whose output `resultHookOf` rewrites: the shell, the web, and MCP servers. */
const OUTSIDE_MATCHER = "Bash|WebFetch|WebSearch|mcp__.*";

/** A WebSearch result as Claude gives it: summaries, and each search's titles and links. */
type SearchResult = string | { content?: { title?: string; url?: string }[] };

/**
 * `output` of Claude's `tool` with its text rewritten, in the tool's own shape (Claude ignores any other, the spike of
 * 3 Dec 2026), or none when `rewrite` leaves it as it is.
 */
export function claudeOutputOf(
  tool: string,
  output: unknown,
  rewrite: (text: string) => string | undefined
): unknown {
  if (tool === "Bash") {
    const o = output as { isImage?: boolean; stderr?: string; stdout?: string };
    const text =
      !o.isImage && rewrite([o.stdout, o.stderr].filter(Boolean).join("\n"));
    return text ? { ...o, stderr: "", stdout: text } : undefined;
  }
  if (tool === "WebFetch") {
    const o = output as { result?: string };
    const text = rewrite(o.result ?? "");
    return text ? { ...o, result: text } : undefined;
  }
  if (tool === "WebSearch") {
    const o = output as { results?: SearchResult[] };
    const text = rewrite(
      (o.results ?? [])
        .map((r) =>
          typeof r === "string"
            ? r
            : (r.content ?? []).map((c) => `${c.title} ${c.url}`).join("\n")
        )
        .join("\n\n")
    );
    return text ? { ...o, results: [text] } : undefined;
  }
  if (Array.isArray(output)) {
    const parts = output as { text?: string; type: string }[];
    const text = rewrite(
      parts
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("\n")
    );
    return text
      ? [{ text, type: "text" }, ...parts.filter((p) => p.type !== "text")]
      : undefined;
  }
}

/** The `PostToolUse` hook passing outside results through `tool-results.ts`: data with its notice, a long one kept in `dir`. */
export function resultHookOf(dir: string): HookCallback {
  // biome-ignore lint/suspicious/useAwait: SDK HookCallback returns Promise<HookJSONOutput>
  return async (input) => {
    if (input.hook_event_name !== "PostToolUse") {
      return {};
    }
    const output = claudeOutputOf(
      input.tool_name,
      input.tool_response,
      (text) =>
        resultTextOf(
          { text, toolCallId: input.tool_use_id, toolName: input.tool_name },
          dir
        )
    );
    return output === undefined
      ? {}
      : {
          hookSpecificOutput: {
            hookEventName: "PostToolUse" as const,
            updatedToolOutput: output,
          },
        };
  };
}

export interface ClaudeSdkDeps {
  query?: typeof query;
  readProgram?: (name: string) => string;
  supportsInitialize?: (program: string) => Promise<boolean>;
}

function claudeMcpServersOf(
  a: Agent,
  reads: ReturnType<typeof readsStdioOf>,
  isMcpArgv: boolean
): Record<string, McpServerConfig> {
  return {
    desk: {
      headers: {
        Authorization: isMcpArgv
          ? `Bearer \${${DOOR_KEY_ENV}}`
          : `Bearer ${a.door.key}`,
      },
      type: "http",
      url: a.door.url,
    },
    ...(reads
      ? {
          [READS_SERVER]: {
            args: reads.args,
            command: reads.command,
            env: reads.env,
            type: "stdio",
          },
        }
      : {}),
  };
}

async function claudeEnvOf(
  a: Agent,
  isOwn: boolean,
  isMcpArgv: boolean,
  reads: ReturnType<typeof readsStdioOf>
): Promise<Record<string, string | undefined>> {
  const proxy = isOwn ? undefined : replayProxyOf();
  return {
    ...cliEnv(),
    ...(isOwn ? await loginEnvLess(CLAUDE_ENGINE_KEYS) : {}),
    ...(reads ? reads.processEnv : {}),
    CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS: String(SILENT_MODEL_MS),
    LIFE_DESK_AGENT: a.id,
    ...(isMcpArgv ? { [DOOR_KEY_ENV]: a.door.key } : {}),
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
export async function claudeQueryOptionsOf(
  a: Agent,
  opts: {
    isAsk?: boolean;
    isOwn: boolean;
    program: string;
    ref: string;
    resume?: string;
    /** The connection's own hooks on the running turn (`turnHooksOf`): its spending stop, his context again. */
    turnHooks?: { post: HookCallback; pre: HookCallback };
    useInitializeMcp: boolean;
  }
): Promise<Options> {
  const { isAsk, isOwn, program, ref, resume, turnHooks, useInitializeMcp } =
    opts;
  const isMcpArgv = !useInitializeMcp;
  const reads = readsStdioOf(a, isOwn, isMcpArgv);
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
    env: await claudeEnvOf(a, isOwn, isMcpArgv, reads),
    extraArgs: {
      name: a.title,
      ...(isOwn && a.isMainSession ? { "disable-slash-commands": null } : {}),
    },
    hooks: {
      PostToolUse: [
        { hooks: [resultHookOf(CLAUDE_RESULTS)], matcher: OUTSIDE_MATCHER },
        ...(turnHooks ? [{ hooks: [turnHooks.post], matcher: ".*" }] : []),
      ],
      PreToolUse: [
        { hooks: [hook], matcher: SEND_GUARD_HOOK.matcher },
        ...(turnHooks ? [{ hooks: [turnHooks.pre], matcher: ".*" }] : []),
      ],
    },
    includePartialMessages: true,
    mcpServers: claudeMcpServersOf(a, reads, isMcpArgv),
    mcpServersDelivery: useInitializeMcp ? "initialize" : "argv",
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
          ...(a.isMainSession
            ? { strictMcpConfig: true, tools: MAIN_SESSION_TOOLS }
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

/** A minimal single-consumer async queue for streaming `SDKUserMessage` prompts to `query()`. */
function userMessageQueue() {
  const queued: SDKUserMessage[] = [];
  let waiting: ((r: IteratorResult<SDKUserMessage>) => void) | undefined;
  let isClosed = false;
  const iterable: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next() {
        const next = queued.shift();
        if (next) {
          return Promise.resolve({ done: false, value: next });
        }
        if (isClosed) {
          return Promise.resolve({ done: true, value: undefined });
        }
        return new Promise((resolve) => {
          waiting = resolve;
        });
      },
    }),
  };
  return {
    end() {
      isClosed = true;
      waiting?.({ done: true, value: undefined });
      waiting = undefined;
    },
    iterable,
    push(msg: SDKUserMessage) {
      if (isClosed) {
        return;
      }
      if (waiting) {
        const r = waiting;
        waiting = undefined;
        r({ done: false, value: msg });
      } else {
        queued.push(msg);
      }
    },
  };
}

interface ActiveTurn extends ActiveTurnBase {
  /** The last API error an answer of the turn carried (`SDKAssistantMessage.error`). */
  apiError?: string;
  /** The main thread's tool calls so far (`IN_FORCE_EVERY`). */
  calls: number;
  /** Each answer's usage by its message id (an answer comes once per block, with the same usage). */
  spent: Map<string, Usage>;
  toolTitles: Map<string, string>;
}

/** Claude's answer errors that are its provider's: the account, the plan's limits, an overload, the API's own fault. */
const CLAUDE_PROVIDER_ERRORS = new Set([
  "account_on_hold",
  "authentication_failed",
  "billing_error",
  "cloud_credential_error",
  "oauth_org_not_allowed",
  "overloaded",
  "rate_limit",
  "server_error",
]);

/** Claude's turn endings that are its provider's (`terminal_reason`); max turns, a budget, a prompt too long are not. */
const CLAUDE_PROVIDER_ENDS = new Set([
  "api_error",
  "blocking_limit",
  "rapid_refill_breaker",
]);

export function claudeTurnOutcomeOf(
  msg: SDKResultMessage,
  heard: { apiError?: string; first: number | null; last: number | null }
): TurnOutcome {
  const u = msg.usage;
  const usage: Usage | undefined = u
    ? {
        contextFirst: heard.first,
        contextLast: heard.last,
        tokensCached: u.cache_read_input_tokens ?? 0,
        tokensIn: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        tokensOut: u.output_tokens ?? 0,
      }
    : undefined;
  if (msg.subtype === "success" && !msg.is_error) {
    return { end: { ok: true, usage }, isProviderError: false, logged: {} };
  }
  const why =
    msg.subtype === "success"
      ? msg.result || "error"
      : msg.errors.join("; ") || msg.subtype;
  return {
    end: { ok: false, why },
    isProviderError:
      CLAUDE_PROVIDER_ERRORS.has(heard.apiError ?? "") ||
      CLAUDE_PROVIDER_ENDS.has(msg.terminal_reason ?? ""),
    logged: { error: why },
  };
}

function handleStreamEvent(
  ev: {
    content_block?: {
      id?: string;
      name?: string;
      type?: string;
    };
    delta?: { text?: string; thinking?: string; type?: string };
    type?: string;
  },
  turn: ActiveTurn
) {
  if (
    ev.type === "content_block_start" &&
    ev.content_block?.type === "tool_use"
  ) {
    // Full `input` arrives on the completed `assistant` `tool_use` block; mark begun here and emit `working` there.
    turn.onBegun();
    if (ev.content_block.id && ev.content_block.name) {
      turn.toolTitles.set(ev.content_block.id, ev.content_block.name);
    }
    return;
  }
  if (ev.type !== "content_block_delta") {
    return;
  }
  if (ev.delta?.type === "text_delta" && ev.delta.text) {
    turn.onBegun();
    turn.onUpdate?.({ kind: "words", text: ev.delta.text });
  } else if (ev.delta?.type === "thinking_delta") {
    turn.onBegun();
    turn.onUpdate?.({ kind: "thinking" });
  }
}

function handleAssistantMessage(message: unknown, turn: ActiveTurn) {
  turn.onBegun();
  const msg = message as
    | {
        id?: string;
        content?: {
          id?: string;
          input?: unknown;
          name?: string;
          type?: string;
        }[];
        usage?: {
          cache_creation_input_tokens?: number;
          cache_read_input_tokens?: number;
          input_tokens?: number;
          output_tokens?: number;
        };
      }
    | undefined;
  if (Array.isArray(msg?.content)) {
    for (const block of msg.content) {
      if (block.type === "tool_use" && block.id && block.name) {
        turn.toolTitles.set(block.id, block.name);
        turn.onUpdate?.({
          args: block.input,
          id: block.id,
          kind: "working",
          state: "in_progress",
          title: block.name,
        });
      }
    }
  }
  if (msg?.usage) {
    usageHeard(turn, msg.id ?? crypto.randomUUID(), msg.usage);
  }
}

/** An answer's `usage` (Claude's API counts): its spend so far, and the context it filled. */
function usageHeard(
  turn: ActiveTurn,
  id: string,
  u: {
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
  }
) {
  turn.spent.set(id, {
    contextFirst: null,
    contextLast: null,
    tokensCached: u.cache_read_input_tokens ?? 0,
    tokensIn: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
    tokensOut: u.output_tokens ?? 0,
  });
  const used =
    (u.input_tokens ?? 0) +
    (u.cache_read_input_tokens ?? 0) +
    (u.cache_creation_input_tokens ?? 0);
  if (used > 0) {
    turn.first ??= used;
    turn.last = used;
  }
}

function handleUserToolResults(message: unknown, turn: ActiveTurn) {
  const content = (
    message as
      | {
          content?: {
            is_error?: boolean;
            tool_use_id?: string;
            type?: string;
          }[];
        }
      | undefined
  )?.content;
  if (!Array.isArray(content)) {
    return;
  }
  for (const block of content) {
    const title =
      block.type === "tool_result" && block.tool_use_id
        ? turn.toolTitles.get(block.tool_use_id)
        : undefined;
    if (title !== undefined && block.tool_use_id) {
      turn.onUpdate?.({
        id: block.tool_use_id,
        kind: "working",
        state: block.is_error ? "failed" : "completed",
        title,
      });
    }
  }
}

function handleSdkMessage(msg: SDKMessage, turn: ActiveTurn) {
  if (msg.type === "stream_event" && msg.parent_tool_use_id === null) {
    handleStreamEvent(msg.event as never, turn);
  } else if (msg.type === "assistant" && msg.parent_tool_use_id === null) {
    turn.apiError = msg.error;
    handleAssistantMessage(msg.message, turn);
  } else if (msg.type === "user" && msg.parent_tool_use_id === null) {
    handleUserToolResults(msg.message, turn);
  } else if (msg.type === "result") {
    turn.resolve(claudeTurnOutcomeOf(msg, turn));
  }
}

const openOf =
  (
    isOwn: boolean,
    launchWithin: number,
    pause: ReturnType<typeof providerPause>,
    deps: ClaudeSdkDeps
  ): Open =>
  async (a, resume, opening, isAsk) => {
    const program = (deps.readProgram ?? readProgram)("claude");
    const useInitializeMcp = await (
      deps.supportsInitialize ?? supportsInitializeMcp
    )(program);
    const ref = resume ?? randomUUID();
    const spending = inTurnSpendingStop(a.door);
    let inForce = "";
    const turns = turnSlot<ActiveTurn>(a, isAsk, pause);
    const options = await claudeQueryOptionsOf(a, {
      isAsk,
      isOwn,
      program,
      ref,
      resume,
      turnHooks: turnHooksOf(
        a,
        () => turns.current,
        () => inForce,
        spending,
        () => {
          q.interrupt().catch(() => undefined);
        }
      ),
      useInitializeMcp,
    });
    const input = userMessageQueue();
    const q: Query = (deps.query ?? query)({
      options,
      prompt: input.iterable,
    });
    opening.kill = () => {
      opening.isKilled = true;
      input.end();
      q.close();
    };
    if (opening.isKilled) {
      input.end();
      q.close();
      throw new Error("session closed while opening");
    }

    await withinLaunch(q.initializationResult(), "Claude", launchWithin, () => {
      input.end();
      q.close();
    });

    const exited = (async () => {
      try {
        for await (const msg of q) {
          if (turns.current) {
            handleSdkMessage(msg, turns.current);
          }
        }
      } catch (error) {
        turns.current?.resolve({
          end: { ok: false, why: (error as Error).message || String(error) },
          isProviderError: false,
          logged: errorOf(fromModel(error)),
        });
      } finally {
        turns.current?.resolve({
          end: { ok: false, why: "Claude exited before finishing the turn" },
          isProviderError: false,
          logged: { error: "exited" },
        });
      }
    })();

    const prompt = (message: string, onUpdate?: (u: Update) => void): Run => {
      spending.begin();
      const { begun, ended } = turns.begin(onUpdate, {
        calls: 0,
        spent: new Map(),
        toolTitles: new Map(),
      });
      input.push({
        message: { content: message, role: "user" },
        parent_tool_use_id: null,
        session_id: ref,
        type: "user",
      });
      return { begun, ended };
    };

    const stop = async () => {
      if (!turns.current) {
        return;
      }
      turns.cancel();
      await q.interrupt().catch(() => undefined);
      const kill = setTimeout(() => {
        input.end();
        q.close();
      }, EXIT_WITHIN_MS);
      await turns.ended?.finally(() => clearTimeout(kill));
    };

    const close = async () => {
      input.end();
      q.close();
      await Promise.race([exited, Bun.sleep(EXIT_WITHIN_MS)]);
    };

    return {
      close,
      exited,
      inForce: (text: string) => {
        inForce = text;
      },
      prompt,
      ref,
      stop,
    };
  };

/** Claude Code's host row (`SessionRow`). */
const claudeSessionRow = (isOwn: boolean): SessionRow => ({
  block: () => readCliBlock("claude"),
  continueOnMac: isOwn && !WINDOWS ? continueInClaudeApp : undefined,
  link: (ref) => `claude://claude.ai/epitaxy/local_${ref}`,
  listInApp: isOwn && !WINDOWS ? listInClaudeApp : undefined,
  readSessionState: readClaudeSessionState,
});

/** Claude Code as a native runtime over `@anthropic-ai/claude-agent-sdk`. */
export const claudeSdkRuntime = (
  isOwn = isOwnLife(),
  launchWithin = LAUNCH_WITHIN_MS,
  keepWarm?: number,
  deps: ClaudeSdkDeps = {}
): Runtime => {
  const pause = providerPause("claude");
  return {
    ...sessionRuntime(
      claudeSessionRow(isOwn),
      openOf(isOwn, launchWithin, pause, deps),
      keepWarm
    ),
    paused: pause.block,
  };
};
