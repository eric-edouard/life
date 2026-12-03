import { errorOf, fromModel } from "../../core/log-line";
import { RULES_HEADING } from "../../core/names";
import { isOwnLife } from "../../core/platform";
import { readProgram } from "../../core/proc";
import { CODEX_AGENT_OFF, CODEX_HOME, CODEX_OFF } from "../../models/llm";
import { hostReadsOf } from "./connector-reads-server";
import {
  type Agent,
  IN_FORCE_EVERY,
  READS_SERVER,
  type Run,
  type Runtime,
  type Update,
  type Usage,
} from "./contract";
import {
  codexHooksBody,
  guardEnv,
  loginEnvLess,
  readCliBlock,
  readCodexHooksTrust,
  readCodexSessionState,
} from "./host-sessions";
import { isProviderFailure, providerPause } from "./provider-pause";
import {
  type ActiveTurnBase,
  LAUNCH_WITHIN_MS,
  type Open,
  type SessionRow,
  sessionRuntime,
  spawnFor,
  turnSlot,
  withinLaunch,
} from "./session-runtime";
import { inTurnSpendingStop, runningUsdOf } from "./spending-in-turn";

// Codex native runtime over per-turn `codex app-server` (JSON-RPC 2.0 over stdio NDJSON): one process per turn
// (`start`, `send`) via `spawnFor` (which sets `LIFE_DESK_AGENT` for per-agent resource accounting), or kept open
// across prompts (`talk`, `keep`). Passes Life's send guard + trust via startup `-c hooks=...` so `CODEX_GUARD_KEY`
// matches, `a.rules` via native `developerInstructions`, and `mcp_servers` on both `thread/start` and `thread/resume`.

const CODEX_ENGINE_KEYS = ["CODEX_API_KEY", "OPENAI_API_KEY"];

/**
 * A second Life's Codex isolation config: runs under `CODEX_HOME` (Life's own Codex home, none of his `~/.codex`),
 * with agent/extra features, project docs, skills and web search disabled.
 */
export const SECOND_LIFE_CODEX = {
  features: Object.fromEntries(
    [...CODEX_OFF, ...CODEX_AGENT_OFF].map((f) => [f, false])
  ),
  project_doc_max_bytes: 0,
  skills: { bundled: { enabled: false }, include_instructions: false },
  web_search: "disabled",
};

/** Formats Life's hooks (the send guard, the outside-result notice) + `hooks.state` for `codex app-server -c hooks=...` so `CODEX_GUARD_KEY` matches. */
export function codexHooksArgOf(
  trust: Record<string, { trusted_hash?: string }>
) {
  const state = Object.entries(trust)
    .map(
      ([k, v]) =>
        `${JSON.stringify(k)}={trusted_hash=${JSON.stringify(v.trusted_hash)}}`
    )
    .join(",");
  return `hooks={${codexHooksBody()},state={${state}}}`;
}

export interface CodexAppDeps {
  readCodexHooksTrust?: (
    program: string
  ) => Promise<Record<string, { trusted_hash?: string }>>;
  readProgram?: (name: string) => string;
}

/** Builds the spawn command, env, and thread config/params for one `codex app-server` session. */
export async function codexSessionSpecOf(
  a: Agent,
  isOwn: boolean,
  deps: CodexAppDeps = {}
) {
  const program = (deps.readProgram ?? readProgram)("codex");
  const reads = hostReadsOf(a, isOwn);
  const mcpServers: Record<string, unknown> = {
    desk: {
      http_headers: { Authorization: `Bearer ${a.door.key}` },
      url: a.door.url,
    },
    ...(reads
      ? {
          [READS_SERVER]: {
            http_headers: { Authorization: `Bearer ${reads.key}` },
            url: reads.url,
          },
        }
      : {}),
  };
  const command = [
    program,
    "app-server",
    ...(isOwn
      ? [
          "-c",
          codexHooksArgOf(
            await (deps.readCodexHooksTrust ?? readCodexHooksTrust)(program)
          ),
        ]
      : []),
  ];
  const env: Record<string, string> = {
    ...(isOwn ? await loginEnvLess(CODEX_ENGINE_KEYS) : {}),
    ...(isOwn ? guardEnv() : {}),
    NO_BROWSER: "1",
    ...(isOwn ? {} : { CODEX_HOME }),
  };
  const config: Record<string, unknown> = {
    ...(isOwn
      ? {
          shell_environment_policy: {
            ignore_default_excludes: true,
            inherit: "all",
          },
        }
      : SECOND_LIFE_CODEX),
    mcp_servers: mcpServers,
    ...(a.model ? { model: a.model } : {}),
    ...(a.effort ? { model_reasoning_effort: a.effort } : {}),
  };
  const threadParams: Record<string, unknown> = {
    approvalPolicy: isOwn ? "never" : "on-request",
    config,
    cwd: a.folder,
    sandbox: isOwn ? "danger-full-access" : "workspace-write",
    ...(a.model ? { model: a.model } : {}),
    ...(a.rules
      ? { developerInstructions: `${RULES_HEADING}\n\n${a.rules}` }
      : {}),
  };
  return { command, env, threadParams };
}

interface TokenBreakdown {
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  totalTokens?: number;
}

interface RpcMessage {
  error?: { code?: number; data?: unknown; message?: string };
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

/** Handles server-initiated approval requests: accepts for `isOwn`, declines everything for `!isOwn`. */
export function approvalReplyOf(
  method: string,
  params: Record<string, unknown> | undefined,
  isOwn: boolean
): { error?: { code: number; message: string }; result?: unknown } {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { result: { decision: isOwn ? "accept" : "decline" } };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { result: { decision: isOwn ? "approved" : "denied" } };
    case "item/permissions/requestApproval":
      return {
        result: {
          permissions: isOwn ? (params?.permissions ?? {}) : {},
          scope: "turn",
        },
      };
    case "mcpServer/elicitation/request":
      return { result: { action: "decline" } };
    default:
      return {
        error: { code: -32_601, message: `Unsupported request: ${method}` },
      };
  }
}

interface ActiveTurn extends ActiveTurnBase {
  /** The tools its own thread started so far (`IN_FORCE_EVERY`). */
  calls: number;
  /** The spending stop's line was steered into it. */
  isStopSteered?: boolean;
  prevTotal?: TokenBreakdown;
  total?: TokenBreakdown;
  turnId?: string;
}

function itemUpdateOf(
  item: Record<string, unknown>,
  state: string
): Update | undefined {
  const id = typeof item.id === "string" ? item.id : "";
  switch (item.type) {
    case "commandExecution":
      return {
        id,
        kind: "working",
        state,
        title: typeof item.command === "string" ? item.command : "shell",
      };
    case "mcpToolCall":
      return {
        args: item.arguments,
        id,
        kind: "working",
        state,
        // `__` separator matches `stepOf`'s `title.split("__").at(-1)` in `main-session-lines.ts`.
        title: `mcp__${String(item.server ?? "mcp")}__${String(item.tool ?? "")}`,
      };
    case "fileChange":
      return { id, kind: "working", state, title: "fileChange" };
    case "webSearch":
      return { id, kind: "working", state, title: "webSearch" };
    case "dynamicToolCall":
      return {
        args: item.arguments,
        id,
        kind: "working",
        state,
        title: String(item.tool ?? "tool"),
      };
    default:
      return undefined;
  }
}

function handleTokenUsage(params: Record<string, unknown>, turn: ActiveTurn) {
  const tu = params.tokenUsage as
    | { last?: TokenBreakdown; total?: TokenBreakdown }
    | undefined;
  if (!tu) {
    return;
  }
  const { last, total } = tu;
  if (last) {
    // OpenAI/Codex `inputTokens` already includes `cachedInputTokens`.
    const used = last.totalTokens ?? last.inputTokens ?? 0;
    if (used > 0) {
      turn.first ??= used;
      turn.last = used;
    }
  }
  if (total) {
    turn.total = total;
  }
}

/** Per-turn `Usage` from Codex's cumulative thread totals (`inputTokens` includes cached; `outputTokens` includes reasoning). */
function codexTurnUsageOf(
  total: TokenBreakdown,
  prev: TokenBreakdown | undefined,
  first: number | null,
  last: number | null
): Usage {
  const delta = (now?: number, before?: number) =>
    Math.max(0, (now ?? 0) - (before ?? 0));
  const input = delta(total.inputTokens, prev?.inputTokens);
  const cached = delta(total.cachedInputTokens, prev?.cachedInputTokens);
  const cacheWrite = delta(
    total.cacheWriteInputTokens,
    prev?.cacheWriteInputTokens
  );
  const output = delta(total.outputTokens, prev?.outputTokens);
  return {
    contextFirst: first,
    contextLast: last,
    tokensCached: cached,
    // `spendOfTurn` adds `tokensIn + tokensCached`, so `tokensIn` excludes cached reads.
    tokensIn: Math.max(0, input - cached) + cacheWrite,
    // Codex `outputTokens` already includes `reasoningOutputTokens`.
    tokensOut: output,
  };
}

/** Codex's `codexErrorInfo` values that are its provider's: limits, an overload, auth, its own fault. */
const CODEX_PROVIDER_ERRORS = new Set([
  "apiKeySpendLimitExceeded",
  "flexUnavailable",
  "internalServerError",
  "organizationSpendLimitExceeded",
  "projectSpendLimitExceeded",
  "rateLimitExceeded",
  "serverOverloaded",
  "unauthorized",
  "usageLimitExceeded",
]);

/** Whether a failed turn's `codexErrorInfo` is its provider's; a connection failure is by its status (`isProviderFailure`), one with none is. */
export function isCodexProviderError(info: unknown) {
  if (typeof info === "string") {
    return CODEX_PROVIDER_ERRORS.has(info);
  }
  const lost = Object.values((info ?? {}) as object)[0] as
    | { httpStatusCode?: number | null }
    | undefined;
  if (!(info && typeof lost === "object" && lost && "httpStatusCode" in lost)) {
    return false;
  }
  return (
    lost.httpStatusCode === null ||
    isProviderFailure(lost.httpStatusCode ?? undefined)
  );
}

function handleTurnCompleted(
  params: Record<string, unknown>,
  turn: ActiveTurn
) {
  const t = params.turn as
    | {
        error?: { codexErrorInfo?: unknown; message?: string } | null;
        status?: string;
      }
    | undefined;
  const { prevTotal, total } = turn;
  const usage = total
    ? codexTurnUsageOf(total, prevTotal, turn.first, turn.last)
    : undefined;
  if (t?.status === "completed") {
    turn.resolve({
      end: { ok: true, usage },
      isProviderError: false,
      logged: {},
    });
  } else if (t?.status === "interrupted") {
    turn.resolve({
      end: { ok: false, why: "cancelled" },
      isProviderError: false,
      logged: { error: "cancelled" },
    });
  } else {
    const why = t?.error?.message ?? t?.status ?? "failed";
    turn.resolve({
      end: { ok: false, why },
      isProviderError: isCodexProviderError(t?.error?.codexErrorInfo),
      logged: { error: why },
    });
  }
}

function handleNotification(
  method: string,
  params: Record<string, unknown> | undefined,
  turn: ActiveTurn
) {
  if (!params) {
    return;
  }
  if (
    method === "item/agentMessage/delta" &&
    typeof params.delta === "string" &&
    params.delta.length > 0
  ) {
    turn.onBegun();
    turn.onUpdate?.({ kind: "words", text: params.delta });
    return;
  }
  if (
    method === "item/reasoning/summaryTextDelta" ||
    method === "item/reasoning/textDelta"
  ) {
    turn.onBegun();
    turn.onUpdate?.({ kind: "thinking" });
    return;
  }
  if (method === "item/started" || method === "item/completed") {
    const item = params.item as Record<string, unknown> | undefined;
    if (!item) {
      return;
    }
    if (method === "item/started") {
      turn.onBegun();
    }
    let state = "completed";
    if (method === "item/started") {
      state = "in_progress";
    } else if (item.status === "failed") {
      state = "failed";
    }
    const u = itemUpdateOf(item, state);
    if (u) {
      turn.onUpdate?.(u);
    }
    return;
  }
  if (method === "thread/tokenUsage/updated") {
    handleTokenUsage(params, turn);
  } else if (method === "turn/completed") {
    handleTurnCompleted(params, turn);
  }
}

function dispatchRpcLine(
  line: string,
  ctx: {
    current: () => ActiveTurn | undefined;
    isOwn: boolean;
    /** Heard after the turn handled a notification (`watchTurnOf`). */
    onNotified: (
      method: string,
      params: Record<string, unknown>,
      turn: ActiveTurn
    ) => void;
    onResumeTotal: (total: TokenBreakdown) => void;
    pending: Map<
      number,
      {
        reject: (e: Error) => void;
        resolve: (r: Record<string, unknown>) => void;
      }
    >;
    sendLine: (msg: Record<string, unknown>) => void;
  }
) {
  if (!line.trim()) {
    return;
  }
  let msg: RpcMessage;
  try {
    msg = JSON.parse(line) as RpcMessage;
  } catch {
    return;
  }
  if (msg.id !== undefined && msg.method) {
    ctx.sendLine({
      id: msg.id,
      ...approvalReplyOf(msg.method, msg.params, ctx.isOwn),
    });
    return;
  }
  if (typeof msg.id === "number") {
    const wait = ctx.pending.get(msg.id);
    if (wait) {
      ctx.pending.delete(msg.id);
      if (msg.error) {
        wait.reject(
          new Error(msg.error.message ?? `RPC error ${msg.error.code}`)
        );
      } else {
        wait.resolve(msg.result ?? {});
      }
    }
    return;
  }
  const turn = msg.method ? ctx.current() : undefined;
  if (msg.method && turn) {
    handleNotification(msg.method, msg.params, turn);
    ctx.onNotified(msg.method, msg.params ?? {}, turn);
  } else if (msg.method === "thread/tokenUsage/updated") {
    // Capture lifetime thread totals replayed during `thread/resume` before the first turn starts.
    const total = (
      msg.params?.tokenUsage as { total?: TokenBreakdown } | undefined
    )?.total;
    if (total) {
      ctx.onResumeTotal(total);
    }
  }
}

/**
 * A Codex turn's spending stop and his context (its hooks are commands, so the turn is told by `turn/steer`): its
 * running tokens priced at each usage update, the stop's line steered in once, the `REFUSALS_AT_STOP`th tool past it
 * (the door's never) interrupts; every `IN_FORCE_EVERY` tools of its own thread (a helper's skipped), `inForce` again.
 */
export function watchTurnOf(
  a: Agent,
  thread: () => string,
  inForce: () => string,
  spending: ReturnType<typeof inTurnSpendingStop>,
  request: (method: string, params: Record<string, unknown>) => Promise<unknown>
) {
  const steer = (turn: ActiveTurn, text: string) => {
    if (turn.turnId) {
      request("turn/steer", {
        expectedTurnId: turn.turnId,
        input: [{ text, text_elements: [], type: "text" }],
        threadId: thread(),
      }).catch(() => undefined);
    }
  };
  return (
    method: string,
    params: Record<string, unknown>,
    turn: ActiveTurn
  ) => {
    if (params.threadId !== thread()) {
      return;
    }
    if (method === "thread/tokenUsage/updated" && turn.total) {
      const usage = codexTurnUsageOf(turn.total, turn.prevTotal, null, null);
      spending.heard(runningUsdOf("codex", a.model, [usage])).then((line) => {
        if (line && !turn.isStopSteered) {
          turn.isStopSteered = true;
          steer(turn, line);
        }
      });
      return;
    }
    const item = params.item as Record<string, unknown> | undefined;
    const u =
      method === "item/started" && item ? itemUpdateOf(item, "") : undefined;
    if (u?.kind !== "working") {
      return;
    }
    turn.calls += 1;
    if (spending.callOf(u.title).isEnd && turn.turnId) {
      request("turn/interrupt", {
        threadId: thread(),
        turnId: turn.turnId,
      }).catch(() => undefined);
    }
    const text = inForce();
    if (text && turn.calls % IN_FORCE_EVERY === 0) {
      steer(turn, text);
    }
  };
}

const openOf =
  (
    isOwn: boolean,
    launchWithin: number,
    pause: ReturnType<typeof providerPause>,
    deps: CodexAppDeps
  ): Open =>
  async (a, resume, opening, isAsk) => {
    const { command, env, threadParams } = await codexSessionSpecOf(
      a,
      isOwn,
      deps
    );
    const {
      child,
      close: closeProcess,
      exited,
      stopping,
    } = spawnFor(a, command, env, opening);
    const notStarted = new Promise<never>((_, reject) =>
      child.once("error", reject)
    );

    let nextId = 1;
    const pending = new Map<
      number,
      {
        reject: (e: Error) => void;
        resolve: (r: Record<string, unknown>) => void;
      }
    >();
    const turns = turnSlot<ActiveTurn>(a, isAsk, pause);

    const sendLine = (msg: Record<string, unknown>) => {
      if (!child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      }
    };
    const request = (
      method: string,
      params?: Record<string, unknown>
    ): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { reject, resolve });
        sendLine({ id, method, ...(params ? { params } : {}) });
      });
    const notify = (method: string, params?: Record<string, unknown>) => {
      sendLine({ method, ...(params ? { params } : {}) });
    };

    let lastThreadTotal: TokenBreakdown | undefined;
    let ref = resume ?? "";
    let inForce = "";
    const spending = inTurnSpendingStop(a.door);
    let buffer = "";
    child.stdout.setEncoding("utf8");
    const rpcCtx = {
      current: () => turns.current,
      isOwn,
      onNotified: watchTurnOf(
        a,
        () => ref,
        () => inForce,
        spending,
        request
      ),
      onResumeTotal: (total: TokenBreakdown) => {
        lastThreadTotal = total;
      },
      pending,
      sendLine,
    };
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        dispatchRpcLine(line, rpcCtx);
      }
    });

    exited.then(() => {
      for (const [, wait] of pending) {
        wait.reject(new Error("codex app-server exited"));
      }
      pending.clear();
      turns.current?.resolve({
        end: { ok: false, why: "codex app-server exited" },
        isProviderError: false,
        logged: { error: "exited" },
      });
    });

    const setup = (async () => {
      await request("initialize", {
        capabilities: { experimentalApi: true },
        clientInfo: { name: "life-desk", version: "1" },
      });
      notify("initialized");
      if (resume) {
        await request("thread/resume", {
          ...threadParams,
          threadId: resume,
        });
      } else {
        const res = await request("thread/start", threadParams);
        const thread = res.thread as { id?: string } | undefined;
        if (!thread?.id) {
          throw new Error(
            "codex app-server thread/start returned no thread id"
          );
        }
        ref = thread.id;
      }
    })();
    setup.catch(() => undefined);

    await withinLaunch(
      setup,
      "codex app-server",
      launchWithin,
      async () => {
        child.kill("SIGKILL");
        await closeProcess();
      },
      [notStarted]
    );

    const prompt = (message: string, onUpdate?: (u: Update) => void): Run => {
      spending.begin();
      const { begun, ended, turn } = turns.begin(onUpdate, {
        calls: 0,
        prevTotal: lastThreadTotal,
      });
      request("turn/start", {
        input: [{ text: message, text_elements: [], type: "text" }],
        threadId: ref,
        ...(a.model ? { model: a.model } : {}),
        ...(a.effort ? { effort: a.effort } : {}),
      })
        .then((res) => {
          const t = res.turn as { id?: string } | undefined;
          if (!t?.id) {
            if (turn.isCancelled) {
              turn.resolve({
                end: { ok: false, why: "cancelled" },
                isProviderError: false,
                logged: { error: "cancelled" },
              });
            }
            return;
          }
          turn.turnId = t.id;
          if (turn.isCancelled) {
            return request("turn/interrupt", {
              threadId: ref,
              turnId: t.id,
            });
          }
        })
        .catch((error) => {
          turn.resolve({
            end: { ok: false, why: (error as Error).message || String(error) },
            isProviderError: false,
            logged: errorOf(fromModel(error)),
          });
        });
      const tracked = ended.then((end) => {
        if (turn.total) {
          lastThreadTotal = turn.total;
        }
        return end;
      });
      return { begun, ended: tracked };
    };

    const stop = async () => {
      if (!turns.current) {
        return;
      }
      turns.cancel();
      if (turns.current.turnId) {
        await request("turn/interrupt", {
          threadId: ref,
          turnId: turns.current.turnId,
        }).catch(() => undefined);
      }
      await stopping(turns.ended);
    };

    return {
      close: closeProcess,
      exited,
      inForce: (text: string) => {
        inForce = text;
      },
      prompt,
      ref,
      stop,
    };
  };

/** Codex's host row (`SessionRow`). */
const codexSessionRow = (isOwn: boolean): SessionRow => ({
  block: () => readCliBlock("codex"),
  link: (ref) => `codex://threads/${ref}`,
  readSessionState: (ref) => readCodexSessionState(ref, isOwn),
});

/** Codex as a native runtime over per-turn `codex app-server`. */
export const codexAppRuntime = (
  isOwn = isOwnLife(),
  launchWithin = LAUNCH_WITHIN_MS,
  keepWarm?: number,
  deps: CodexAppDeps = {}
): Runtime => {
  const pause = providerPause("codex");
  return {
    ...sessionRuntime(
      codexSessionRow(isOwn),
      openOf(isOwn, launchWithin, pause, deps),
      keepWarm
    ),
    paused: pause.block,
  };
};
