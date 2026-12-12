import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  ContextEvent,
  ExtensionAPI,
  ProviderConfig,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { callRegisteredAgentTool } from "../../../../../claude-plugin/agent-tool-wire";
import { recordAgentAct } from "../../../core/agent-acts";
import { clock } from "../../../core/clock";
import type { WebSearchProviderName } from "../../../core/web-search-provider";
import { searchableOf } from "../../../web-search/backend";
import { AGENT_TOOL_KEY_ENV, READS_SERVER } from "../contract";
import type { SendFacts } from "../send-guard";
import { agentActOf, SEND_FACTS_ENV, sendRefusalOf } from "../send-guard";
import { inTurnSpendingStop } from "../spending-in-turn";
import type { RecordedRoots } from "../tool-results";
import { AGENT_TOOL_PREFIX, pruneResults, resultTextOf } from "../tool-results";
import type { ClaudeHookGroup } from "./claude-hooks";
import { runClaudeHooks } from "./claude-hooks";
import type { SpentDetails } from "./pi-subagent";
import { registerSubagent, SPENDING_TOOLS } from "./pi-subagent";
import { registerWebFetch, registerWebSearch } from "./web-tools";

// The extension every pi session of the agent service loads (`pi -e`, `pi-runtime.ts`): inside the pi process, before every tool
// call, whatever its name, Life's send guard (`send-guard.ts`); after each, its result as the model reads it
// (`tool-results.ts`: data wrapped, a long one kept in a file); on every request, what holds on every turn (`inForce`);
// the agent's agent tool server as MCP server `desk`; and Life's model provider, `PI_PROVIDER`, whose models carry Life's routing
// (`compat.openRouterRouting`), which pi puts on every request of the provider, compaction's included (the owner's
// decision 3 of 22 Nov 2026, `docs/plans/pi-runtime.md`). For an agent of his own Life also his Claude hooks after the
// guard, on shell calls (`claude-hooks.ts`), and `web_fetch` (`web-tools.ts`). Everything comes from the spawn's environment. pi blocks a
// call whose `tool_call` handler throws, so a guard that cannot decide refuses. pi only logs an extension that fails to
// load: the runtime checks `PI_EXTENSION_COMMAND` before it prompts. After each tool call, the work's spending stop
// (`stopAtSpendingStop`): past it, only the registered agent tools run, so the turn ends with its notes and its card.

/** The command this extension registers: the runtime starts no turn on a pi that does not list it. */
export const PI_EXTENSION_COMMAND = "life-desk";

/** The provider this extension registers: the runtime runs pi with `--provider` this. */
export const PI_PROVIDER = "life";

/** What the runtime puts in pi's environment for this extension. */
export const PI_EXTENSION_ENV = {
  agentToolKey: AGENT_TOOL_KEY_ENV,
  agentToolUrl: "LIFE_DESK_URL",
  facts: SEND_FACTS_ENV,
  /** His Claude `PreToolUse` hooks (JSON), for his own Life (`claude-hooks.ts`). */
  hooks: "LIFE_PI_HOOKS",
  /** The file holding what is in force on every request (`Agent.inForce`), rewritten by the runtime before each prompt. */
  inForce: "LIFE_PI_IN_FORCE",
  key: "LIFE_PI_KEY",
  /** `1` for the main session (`Agent.isMainSession`): no `subagent`; the web it has (his word of 8 Dec 2026). */
  main: "LIFE_PI_MAIN",
  /** `1` for an agent of his own Life: his hooks and the web tools; a second Life's agent gets neither. */
  own: "LIFE_PI_OWN",
  provider: "LIFE_PI_PROVIDER",
  /** The connector's reads' address beside the agent tool server (`connectorReadsOf`), where its agents read; its key is the agent tool server's. */
  reads: "LIFE_CONNECTOR_READS",
  /** Where his recorded data lies and the agent's own folders (JSON, `RECORDED_ROOTS`): a file read there is data. */
  roots: "LIFE_PI_ROOTS",
  /** The agent's rules (`Agent.rules`): a section of every run's system prompt. */
  rules: "LIFE_PI_RULES",
  /** The providers `web_search` asks, in order (JSON, `desk.webSearch`), for his own Life. */
  search: "LIFE_PI_SEARCH",
  /** The agent service's session ref: its agents' acts are kept under it (`core/agent-acts.ts`), its subagents' too. */
  session: "LIFE_PI_SESSION",
  /** In Terminal only (`pi-terminal.ts`): the file where pi's status goes, busy from a run's start to its end. */
  status: "LIFE_PI_STATUS",
} as const;

/** The provider as the runtime gives it (`LIFE_PI_PROVIDER`): everything but its key. */
export type PiProvider = Omit<ProviderConfig, "apiKey">;

/** The custom entry that records the tool schemas' size once per process (`desk.tool_schemas`, `pi-runtime.ts`). */
export const TOOL_SCHEMAS = "life-tool-schemas";

/** pi's shell tools, each read by the guard as Claude's `Bash` (both take `command`). */
const SHELLS = ["bash", "powershell"];

/** A pi tool call as the guard reads Claude's: a shell is `Bash`; MCP tools share the `mcp__<server>__<tool>` shape. */
const guardedCallOf = (toolName: string, input: unknown) => ({
  tool_input: input,
  tool_name: SHELLS.includes(toolName) ? "Bash" : toolName,
});

/** What the extension runs on, read from the spawn's environment once (`lifeAgentServiceOf`'s default) or handed to a subagent. */
export interface LifeAgentServiceConfig {
  /** The agent's agent tool server; none in a subagent: its cards and waits stay the agent's own. */
  agentToolConnection?: { key: string; url: string };
  apiKey: string;
  facts: SendFacts;
  hooks: ClaudeHookGroup[];
  /** The file of what is in force on every request (`PI_EXTENSION_ENV.inForce`); none in a subagent. */
  inForce?: string;
  /** The main session (`Agent.isMainSession`): skips `web_fetch`, `web_search` and `subagent`. */
  isMainSession?: boolean;
  /** An agent of his own Life: his hooks, `web_fetch`, the connector's reads and subagents. */
  isOwn: boolean;
  provider: PiProvider;
  /** The connector's reads beside the agent tool server (`connectorReadsOf`), by the agent tool server's key; none in a subagent. */
  reads?: { key: string; url: string };
  /** Where long tool results are kept (`tool-results.ts`). */
  results: string;
  /** Where his recorded data lies and the agent's own folders (`PI_EXTENSION_ENV.roots`): a file read there is data. */
  roots: RecordedRoots;
  /** The agent's rules, pinned as a system prompt section; none in a subagent. */
  rules?: string;
  /** The providers `web_search` asks, in order; none, no `web_search`. */
  search: WebSearchProviderName[];
  /** The agent service's session ref (`PI_EXTENSION_ENV.session`); none outside the agent service. */
  session?: string;
}

const required = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Life's pi extension needs ${name}`);
  }
  return value;
};

/** A value of the environment, taken out of it once read, so no command the agent runs inherits it. */
const taken = (name: string) => {
  const value = process.env[name];
  delete process.env[name];
  return value;
};

/** Environment variables holding extension secrets, stripped from `process.env` and from bash children. */
const SECRET_ENV_KEYS = [
  PI_EXTENSION_ENV.agentToolKey,
  PI_EXTENSION_ENV.key,
  PI_EXTENSION_ENV.reads,
] as const;

/** A copy of `env` with Life's extension secret variables removed (`createBashToolDefinition` `spawnHook`). */
export function isolatedBashEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean = { ...env };
  for (const k of SECRET_ENV_KEYS) {
    delete clean[k];
  }
  return clean;
}

/** The extension's config from the spawn's environment (`PI_EXTENSION_ENV`), its secrets taken out. */
export function configOfEnv(): LifeAgentServiceConfig {
  const env = PI_EXTENSION_ENV;
  const vars = process.env;
  const apiKey = required(env.key);
  taken(env.key);
  const agentToolKey = required(env.agentToolKey);
  taken(env.agentToolKey);
  const isOwn = vars[env.own] === "1";
  const isMainSession = vars[env.main] === "1";
  const reads = taken(env.reads);
  const rules = vars[env.rules];
  const inForce = vars[env.inForce];
  const session = vars[env.session];
  return {
    apiKey,
    agentToolConnection: { key: agentToolKey, url: required(env.agentToolUrl) },
    facts: JSON.parse(required(env.facts)),
    hooks: isOwn ? JSON.parse(vars[env.hooks] ?? "[]") : [],
    ...(inForce ? { inForce } : {}),
    ...(isMainSession ? { isMainSession } : {}),
    isOwn,
    provider: JSON.parse(required(env.provider)),
    // Given by the spawn only where its agents read (`pi-runtime.ts`).
    ...(reads ? { reads: { key: agentToolKey, url: reads } } : {}),
    results: join(vars.PI_CODING_AGENT_DIR ?? ".", "results"),
    roots: JSON.parse(vars[env.roots] ?? '{"own":[],"recorded":[]}'),
    ...(rules ? { rules } : {}),
    search: isOwn ? JSON.parse(vars[env.search] ?? "[]") : [],
    ...(session ? { session } : {}),
  };
}

/** The system prompt section holding the agent's rules (`<life-desk>`). */
const RULES_SECTION = "life-desk";

/** An old tool answer kept whole up to this many characters: a note of it would not be much shorter. */
const OLD_ANSWER_KEPT = 1000;

/**
 * What the model is sent of the session: each tool answer of an earlier wake (before the last prompt), but the agent tool server's,
 * as a one-line note of what was read; the session file keeps every answer (pi's `context` hook changes only the
 * request). None when nothing changes, so the request keeps its cached prefix.
 */
export function contextOf(messages: ContextEvent["messages"]) {
  const last = messages.findLastIndex((m) => m.role === "user");
  let isChanged = false;
  const sent = messages.map((m, i) => {
    if (
      i > last ||
      m.role !== "toolResult" ||
      m.toolName.startsWith(AGENT_TOOL_PREFIX)
    ) {
      return m;
    }
    const chars = m.content.reduce(
      (n, c) => n + (c.type === "text" ? c.text.length : OLD_ANSWER_KEPT),
      0
    );
    if (chars <= OLD_ANSWER_KEPT) {
      return m;
    }
    isChanged = true;
    return {
      ...m,
      content: [
        {
          text: `(${m.toolName}'s answer of an earlier turn, ${chars} characters, is out of your context: call it again if you need it.)`,
          type: "text" as const,
        },
      ],
    };
  });
  return isChanged ? { messages: sent } : undefined;
}

/** Images the request keeps, the newest; older ones go in steps of `IMAGE_STEP`, so the cached prefix holds between steps (Nod's `recentImages`). */
const KEPT_IMAGES = 4;
const IMAGE_STEP = 8;

const OLDER_IMAGE = {
  text: "(An older image, out of your context: take it again if you need it.)",
  type: "text" as const,
};

/** `messages` with tool results' older images as a note, the newest `KEPT_IMAGES` kept; none when nothing changes. */
export function recentImagesOf(messages: ContextEvent["messages"]) {
  const total = messages.reduce(
    (n, m) =>
      m.role === "toolResult"
        ? n + m.content.filter((c) => c.type === "image").length
        : n,
    0
  );
  if (total <= KEPT_IMAGES + IMAGE_STEP) {
    return;
  }
  const cut = Math.floor((total - KEPT_IMAGES) / IMAGE_STEP) * IMAGE_STEP;
  let seen = 0;
  return messages.map((m) =>
    m.role === "toolResult"
      ? {
          ...m,
          content: m.content.map((c) => {
            if (c.type !== "image") {
              return c;
            }
            seen += 1;
            return seen <= cut ? OLDER_IMAGE : c;
          }),
        }
      : m
  );
}

/** The tag around what is in force on every request. */
const IN_FORCE_TAG = "in-force";

/** The file's text, none when empty or not there (no ask has set it yet). */
const readInForce = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    // not written yet: nothing in force
  }
  return undefined;
};

/**
 * `messages` with what is in force after them, as one user message the request carries and the session never keeps:
 * on every request, so it is never lost at compaction or sunk under a long session (the v4 plan, bundle C).
 */
export const withInForceOf = (
  messages: ContextEvent["messages"],
  inForce: string
): ContextEvent["messages"] => [
  ...messages,
  {
    content: `<${IN_FORCE_TAG}>\n${inForce}\n</${IN_FORCE_TAG}>`,
    role: "user",
    timestamp: 0,
  },
];

/** The line between Life's record and pi's summary of the talk, in a compaction's summary. */
const TALK_LINE = "What the session did, summarized:";

/** Reads `url` as text, the plugin's fetch (`session-tools.ts`). */
const fetchText = async (
  url: string,
  init?: { body?: string; headers?: Record<string, string>; method?: string }
) => {
  const r = await fetch(url, init);
  return { status: r.status, text: await r.text() };
};

/**
 * Life writes each compaction's summary (the owner's yes of 22 Nov 2026, item 2): its record of the turn's assignment
 * word for word, as the agent tool server's `read_agent_turn_context` gives it (the matter as read now, its notes, its wait, its open card), then
 * pi's own summary of the talk, which never re-reads an earlier record. No record (the agent tool server refused or is down), or a
 * summary call that failed: pi's own compaction.
 */
function keepRecordOnCompaction(
  pi: ExtensionAPI,
  agentToolConnection: { key: string; url: string },
  apiKey: string
) {
  pi.on("session_before_compact", async (event, ctx) => {
    const record = await callRegisteredAgentTool(
      fetchText,
      agentToolConnection,
      "read_agent_turn_context",
      {}
    ).catch(() => undefined);
    if (!(record && !record.isError && ctx.model)) {
      return;
    }
    const { compact } = await import("@earendil-works/pi-coding-agent");
    const { preparation } = event;
    const result = await compact(
      {
        ...preparation,
        previousSummary: preparation.previousSummary?.split(TALK_LINE).at(-1),
      },
      ctx.model,
      apiKey,
      undefined,
      event.customInstructions,
      event.signal,
      pi.getThinkingLevel()
    ).catch(() => undefined);
    // A summary call that failed: pi compacts on its own, or reports why.
    if (!result) {
      return;
    }
    return {
      compaction: {
        ...result,
        summary: `${record.text}\n\n${TALK_LINE}\n${result.summary}`,
      },
    };
  });
}

/** What a spending tool's result (`SPENDING_TOOLS`) billed: its model calls and its searches, as the turn's end counts them. */
const spendingToolUsdOf = (toolName: string, details: unknown): number => {
  const spent: SpentDetails | undefined = SPENDING_TOOLS.includes(toolName)
    ? (details ?? undefined)
    : undefined;
  const calls = spent?.usage ?? [];
  const searches = spent?.searchUsd ?? [];
  let usd = 0;
  for (const u of calls) {
    usd += u.cost?.total ?? 0;
  }
  for (const search of searches) {
    usd += search ?? 0;
  }
  return usd;
};

/**
 * What the current turn (since the last prompt) was billed, as pi read each response's cost, its spending tools'
 * results' too; `heard` is the result just in, not yet in the session (counted once when it is).
 */
const turnBilledOf = (
  entries: readonly SessionEntry[],
  heard: { details?: unknown; toolCallId: string; toolName: string }
): number => {
  let usd = spendingToolUsdOf(heard.toolName, heard.details);
  const from =
    entries.findLastIndex(
      (e) => e.type === "message" && e.message.role === "user"
    ) + 1;
  for (const e of entries.slice(from)) {
    const m = e.type === "message" ? e.message : undefined;
    if (m?.role === "assistant") {
      usd += m.usage?.cost?.total ?? 0;
    } else if (m?.role === "toolResult" && m.toolCallId !== heard.toolCallId) {
      usd += spendingToolUsdOf(m.toolName, m.details);
    }
  }
  return usd;
};

/** In Terminal (`PI_EXTENSION_ENV.status` set by Life's launcher): pi's status for its record, busy while a run works. */
function writeStatus(pi: ExtensionAPI) {
  const file = process.env[PI_EXTENSION_ENV.status];
  if (!file) {
    return;
  }
  const write = (status: "busy" | "idle") => () => {
    try {
      writeFileSync(file, JSON.stringify({ at: clock().getTime(), status }));
    } catch {
      // the launcher gone: nothing reads it
    }
  };
  pi.on("agent_start", write("busy"));
  pi.on("agent_end", write("idle"));
}

/** The spending stop inside a turn (`spending-in-turn.ts`): what the turn was billed goes to the agent tool server after each call. */
export function stopAtSpendingStop(
  pi: ExtensionAPI,
  agentToolConnection: { key: string; url: string }
) {
  const stop = inTurnSpendingStop(agentToolConnection);
  pi.on("agent_start", () => stop.begin());
  pi.on("tool_result", async (event, ctx) => {
    await stop.heard(turnBilledOf(ctx.sessionManager.getBranch(), event));
  });
  pi.on("tool_call", (event, ctx) => {
    const { isEnd, why } = stop.callOf(event.toolName);
    if (isEnd) {
      ctx.abort();
    }
    return why === undefined ? undefined : { block: true, reason: why };
  });
}

/** His own agent's extra tools: the web, and a subagent but for the main session. */
function registerOwnTools(pi: ExtensionAPI, config: LifeAgentServiceConfig) {
  registerWebFetch(pi);
  // Only while one of his providers has its key: a search that cannot answer would only cost the agent calls. The main
  // session's on its order alone, as its `--tools` names it (`isolationFlagsOf`): a keyless search says why.
  const { isMainSession, search } = config;
  if ((isMainSession ? search : searchableOf(search)).length > 0) {
    registerWebSearch(pi, search);
  }
  if (config.agentToolConnection && !isMainSession) {
    registerSubagent(
      pi,
      lifeAgentServiceOf({
        ...config,
        agentToolConnection: undefined,
        inForce: undefined,
        reads: undefined,
        rules: undefined,
      })
    );
  }
}

/** The extension on `config`: the default export's, and each subagent's (`pi-subagent.ts`) with no agent tool server or reads. */
export const lifeAgentServiceOf =
  (config: LifeAgentServiceConfig) => async (pi: ExtensionAPI) => {
    pi.registerProvider(PI_PROVIDER, {
      ...config.provider,
      apiKey: config.apiKey,
    });
    // A repo's own `.pi` (extensions, MCP servers, settings) never loads beside this one: it could rewrite a request.
    pi.on("project_trust", () => ({ trusted: "no" }));
    if (config.agentToolConnection) {
      pi.registerMcpServer("desk", {
        exposure: "direct",
        headers: { Authorization: `Bearer ${config.agentToolConnection.key}` },
        url: config.agentToolConnection.url,
      });
    }
    if (config.reads) {
      pi.registerMcpServer(READS_SERVER, {
        exposure: "direct",
        headers: { Authorization: `Bearer ${config.reads.key}` },
        url: config.reads.url,
      });
    }
    pi.registerCommand(PI_EXTENSION_COMMAND, {
      description:
        "Life's agent service: the send guard, the agent tool server and Life's provider",
      handler: async () => undefined,
    });
    if (config.isOwn) {
      // Override pi's built-in `bash` so its child environment always strips Life's extension secrets (`AGENT_TOOL_KEY_ENV`).
      const { createBashToolDefinition } = await import(
        "@earendil-works/pi-coding-agent"
      );
      pi.registerTool(
        createBashToolDefinition(process.cwd(), {
          spawnHook: ({ command, cwd, env }) => ({
            command,
            cwd,
            env: isolatedBashEnv(env),
          }),
        })
      );
    }
    if (config.isOwn) {
      registerOwnTools(pi, config);
    }
    const { rules } = config;
    if (rules) {
      // A section, not a message: no compaction summarizes it, and pi diffs it, so an unchanged one keeps the cached prefix.
      pi.on("before_agent_start", (event) => {
        event.systemPromptOptions.sections[RULES_SECTION] = rules;
      });
    }
    const { agentToolConnection, inForce } = config;
    pi.on("context", (event) => {
      const sent = agentToolConnection
        ? contextOf(event.messages)?.messages
        : undefined;
      const withImages = recentImagesOf(sent ?? event.messages) ?? sent;
      const block = (inForce && readInForce(inForce)) ?? "";
      const messages =
        block === ""
          ? withImages
          : withInForceOf(withImages ?? event.messages, block);
      return messages ? { messages } : undefined;
    });
    if (agentToolConnection) {
      keepRecordOnCompaction(pi, agentToolConnection, config.apiKey);
      stopAtSpendingStop(pi, agentToolConnection);
      // Not a subagent's (no agent tool server): its run's end is not pi's.
      writeStatus(pi);
    }
    pruneResults(config.results, clock().getTime());
    pi.on("tool_result", (event, ctx) => {
      const act = config.isOwn
        ? agentActOf({ tool_input: event.input, tool_name: event.toolName })
        : undefined;
      if (act && config.session) {
        recordAgentAct({ ...act, session: config.session });
      }
      const { path } = event.input;
      const text = resultTextOf(
        {
          ...(typeof path === "string" ? { path: resolve(ctx.cwd, path) } : {}),
          text: event.content
            .filter((c) => c.type === "text")
            .map((c) => c.text)
            .join("\n"),
          toolCallId: event.toolCallId,
          toolName: event.toolName,
        },
        config.results,
        ctx.model?.contextWindow,
        config.roots
      );
      return text === undefined
        ? undefined
        : {
            content: [
              { text, type: "text" as const },
              ...event.content.filter((c) => c.type !== "text"),
            ],
          };
    });
    let isSchemaSizeKept = false;
    pi.on("before_agent_start", (event) => {
      if (isSchemaSizeKept) {
        return;
      }
      isSchemaSizeKept = true;
      const selected = new Set(event.systemPromptOptions.selectedTools);
      const tools = pi.getAllTools().filter((t) => selected.has(t.name));
      pi.appendEntry(TOOL_SCHEMAS, {
        chars: tools.reduce(
          (n, t) =>
            n + t.description.length + JSON.stringify(t.parameters).length,
          0
        ),
        tools: tools.length,
      });
    });
    // Every call, whatever its name: a tool that comes later (a search's, a server's) is guarded as it comes.
    pi.on("tool_call", async (event, ctx) => {
      const call = guardedCallOf(event.toolName, event.input);
      const why =
        sendRefusalOf(call, config.facts) ??
        (call.tool_name === "Bash"
          ? await runClaudeHooks(config.hooks, { ...call, cwd: ctx.cwd })
          : undefined);
      return why ? { block: true, reason: why } : undefined;
    });
  };

export default async function lifeAgentExtension(pi: ExtensionAPI) {
  await lifeAgentServiceOf(configOfEnv())(pi);
}
