import { randomUUID } from "node:crypto";
import type {
  Query,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { errorOf, fromModel } from "../../../core/log-line";
import { isOwnLife, WINDOWS } from "../../../core/platform";
import { readProgram } from "../../../core/proc";
import { isDeskInHisClaudeApp } from "../../../core/settings";
import type { Runtime, Update, Usage } from "../contract";
import { invalidCallsOf } from "../invalid-calls";
import { providerPause } from "../provider-pause";
import type {
  ActiveTurnBase,
  Open,
  SessionRow,
  TurnSlotOutcome,
} from "../session-runtime";
import {
  EXIT_WITHIN_MS,
  LAUNCH_WITHIN_MS,
  sessionRuntime,
  turnSlot,
  withinLaunch,
} from "../session-runtime";
import { inTurnSpendingStop } from "../spending-in-turn";
import { claudeQueryOptionsOf, readClaudeBlock } from "./claude-query-options";
import { windowOfSession } from "./claude-result-hook";
import {
  continueInClaudeApp,
  listInClaudeApp,
  readClaudeExchanges,
  readClaudeSessionFolder,
  readClaudeSessionState,
} from "./claude-sessions";
import { turnHooksOf } from "./claude-turn-hooks";

// Claude Code native runtime over `@anthropic-ai/claude-agent-sdk` (`query()`): one subprocess per session, kept warm
// across its runs (`start`, `send`, `talk`, `keep`; `sessionRuntime`) via streaming input (`AsyncIterable<SDKUserMessage>`).
// Security invariant: `sendRefusalOf` runs in `hooks.PreToolUse` (never `canUseTool`, which `bypassPermissions` skips)
// and fails closed on any error.

export interface ClaudeSdkDeps {
  query?: typeof query;
  readBlock?: (program: string) => Promise<string | undefined>;
  readProgram?: (name: string) => string;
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
  /** A steered turn's earlier runs' usage (its result held, then run on): added to its last run's. */
  carried?: Usage;
  /** Its context size at its first and last model call. */
  first: number | null;
  /** Its end held while a steer may run on (`STEER_RUNS_ON_MS`). */
  held?: Timer;
  /** Its invalid-call stop (`invalid-calls.ts`), on its own thread's results. */
  invalidCalls: ReturnType<typeof invalidCallsOf>;
  /** A compaction wrote its boundary in this turn (`compact_boundary`). */
  isCompacted?: boolean;
  /** The runtime has interrupted it (`stopWhy`). */
  isStopping?: boolean;
  last: number | null;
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

/** A result's usage, its turn's earlier runs' (`carried`, a steer's run-on) added. */
function resultUsageOf(
  u: SDKResultMessage["usage"],
  heard: { carried?: Usage; first: number | null; last: number | null }
): Usage {
  const c = heard.carried;
  return {
    contextFirst: heard.first,
    contextLast: heard.last,
    tokensCached: (u.cache_read_input_tokens ?? 0) + (c?.tokensCached ?? 0),
    tokensIn:
      (u.input_tokens ?? 0) +
      (u.cache_creation_input_tokens ?? 0) +
      (c?.tokensIn ?? 0),
    tokensOut: (u.output_tokens ?? 0) + (c?.tokensOut ?? 0),
  };
}

/**
 * What a turn that ended with no result spent so far: its answers' usage (`spent`, across every run of a steered turn), or
 * its earlier runs' when no answer came since; none when it spent nothing.
 */
function spentSoFarOf(turn: ActiveTurn): Usage | undefined {
  const answers = [...turn.spent.values()];
  if (answers.length === 0) {
    return turn.carried;
  }
  const sum = (k: "tokensCached" | "tokensIn" | "tokensOut") =>
    answers.reduce((n, u) => n + u[k], 0);
  return {
    contextFirst: turn.first,
    contextLast: turn.last,
    tokensCached: sum("tokensCached"),
    tokensIn: sum("tokensIn"),
    tokensOut: sum("tokensOut"),
  };
}

export function claudeTurnOutcomeOf(
  msg: SDKResultMessage,
  heard: {
    apiError?: string;
    carried?: Usage;
    first: number | null;
    last: number | null;
    stopWhy?: string;
  }
): TurnSlotOutcome {
  // A failed end keeps what was spent: its turn records it as any (#1656).
  const usage = msg.usage && resultUsageOf(msg.usage, heard);
  if (heard.stopWhy) {
    return {
      end: { ok: false, usage, why: heard.stopWhy },
      isProviderError: false,
      logged: { error: heard.stopWhy },
    };
  }
  if (msg.subtype === "success" && !msg.is_error) {
    return { end: { ok: true, usage }, isProviderError: false, logged: {} };
  }
  const why =
    msg.subtype === "success"
      ? msg.result || "error"
      : msg.errors.join("; ") || msg.subtype;
  return {
    end: { ok: false, usage, why },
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
    message?: { id?: string };
    type?: string;
  },
  turn: ActiveTurn
) {
  if (ev.type === "message_start") {
    turn.step = ev.message?.id;
    return;
  }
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
    turn.carried = outcome.end.usage;
    turn.held = setTimeout(() => turn.resolve(outcome), STEER_RUNS_ON_MS);
  } else if (msg.type === "system") {
    handleSystemMessage(msg, turn);
  }
}

/** Claude's own word on the turn: a compaction's boundary or failure, a steer's run starting. */
function handleSystemMessage(
  msg: Extract<SDKMessage, { type: "system" }>,
  turn: ActiveTurn
) {
  if (msg.subtype === "compact_boundary") {
    turn.isCompacted = true;
  } else if (msg.subtype === "status" && msg.compact_result === "failed") {
    turn.stopWhy ??= msg.compact_error || "the compaction failed";
  } else if (msg.subtype === "init" && turn.held) {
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
  async (a, resume, opening, isAsk, isCompact) => {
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
      isCompact,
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
      windowOf: windowOfSession(() => q),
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
        const t = turns.current;
        t?.resolve({
          end: {
            ok: false,
            usage: spentSoFarOf(t),
            why: (error as Error).message || String(error),
          },
          isProviderError: false,
          logged: errorOf(fromModel(error)),
        });
      } finally {
        const t = turns.current;
        t?.resolve({
          end: {
            ok: false,
            usage: spentSoFarOf(t),
            why: "Claude exited before finishing the turn",
          },
          isProviderError: false,
          logged: { error: "exited" },
        });
      }
    })();

    const prompt = (message: string, onUpdate?: (u: Update) => void) => {
      spending.begin();
      const { begun, ended, step, turn } = turns.begin(onUpdate, {
        calls: 0,
        first: null,
        invalidCalls: invalidCallsOf(),
        last: null,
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
      return { begun, ended, step, turn };
    };

    /** Claude's own compaction (`/compact`), only on a process opened for it (`isCompact`): one that wrote no boundary did not compact. */
    const compact = async () => {
      const { ended, turn } = prompt("/compact");
      const end = await ended;
      if (!(end.ok && turn.isCompacted)) {
        throw new Error(end.why ?? "it did not compact");
      }
      return end.usage;
    };

    const stop = async () => {
      if (!turns.current) {
        return;
      }
      turns.cancel();
      // Counted from the stop: an interrupt Claude never answers still ends it within `EXIT_WITHIN_MS`.
      const kill = setTimeout(() => {
        input.end();
        q.close();
      }, EXIT_WITHIN_MS);
      q.interrupt().catch(() => undefined);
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
      ...(isCompact ? { compact } : {}),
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
  canCompact: true,
  continueOnMac: isOwn && !WINDOWS ? continueInClaudeApp : undefined,
  // His app opens the link only when it sees the desk's sessions; else no link, as pi's.
  link: (ref) =>
    isDeskInHisClaudeApp() ? `claude://claude.ai/epitaxy/local_${ref}` : "",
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
