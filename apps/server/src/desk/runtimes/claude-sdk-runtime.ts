import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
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
import { cliEnv, isOwnLife, WINDOWS } from "../../core/platform";
import { exec, readProgram } from "../../core/proc";
import { contextTokensOf } from "../../models/llm";
import { SEND_GUARD_HOOK, type SendFacts, sendRefusalOf } from "../send-guard";
import {
  CLAUDE_RESULTS,
  claudeOutputOf,
  OUTSIDE_MATCHER,
} from "./claude-result-hook";
import { denyPreToolUse, turnHooksOf } from "./claude-turn-hooks";
import { hostReadsOf, isSecondLifeReading } from "./connector-reads";
import {
  type Agent,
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
  readClaudeExchanges,
  readClaudeSessionFolder,
  readClaudeSessionState,
  readSendFacts,
  replayProxyOf,
} from "./host-sessions";
import { invalidCallsOf } from "./invalid-calls";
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

// Claude Code native runtime over `@anthropic-ai/claude-agent-sdk` (`query()`): one subprocess per session, kept warm
// across its runs (`start`, `send`, `talk`, `keep`; `sessionRuntime`) via streaming input (`AsyncIterable<SDKUserMessage>`).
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

/**
 * The oldest Claude Code the desk runs: it takes the door's servers at `initialize`, their key never in its arguments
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
 * Why Claude Code at `program` can't run agents: its `--version` failing, or a version older than `MIN_CLAUDE_VERSION`;
 * none when it can. Asked again whenever the program changed (an update unblocks it with no restart).
 */
export function readClaudeBlock(program: string) {
  const at = `${program}@${statSync(program, { throwIfNoEntry: false })?.mtimeMs}`;
  const asked = claudeBlocks.get(at);
  if (asked) {
    return asked;
  }
  const block = exec([program, "--version"], { env: cliEnv(), timeout: 5000 })
    .then((r) => {
      if (r.code !== 0) {
        claudeBlocks.delete(at); // a failed ask (a timeout after wake) is asked again, never kept
        return `claude --version failed: ${r.stderr.slice(-200) || r.code}`;
      }
      return isClaudeNewEnough(r.stdout)
        ? undefined
        : `Claude Code ${r.stdout.trim()} is too old: Life needs ${MIN_CLAUDE_VERSION.join(".")} or later, so the door's key never reaches an agent's shell. Update Claude Code.`;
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

/**
 * The `PostToolUse` hook passing outside results through `tool-results.ts`: data with its notice, a long one (past its
 * share of a model of `window` tokens) kept in `dir`.
 */
export function resultHookOf(dir: string, window?: number): HookCallback {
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
          dir,
          window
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
  readBlock?: (program: string) => Promise<string | undefined>;
  readProgram?: (name: string) => string;
}

function claudeMcpServersOf(
  a: Agent,
  reads: ReturnType<typeof hostReadsOf>
): Record<string, McpServerConfig> {
  // Given at `initialize`, never in Claude's arguments or environment (`MIN_CLAUDE_VERSION`).
  const bearer = `Bearer ${a.door.key}`;
  return {
    desk: {
      headers: { Authorization: bearer },
      type: "http",
      url: a.door.url,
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

async function claudeEnvOf(
  a: Agent,
  isOwn: boolean
): Promise<Record<string, string | undefined>> {
  const proxy = isOwn ? undefined : replayProxyOf();
  return {
    ...cliEnv(),
    ...(isOwn ? await loginEnvLess(CLAUDE_ENGINE_KEYS) : {}),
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
  }
): Promise<Options> {
  const { isAsk, isOwn, program, ref, resume, turnHooks } = opts;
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
    env: await claudeEnvOf(a, isOwn),
    extraArgs: {
      name: a.title,
      ...(isOwn && a.isMainSession ? { "disable-slash-commands": null } : {}),
    },
    hooks: {
      PostToolUse: [
        {
          hooks: [resultHookOf(CLAUDE_RESULTS, contextTokensOf("claude"))],
          matcher: OUTSIDE_MATCHER,
        },
        ...(turnHooks ? [{ hooks: [turnHooks.post], matcher: ".*" }] : []),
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
  /** Its end held while a steer may run on (`STEER_RUNS_ON_MS`). */
  held?: Timer;
  /** Its invalid-call stop (`invalid-calls.ts`), on its own thread's results. */
  invalidCalls: ReturnType<typeof invalidCallsOf>;
  /** The runtime has interrupted it (`stopWhy`). */
  isStopping?: boolean;
  /** Each answer's usage by its message id (an answer comes once per block, with the same usage). */
  spent: Map<string, Usage>;
  /** Steers given since its last result: one past its last tool call runs on as a run of its own. */
  steered: number;
  /** Why the runtime stops the turn itself (a tool that keeps being called wrong): it ends failed with this. */
  stopWhy?: string;
  toolTitles: Map<string, string>;
}

/**
 * How long a steered turn's end waits for a run to start: a steer that came after its last tool call runs on as a run of
 * its own (its `init` 12 ms after the result, live, 3 Dec 2026), which is the same turn. ponytail: a window, since the
 * SDK says nothing of a steer it folded in; an SDK echo of the steer would end it.
 */
const STEER_RUNS_ON_MS = 1000;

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
  heard: {
    apiError?: string;
    first: number | null;
    last: number | null;
    stopWhy?: string;
  }
): TurnOutcome {
  if (heard.stopWhy) {
    return {
      end: { ok: false, why: heard.stopWhy },
      isProviderError: false,
      logged: { error: heard.stopWhy },
    };
  }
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
            content?: string | { text?: string; type: string }[];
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
      const text =
        typeof block.content === "string"
          ? block.content
          : (block.content?.find((c) => c.type === "text")?.text ?? "");
      turn.stopWhy ??= turn.invalidCalls(title, Boolean(block.is_error), text);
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
    const outcome = claudeTurnOutcomeOf(msg, turn);
    // A cancelled or stopped turn ends now: no steer runs on after it.
    if (!turn.steered || turn.isCancelled || turn.stopWhy) {
      turn.resolve(outcome);
      return;
    }
    turn.steered = 0;
    turn.held = setTimeout(() => turn.resolve(outcome), STEER_RUNS_ON_MS);
  } else if (msg.type === "system" && msg.subtype === "init" && turn.held) {
    // The steer runs on: the turn ends with that run's result.
    clearTimeout(turn.held);
    turn.held = undefined;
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
    const blocked = await (deps.readBlock ?? readClaudeBlock)(program);
    if (blocked) {
      throw new Error(blocked);
    }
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
          const t = turns.current;
          if (t) {
            handleSdkMessage(msg, t);
          }
          if (t?.stopWhy && !t.isStopping) {
            t.isStopping = true;
            q.interrupt().catch(() => undefined);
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
        invalidCalls: invalidCallsOf(),
        spent: new Map(),
        steered: 0,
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

    /** His words into the running turn at its next step (`priority: "next"`); none once it has ended. */
    // biome-ignore lint/suspicious/useAwait: one shape for every runtime's steer
    const steer = async (text: string) => {
      const turn = turns.current;
      if (!turn || turn.held) {
        return false;
      }
      turn.steered += 1;
      input.push({
        message: { content: text, role: "user" },
        parent_tool_use_id: null,
        priority: "next",
        session_id: ref,
        type: "user",
      });
      return true;
    };

    return {
      close,
      exited,
      inForce: (text: string) => {
        inForce = text;
      },
      prompt,
      ref,
      steer,
      stop,
    };
  };

/** Claude Code's host row (`SessionRow`). */
const claudeSessionRow = (isOwn: boolean): SessionRow => ({
  block: () => readClaudeBlock(readProgram("claude")),
  continueOnMac: isOwn && !WINDOWS ? continueInClaudeApp : undefined,
  link: (ref) => `claude://claude.ai/epitaxy/local_${ref}`,
  listInApp: isOwn && !WINDOWS ? listInClaudeApp : undefined,
  readExchanges: readClaudeExchanges,
  readSessionFolder: readClaudeSessionFolder,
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
