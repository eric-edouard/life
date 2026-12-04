import { MIN } from "../../core/clock";
import { errorOf, fromModel } from "../../core/log-line";
import { RULES_HEADING } from "../../core/names";
import { isOwnLife } from "../../core/platform";
import { readProgram } from "../../core/proc";
import { CODEX_AGENT_OFF, CODEX_HOME, CODEX_OFF } from "../../models/llm";
import { type CodexServer, codexServerOf } from "./codex-server";
import { hostReadsOf } from "./connector-reads";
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
  readCodexExchanges,
  readCodexHooksTrust,
  readCodexSessionFolder,
  readCodexSessionState,
} from "./host-sessions";
import { invalidCallsOf } from "./invalid-calls";
import { markTurnStopped, runningUsdOf } from "./plan-spending";
import { isProviderFailure, providerPause } from "./provider-pause";
import {
  type ActiveTurnBase,
  EXIT_WITHIN_MS,
  KEEP_WARM_MS,
  LAUNCH_WITHIN_MS,
  type Open,
  type SessionRow,
  sessionRuntime,
  turnSlot,
  withinLaunch,
} from "./session-runtime";
import { inTurnSpendingStop } from "./spending-in-turn";

// Codex native runtime over `codex app-server` (JSON-RPC 2.0 over stdio NDJSON): every agent's thread on one shared
// server (`codex-server.ts`), kept warm across its runs (`session-runtime.ts`). Passes Life's send guard + trust via the
// server's startup `-c hooks=...` so `CODEX_GUARD_KEY` matches; per thread, `a.rules` via native
// `developerInstructions`, `mcp_servers` (its own door key) on both `thread/start` and `thread/resume`, and its agent on
// its tools' environment (`LIFE_DESK_AGENT`).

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

/**
 * How long a turn with no item open may hear nothing before its model counts as silent (Codex's own idle timeout, 5 min,
 * can't be changed on its built-in provider). Longer than `SILENT_MODEL_MS`, a header's wait: between items Codex also
 * says nothing while the model thinks with no summary yet (live, 4 Dec 2026).
 */
export const SILENT_CODEX_MS = 2 * MIN;

export interface CodexAppDeps {
  readCodexHooksTrust?: (
    program: string
  ) => Promise<Record<string, { trusted_hash?: string }>>;
  readProgram?: (name: string) => string;
  /** `SILENT_CODEX_MS`, shorter in tests. */
  silentWithin?: number;
}

/** The shared `codex app-server`'s command and environment: the runtime's, of no one agent. */
export async function codexServerSpecOf(
  isOwn: boolean,
  deps: CodexAppDeps = {}
) {
  const program = (deps.readProgram ?? readProgram)("codex");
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
  return { command, env };
}

/** Agent `a`'s thread params on the shared server: its door, model, folder, rules, and its tools' agent. */
export function codexThreadParamsOf(a: Agent, isOwn: boolean) {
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
  // `LIFE_DESK_AGENT`: the resource sample sums every tool the thread runs under its agent (`agentPidsOf`).
  const agentEnv = { set: { LIFE_DESK_AGENT: a.id } };
  const config: Record<string, unknown> = {
    ...(isOwn
      ? {
          shell_environment_policy: {
            ignore_default_excludes: true,
            inherit: "all",
            ...agentEnv,
          },
        }
      : { ...SECOND_LIFE_CODEX, shell_environment_policy: agentEnv }),
    mcp_servers: mcpServers,
    // A thinking model shows an open reasoning item, so the silent-model timer never cuts it (`SILENT_CODEX_MS`).
    model_reasoning_summary: "auto",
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
  return threadParams;
}

interface TokenBreakdown {
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningOutputTokens?: number;
  totalTokens?: number;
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
  /** Its invalid-call stop (`invalid-calls.ts`), on its own thread's MCP calls. */
  invalidCalls: ReturnType<typeof invalidCallsOf>;
  /** The spending stop's line was steered into it. */
  isStopSteered?: boolean;
  /** Its items begun and not yet ended: the silent-model timer runs only while none is. */
  openItems: Set<string>;
  prevTotal?: TokenBreakdown;
  /** The silent-model timer (`SILENT_CODEX_MS`). */
  silence?: Timer;
  /** Why the runtime stopped it (a tool called wrong, a silent model): its interrupted end carries this. */
  stopped?: { isProviderError: boolean; why: string };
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

/** The end of a turn the runtime stopped itself. */
const stoppedEndOf = ({
  isProviderError,
  why,
}: ActiveTurn["stopped"] & {}) => ({
  end: { ok: false, why },
  isProviderError,
  logged: { error: why },
});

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
  } else if (t?.status === "interrupted" && turn.stopped) {
    turn.resolve(stoppedEndOf(turn.stopped));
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

/** An ended item heard by the turn's invalid-call stop (`invalid-calls.ts`): only an MCP call counts. Why it stops, if it does. */
function invalidCallHeard(
  item: Record<string, unknown> | undefined,
  turn: ActiveTurn
) {
  if (item?.type !== "mcpToolCall") {
    return;
  }
  const text =
    (item.error as { message?: string } | null)?.message ??
    (item.result as { content?: { text?: string }[] } | null)?.content?.[0]
      ?.text ??
    "";
  return turn.invalidCalls(
    `mcp__${String(item.server)}__${String(item.tool)}`,
    item.status === "failed",
    text
  );
}

/**
 * A Codex turn's spending stop and his context (its hooks are commands, so the turn is told by `turn/steer`): its
 * running tokens priced at each usage update, the stop's line steered in once, the `REFUSALS_AT_STOP`th tool past it
 * (the door's never) interrupts; every `IN_FORCE_EVERY` tools of its own thread (a helper's skipped), `inForce` again.
 * It interrupts too once one MCP tool keeps being called wrong (`invalid-calls.ts`), or once the turn hears nothing for
 * `silentWithin` with no item open (a silent model: its provider's failure, so the provider pause sees it).
 */
export function watchTurnOf(
  a: Agent,
  thread: () => string,
  inForce: () => string,
  spending: ReturnType<typeof inTurnSpendingStop>,
  request: (
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>,
  silentWithin = SILENT_CODEX_MS
) {
  const stopTurn = (
    turn: ActiveTurn,
    why: string,
    isProviderError: boolean
  ) => {
    if (turn.stopped) {
      return;
    }
    turn.stopped = { isProviderError, why };
    if (turn.turnId) {
      request("turn/interrupt", {
        threadId: thread(),
        turnId: turn.turnId,
      }).catch(() => undefined);
    }
    // Its interrupted end carries the reason; one Codex never confirms ends here, as `stop` does.
    setTimeout(
      () =>
        turn.resolve(stoppedEndOf(turn.stopped ?? { isProviderError, why })),
      EXIT_WITHIN_MS
    );
  };
  /** Each notice resets the silent-model timer, which runs only while no item is open, until the turn ends. */
  const watchSilence = (
    method: string,
    item: Record<string, unknown> | undefined,
    turn: ActiveTurn
  ) => {
    clearTimeout(turn.silence);
    const id = typeof item?.id === "string" ? item.id : undefined;
    if (id && method === "item/started") {
      turn.openItems.add(id);
    }
    if (id && method === "item/completed") {
      turn.openItems.delete(id);
    }
    if (method !== "turn/completed" && turn.openItems.size === 0) {
      turn.silence = setTimeout(
        () =>
          stopTurn(
            turn,
            `the model said nothing for ${silentWithin / 1000} s`,
            true
          ),
        silentWithin
      );
    }
  };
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
    const item = params.item as Record<string, unknown> | undefined;
    watchSilence(method, item, turn);
    const why = method === "item/completed" && invalidCallHeard(item, turn);
    if (why) {
      stopTurn(turn, why, false);
    }
    if (method === "thread/tokenUsage/updated" && turn.total) {
      const usage = codexTurnUsageOf(turn.total, turn.prevTotal, null, null);
      spending.heard(runningUsdOf("codex", a.model, [usage])).then((line) => {
        if (line && !turn.isStopSteered) {
          turn.isStopSteered = true;
          if (turn.turnId) {
            markTurnStopped(turn.turnId, line);
          }
          steer(turn, line);
        }
      });
      return;
    }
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

/** A cancelled turn's end. */
const CANCELLED = {
  end: { ok: false, why: "cancelled" },
  isProviderError: false,
  logged: { error: "cancelled" },
} as const;

/** One thread of the runtime's shared server (`codex-server.ts`) for agent `a`: started, or resumed on `resume`. */
const openOf =
  (
    isOwn: boolean,
    launchWithin: number,
    pause: ReturnType<typeof providerPause>,
    serverOf: () => Promise<CodexServer>,
    silentWithin?: number
  ): Open =>
  async (a, resume, opening, isAsk) => {
    const threadParams = codexThreadParamsOf(a, isOwn);
    const server = await serverOf();
    const turns = turnSlot<ActiveTurn>(a, isAsk, pause);
    const gone = Promise.withResolvers<void>();
    let lastThreadTotal: TokenBreakdown | undefined;
    let ref = resume ?? "";
    let inForce = "";
    const spending = inTurnSpendingStop(a.door);
    const onNotified = watchTurnOf(
      a,
      () => ref,
      () => inForce,
      spending,
      server.request,
      silentWithin
    );
    const ear = {
      onExit: () => {
        turns.current?.resolve({
          end: { ok: false, why: "codex app-server exited" },
          isProviderError: false,
          logged: { error: "exited" },
        });
        gone.resolve();
      },
      onNotice: (method: string, params: Record<string, unknown>) => {
        const turn = turns.current;
        if (turn) {
          handleNotification(method, params, turn);
          onNotified(method, params, turn);
          return;
        }
        // The thread's lifetime totals, replayed by `thread/resume` before its first turn.
        const total = (
          params.tokenUsage as { total?: TokenBreakdown } | undefined
        )?.total;
        if (method === "thread/tokenUsage/updated" && total) {
          lastThreadTotal = total;
        }
      },
    };
    /** Set by `close`: a thread `thread/start` gives after it is let go at once. */
    let isClosed = false;
    /** Lets the thread go: unsubscribed, the server kept for the others. */
    const close = () => {
      isClosed = true;
      if (ref) {
        server.release(ref);
      }
      gone.resolve();
      return Promise.resolve();
    };
    const setup = (async () => {
      if (resume) {
        server.subscribe(resume, ear);
        await server.request("thread/resume", {
          ...threadParams,
          threadId: resume,
        });
        return;
      }
      const res = await server.request("thread/start", threadParams);
      const thread = res.thread as { id?: string } | undefined;
      if (!thread?.id) {
        throw new Error("codex app-server thread/start returned no thread id");
      }
      ref = thread.id;
      server.subscribe(ref, ear);
      if (isClosed) {
        server.release(ref);
      }
    })();
    setup.catch(() => undefined);
    await withinLaunch(setup, "codex app-server", launchWithin, close);
    if (opening.isKilled) {
      await close();
      throw new Error("stopped while it opened");
    }

    const prompt = (message: string, onUpdate?: (u: Update) => void): Run => {
      spending.begin();
      const { begun, ended, turn } = turns.begin(onUpdate, {
        calls: 0,
        invalidCalls: invalidCallsOf(),
        openItems: new Set(),
        prevTotal: lastThreadTotal,
      });
      server
        .request("turn/start", {
          input: [{ text: message, text_elements: [], type: "text" }],
          threadId: ref,
          ...(a.model ? { model: a.model } : {}),
          ...(a.effort ? { effort: a.effort } : {}),
        })
        .then((res) => {
          const t = res.turn as { id?: string } | undefined;
          if (!t?.id) {
            if (turn.isCancelled) {
              turn.resolve(CANCELLED);
            }
            return;
          }
          turn.turnId = t.id;
          if (turn.isCancelled) {
            return server.request("turn/interrupt", {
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
        clearTimeout(turn.silence);
        if (turn.total) {
          lastThreadTotal = turn.total;
        }
        return end;
      });
      return { begun, ended: tracked };
    };

    /** Interrupts the running turn and waits for its end; one past `EXIT_WITHIN_MS` ends cancelled, the server kept. */
    const stop = async () => {
      const turn = turns.current;
      if (!turn) {
        return;
      }
      turns.cancel();
      if (turn.turnId) {
        await server
          .request("turn/interrupt", { threadId: ref, turnId: turn.turnId })
          .catch(() => undefined);
      }
      await Promise.race([turns.ended, Bun.sleep(EXIT_WITHIN_MS)]);
      turn.resolve(CANCELLED);
    };

    /** His words into the running turn (`turn/steer`): only once Codex named it. */
    const steer = async (text: string) => {
      const turnId = turns.current?.turnId;
      if (!turnId) {
        return false;
      }
      return await server
        .request("turn/steer", {
          expectedTurnId: turnId,
          input: [{ text, text_elements: [], type: "text" }],
          threadId: ref,
        })
        .then(
          () => true,
          () => false
        );
    };

    return {
      close,
      exited: gone.promise,
      inForce: (text: string) => {
        inForce = text;
      },
      prompt,
      ref,
      steer,
      stop,
    };
  };

/** Codex's host row (`SessionRow`). */
const codexSessionRow = (isOwn: boolean): SessionRow => ({
  block: () => readCliBlock("codex"),
  link: (ref) => `codex://threads/${ref}`,
  readExchanges: (ref) => readCodexExchanges(ref, isOwn),
  readSessionFolder: (ref) => readCodexSessionFolder(ref, isOwn),
  readSessionState: (ref) => readCodexSessionState(ref, isOwn),
});

/** Codex as a native runtime: each agent's thread on one shared `codex app-server` (`codex-server.ts`). */
export const codexAppRuntime = (
  isOwn = isOwnLife(),
  launchWithin = LAUNCH_WITHIN_MS,
  keepWarm = KEEP_WARM_MS,
  deps: CodexAppDeps = {}
): Runtime => {
  const pause = providerPause("codex");
  const serverOf = codexServerOf(
    () => codexServerSpecOf(isOwn, deps),
    (method, params) => approvalReplyOf(method, params, isOwn),
    keepWarm,
    launchWithin
  );
  return {
    ...sessionRuntime(
      codexSessionRow(isOwn),
      openOf(isOwn, launchWithin, pause, serverOf, deps.silentWithin),
      keepWarm
    ),
    paused: pause.block,
  };
};
