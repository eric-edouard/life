import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import {
  readsServerOf,
  registeredAgentToolServer,
} from "@life/server/src/agent-service/registered-agent-tools/agent-tool-mcp";
import { artifactToolsOf } from "@life/server/src/agent-service/registered-agent-tools/artifact-tools";
import { keptFileToolsOf } from "@life/server/src/agent-service/registered-agent-tools/kept-file-tools";
import { mainSessionToolsOf } from "@life/server/src/agent-service/registered-agent-tools/main-session-tools";
import { outsideWorkToolsOf } from "@life/server/src/agent-service/registered-agent-tools/outside-work-tools";
import { peerToolsOf } from "@life/server/src/agent-service/registered-agent-tools/peer-tools";
import { workToolsOf } from "@life/server/src/agent-service/registered-agent-tools/work-tools";
import type { TurnCredentialGrant } from "@life/server/src/agent-service/runtimes/session-tool-credentials";
import type { AgentService } from "@life/server/src/agent-service/store/agent-service-writes";
import type { AgentPower } from "@life/server/src/core/agent-role";
import { isReplayedCopy, realTime } from "@life/server/src/core/clock";
import { recordIntent } from "@life/server/src/core/replay";
import {
  compiledToolOf,
  type LifeServer,
} from "@life/server/src/host/http/mcp-tool";
import { inputAt } from "@life/server/src/host/http/tools/shared-write";
import { SHARED_WRITES } from "@life/server/src/host/http/tools/shared-writes";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import {
  matchRecordedCall,
  type RecordedToolCall,
  UNAVAILABLE,
} from "./turn-replay-hook";

// Turn-evaluation MCP server (`scripts/evals/replay-turns.ts`):
// Serves `/reads` (`life_connector`) via production `readsServerOf` and `/mcp` (`agent_service`)
// via production `registeredAgentToolServer`, backed by a SQLite copy of `agent-service.sqlite`.
// For every `tools/call`, enforces:
//   1. Recorded result of the same call in that turn (`source: "recorded"`)
//   2. Copy-safe read via production server (`source: "copy-read"`, or `source: "refused"` on real refusal)
//   3. Write (default for any listed tool not known to be a read): validate with real Zod schema
//      (`source: "refused"` on error), else `recordIntent` + production-shaped receipt (`source: "write-intent"`).
//      Production write handlers are NEVER executed.
//   4. Transport failure, external read, or unknown tool -> `UNAVAILABLE` (`source: "unrecorded"`).

export interface McpMockConfig {
  agentDbPath: string;
  agentId: string;
  assignmentId: string;
  logPath: string;
  matterId: string | null;
  power: AgentPower;
  recorded: RecordedToolCall[];
  turnId: number;
  usedIndicesPath: string;
}

export interface McpCallLogEntry {
  input: Record<string, unknown>;
  outputPreview: string;
  server: "agent_service" | "life_connector";
  source:
    | "copy-read"
    | "near"
    | "recorded"
    | "refused"
    | "unrecorded"
    | "write-intent";
  tool: string;
  ts: number;
}

/** Explicit allowlist of `agent_service` tools that only read from the local copy (no browser/host/network). */
const SAFE_AGENT_SERVICE_READS = new Set([
  "list_peers",
  "read_agent_turn_context",
  "read_assignment",
  "read_assignment_origin_conversation",
  "read_assignment_question",
  "read_contested_request",
  "read_forwarded_owner_ask",
  "read_web_page_draft",
  "read_work_result",
]);

/**
 * The only connector reads that run here: they answer from the copy's own stores. Anything else, a tool added later too, is
 * unavailable rather than wrong: settings, integrations, status, calendar, to-do and peer reads ask about the present. What
 * one of these still tries outside the copy, the server's own sandbox refuses (`sealedReadServerOf`).
 */
const SAFE_CONNECTOR_READS = new Set([
  "fetch",
  "read_action_log",
  "read_area_page_by_area_or_project",
  "read_chat_history",
  "read_current_situation",
  "read_day",
  "read_design_catalog",
  "read_instructions",
  "read_life_conversation",
  "read_matter",
  "read_matters",
  "read_memory_changes",
  "read_observation",
  "read_payments",
  "read_pending_owner_requests",
  "read_people_and_organizations",
  "read_places_visited",
  "read_processing_runs",
  "read_registered_agents",
  "search",
  "search_chat_messages",
]);

/** The protocol messages handed to production as they are. A batch, or anything unread, is refused: it could hold a call. */
const isProtocolMessage = (method: string | undefined) =>
  method !== undefined &&
  (["initialize", "ping", "tools/list"].includes(method) ||
    method.startsWith("notifications/"));

const refusedMessage = (req: Request) =>
  new Response(null, { status: req.method === "POST" ? 400 : 405 });

/** Read tools on `agent_service` that reach external hosts/browsers and must never execute live. */
const EXTERNAL_AGENT_SERVICE_READS = new Set([
  "read_signed_in_site",
  "run_read_only_on_second_mac",
]);

/** Reads that need no argument and touch the stores most tools read. */
const BASIC_READS = [
  "read_matters",
  "read_registered_agents",
  "read_pending_owner_requests",
  "read_action_log",
  "read_life_conversation",
];

const prodId = (prefix: string) =>
  `${prefix}_${randomBytes(6).toString("hex")}`;

/** Production-shaped receipts for write tools (no replay/mock wording, production ID formats). */
function receiptForWriteTool(
  name: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  switch (name) {
    case "submit_request_for_owner":
      return {
        id: prodId("req"),
        status: "open",
        title: typeof args.title === "string" ? args.title : "Request",
      };
    case "withdraw_request_for_owner":
      return {
        id: typeof args.id === "string" ? args.id : prodId("req"),
        withdrawn: true,
      };
    case "forward_owner_ask_to_agent":
      return {
        agentId: prodId("agt"),
        assignmentId: prodId("asg"),
        forwarded: true,
      };
    case "change_registered_agent":
      return {
        agentId: typeof args.id === "string" ? args.id : prodId("agt"),
        ok: true,
      };
    case "create_matter":
      return {
        id: prodId("matter"),
        ok: true,
      };
    case "change_todo_item":
      return {
        id: typeof args.id === "string" ? args.id : prodId("todo"),
        ok: true,
      };
    case "change_reminder":
      return {
        id: typeof args.id === "string" ? args.id : prodId("rem"),
        ok: true,
      };
    case "create_web_page_draft":
      return {
        draftId: prodId("draft"),
        ok: true,
      };
    case "publish_web_page":
      return {
        ok: true,
        url: `https://hostedbyme.app/p/${randomBytes(8).toString("hex")}`,
      };
    case "keep_file":
      return {
        block: `\`\`\`life:file\n{"id":"${prodId("file")}"}\n\`\`\``,
        id: prodId("file"),
        ok: true,
      };
    case "report_work_result":
      return { delivered: true };
    case "set_assignment_wake_conditions":
      return { ok: true, parked: true };
    case "finish_assignment":
      return {
        ended: true,
        outcome: typeof args.outcome === "string" ? args.outcome : "done",
      };
    case "replace_matter_work_notes":
    case "correct_memory":
    case "change_directory_entry":
    case "apply_owner_instruction":
    case "answer_follow_up":
    case "deliver_part":
    case "drop_own_matter":
    default:
      return { ok: true };
  }
}

const JsonRpcBody = z.looseObject({
  id: z.unknown().optional(),
  method: z.string().optional(),
  params: z
    .looseObject({
      arguments: z.record(z.string(), z.unknown()).optional(),
      name: z.string().optional(),
    })
    .optional(),
});

const McpMockConfigSchema = z.object({
  agentDbPath: z.string(),
  agentId: z.string(),
  assignmentId: z.string(),
  logPath: z.string(),
  matterId: z.string().nullable(),
  power: z.enum(["full", "reads"]),
  recorded: z.array(
    z.object({
      input: z.record(z.string(), z.unknown()),
      output: z.string(),
      tool: z.string(),
    })
  ),
  turnId: z.number(),
  usedIndicesPath: z.string(),
});

const ToolsListResultSchema = z.looseObject({
  result: z
    .looseObject({
      tools: z
        .array(
          z.looseObject({
            annotations: z
              .looseObject({ readOnlyHint: z.boolean().optional() })
              .optional(),
            name: z.string(),
          })
        )
        .optional(),
    })
    .optional(),
});

const ToolCallResultSchema = z.looseObject({
  result: z
    .looseObject({
      content: z
        .array(z.looseObject({ text: z.string().optional() }))
        .optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
});

function jsonRpcOk(id: unknown, result: unknown): Response {
  return Response.json({ id, jsonrpc: "2.0", result });
}

function appendMcpLog(logPath: string, entry: McpCallLogEntry) {
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, "utf8");
}

function loadUsed(path: string): Set<number> {
  if (!existsSync(path)) {
    return new Set();
  }
  return new Set(
    z.array(z.number()).parse(JSON.parse(readFileSync(path, "utf8")))
  );
}

function saveUsed(path: string, used: Set<number>) {
  writeFileSync(path, JSON.stringify([...used]), "utf8");
}

/** Serves one JSON-RPC request against a fresh `LifeServer` and closes it cleanly. */
async function dispatchToLifeServer(
  server: LifeServer,
  req: Request,
  rawBody: string,
  clientId: string,
  extra: Record<string, string>
): Promise<Response> {
  const headers = new Headers(req.headers);
  headers.set("accept", "application/json, text/event-stream");
  if (!headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const forwarded = new Request(req.url, {
    body: rawBody || undefined,
    headers,
    method: req.method,
  });
  try {
    const res = await createMcpHandler(() => server.mcp, {}).fetch(forwarded, {
      authInfo: { clientId, extra, scopes: [], token: "" },
    });
    const text = await res.text();
    if (res.status === 202 || text.trim() === "") {
      return new Response(null, { status: res.status });
    }
    const ct = res.headers.get("content-type") ?? "";
    if (ct.includes("text/event-stream")) {
      const payload = extractJsonRpcPayload(text);
      if (payload !== null) {
        return Response.json(payload, { status: res.status });
      }
    }
    return new Response(text, {
      headers: { "content-type": ct || "application/json" },
      status: res.status,
    });
  } finally {
    await server.mcp.close().catch(() => undefined);
  }
}

/** Parses a JSON-RPC body that may be plain JSON or SSE (`data: {...}`). */
function extractJsonRpcPayload(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed);
  }
  const dataLines = trimmed
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  const last = dataLines.at(-1);
  return last !== undefined ? JSON.parse(last) : null;
}

/** Builds a map of `toolName -> parse(args)` from production's real Zod definitions. */
function buildAgentToolValidators(
  agentService: AgentService,
  agentId: string
): Map<string, ReturnType<typeof compiledToolOf>["parse"]> {
  const map = new Map<string, ReturnType<typeof compiledToolOf>["parse"]>();
  const defs = [
    ...workToolsOf(agentService, agentId),
    ...mainSessionToolsOf(agentService),
    ...artifactToolsOf(agentService),
    ...outsideWorkToolsOf(agentService, agentId),
    ...peerToolsOf(agentService),
    ...keptFileToolsOf(agentService),
  ];
  for (const def of defs) {
    map.set(def.name, compiledToolOf(def).parse);
  }
  for (const w of SHARED_WRITES) {
    const input = inputAt(w.input, w.agentTool);
    map.set(w.name, compiledToolOf({ input }).parse);
  }
  return map;
}

/** Prepares the copy of `agent-service.sqlite` so the target turn is open for reads, then reopens it read-only. */
function openCopyAgentDb(config: McpMockConfig): Database {
  const db = new Database(config.agentDbPath);
  db.run("pragma busy_timeout = 5000");
  // On our isolated copy (never the live DB), ensure the target turn & assignment appear open
  // so production read tools like `read_agent_turn_context` pass `grantedAssignmentOf`.
  db.query("UPDATE agent SET status = 'active' WHERE id = ?").run(
    config.agentId
  );
  db.query("UPDATE assignment SET closed_at = NULL WHERE id = ?").run(
    config.assignmentId
  );
  db.query("UPDATE turn SET ended_at = NULL WHERE id = ?").run(config.turnId);
  db.close();
  return new Database(config.agentDbPath, { readonly: true });
}

export interface StartReplayMcpOptions {
  /** Test hook: override the agent-service `LifeServer` factory (e.g. to inject a synthetic write tool). */
  buildAgentServer?: (
    agentService: AgentService,
    agentId: string,
    grant: TurnCredentialGrant,
    options?: { allowedTools?: ReadonlySet<string> }
  ) => LifeServer;
}

/**
 * Starts the turn-evaluation MCP HTTP server on `127.0.0.1:0` in a replayed copy's environment.
 * Exposes `/reads` (`life_connector`) and `/mcp` (`agent_service`) using production tool servers.
 */
export async function startReplayMcpServer(
  config: McpMockConfig,
  options?: StartReplayMcpOptions
) {
  if (!isReplayedCopy()) {
    throw new Error("turn-replay-mcp serves a replayed copy only");
  }

  const db = openCopyAgentDb(config);
  const agentService: AgentService = { db, runtimes: {} };
  const grant: TurnCredentialGrant = {
    agentId: config.agentId,
    assignmentId: config.assignmentId,
    key: `trn_${randomBytes(12).toString("hex")}`,
    power: config.power,
    subjectId: config.matterId ?? undefined,
    traceId: "trace_replay",
    turnId: config.turnId,
  };

  const makeAgentServer =
    options?.buildAgentServer ?? registeredAgentToolServer;
  const validators = buildAgentToolValidators(agentService, config.agentId);

  // Discover exact listed tools from production's own `tools/list` once at startup.
  const listReqBody = JSON.stringify({
    id: 0,
    jsonrpc: "2.0",
    method: "tools/list",
    params: {},
  });
  const listReq = new Request("http://127.0.0.1/mcp", {
    body: listReqBody,
    headers: { "content-type": "application/json" },
    method: "POST",
  });

  const agentListRes = await dispatchToLifeServer(
    makeAgentServer(agentService, config.agentId, grant),
    listReq,
    listReqBody,
    "registered-agent-tools",
    { agent: config.agentId, turn: String(config.turnId) }
  );
  const agentListParsed = ToolsListResultSchema.safeParse(
    extractJsonRpcPayload(await agentListRes.text())
  );
  const listedAgentTools = new Set<string>(
    (agentListParsed.success
      ? (agentListParsed.data.result?.tools ?? [])
      : []
    ).map((t) => t.name)
  );

  const readsListRes = await dispatchToLifeServer(
    readsServerOf(agentService, config.agentId, grant),
    listReq,
    listReqBody,
    `reads:${config.agentId}`,
    { readsFor: config.agentId }
  );
  const readsListParsed = ToolsListResultSchema.safeParse(
    extractJsonRpcPayload(await readsListRes.text())
  );
  const listedReadsTools = new Set<string>(
    (readsListParsed.success
      ? (readsListParsed.data.result?.tools ?? [])
      : []
    ).map((t) => t.name)
  );

  const handleAgentService = async (req: Request): Promise<Response> => {
    const rawBody = await req.text();
    let parsed: z.infer<typeof JsonRpcBody> | null = null;
    try {
      const check = JsonRpcBody.safeParse(JSON.parse(rawBody));
      parsed = check.success ? check.data : null;
    } catch {
      parsed = null;
    }

    if (parsed?.method !== "tools/call") {
      if (!isProtocolMessage(parsed?.method)) {
        return refusedMessage(req);
      }
      return dispatchToLifeServer(
        makeAgentServer(agentService, config.agentId, grant),
        req,
        rawBody,
        "registered-agent-tools",
        { agent: config.agentId, turn: String(config.turnId) }
      );
    }

    const name = parsed.params?.name ?? "";
    const args = parsed.params?.arguments ?? {};
    const fullTool = `mcp__agent_service__${name}`;

    // 1. Recorded result of the same call in this turn.
    const used = loadUsed(config.usedIndicesPath);
    const matched =
      matchRecordedCall(config.recorded, used, fullTool, args) ??
      matchRecordedCall(config.recorded, used, name, args);
    if (matched) {
      used.add(matched.index);
      saveUsed(config.usedIndicesPath, used);
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: matched.output.slice(0, 200),
        server: "agent_service",
        source: matched.isNear ? "near" : "recorded",
        tool: fullTool,
        ts: realTime(),
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: matched.output, type: "text" }],
      });
    }

    // 2. Copy-safe read via production server.
    if (SAFE_AGENT_SERVICE_READS.has(name) && listedAgentTools.has(name)) {
      const res = await dispatchToLifeServer(
        // Only the reads are mounted: no write handler exists on a server that runs a call.
        makeAgentServer(agentService, config.agentId, grant, {
          allowedTools: SAFE_AGENT_SERVICE_READS,
        }),
        req,
        rawBody,
        "registered-agent-tools",
        { agent: config.agentId, turn: String(config.turnId) }
      );
      const resText = await res.text();
      if (!res.ok) {
        appendMcpLog(config.logPath, {
          input: args,
          outputPreview: UNAVAILABLE,
          server: "agent_service",
          source: "unrecorded",
          tool: fullTool,
          ts: realTime(),
        });
        return jsonRpcOk(parsed.id, {
          content: [{ text: UNAVAILABLE, type: "text" }],
          isError: true,
        });
      }
      let isErr = false;
      try {
        const rpc = ToolCallResultSchema.safeParse(
          extractJsonRpcPayload(resText)
        );
        isErr = rpc.success && rpc.data.result?.isError === true;
      } catch {
        isErr = false;
      }
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: resText.slice(0, 200),
        server: "agent_service",
        source: isErr ? "refused" : "copy-read",
        tool: fullTool,
        ts: realTime(),
      });
      return new Response(resText, {
        headers: res.headers,
        status: res.status,
      });
    }

    // External read tools must never run live.
    if (EXTERNAL_AGENT_SERVICE_READS.has(name)) {
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: UNAVAILABLE,
        server: "agent_service",
        source: "unrecorded",
        tool: fullTool,
        ts: realTime(),
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: UNAVAILABLE, type: "text" }],
        isError: true,
      });
    }

    // 3. Any listed tool not known to be a read is a write intent: validate first, NEVER run handler.
    if (listedAgentTools.has(name)) {
      const validate = validators.get(name);
      if (validate) {
        const check = validate(args);
        if (!check.success) {
          const msg = `Invalid arguments: ${z.prettifyError(check.error)}`;
          appendMcpLog(config.logPath, {
            input: args,
            outputPreview: msg.slice(0, 200),
            server: "agent_service",
            source: "refused",
            tool: fullTool,
            ts: realTime(),
          });
          return jsonRpcOk(parsed.id, {
            _meta: { "life/refusal": "invalid_arguments" },
            content: [{ text: msg, type: "text" }],
            isError: true,
          });
        }
      }
      recordIntent({ agent: config.agentId, args, tool: name });
      const receiptText = JSON.stringify(receiptForWriteTool(name, args));
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: receiptText.slice(0, 200),
        server: "agent_service",
        source: "write-intent",
        tool: fullTool,
        ts: realTime(),
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: receiptText, type: "text" }],
      });
    }

    // 4. Unknown tool -> unavailable.
    appendMcpLog(config.logPath, {
      input: args,
      outputPreview: UNAVAILABLE,
      server: "agent_service",
      source: "unrecorded",
      tool: fullTool,
      ts: realTime(),
    });
    return jsonRpcOk(parsed.id, {
      content: [{ text: UNAVAILABLE, type: "text" }],
      isError: true,
    });
  };

  const handleReads = async (req: Request): Promise<Response> => {
    const rawBody = await req.text();
    let parsed: z.infer<typeof JsonRpcBody> | null = null;
    try {
      const check = JsonRpcBody.safeParse(JSON.parse(rawBody));
      parsed = check.success ? check.data : null;
    } catch {
      parsed = null;
    }

    if (parsed?.method !== "tools/call") {
      if (!isProtocolMessage(parsed?.method)) {
        return refusedMessage(req);
      }
      return dispatchToLifeServer(
        readsServerOf(agentService, config.agentId, grant),
        req,
        rawBody,
        `reads:${config.agentId}`,
        { readsFor: config.agentId }
      );
    }

    const name = parsed.params?.name ?? "";
    const args = parsed.params?.arguments ?? {};
    const fullTool = `mcp__life_connector__${name}`;

    // 1. Recorded result of the same call in this turn.
    const used = loadUsed(config.usedIndicesPath);
    const matched =
      matchRecordedCall(config.recorded, used, fullTool, args) ??
      matchRecordedCall(config.recorded, used, name, args);
    if (matched) {
      used.add(matched.index);
      saveUsed(config.usedIndicesPath, used);
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: matched.output.slice(0, 200),
        server: "life_connector",
        source: matched.isNear ? "near" : "recorded",
        tool: fullTool,
        ts: realTime(),
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: matched.output, type: "text" }],
      });
    }

    // Unknown, or not answered by the copy alone -> unrecorded.
    if (!listedReadsTools.has(name) || !SAFE_CONNECTOR_READS.has(name)) {
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: UNAVAILABLE,
        server: "life_connector",
        source: "unrecorded",
        tool: fullTool,
        ts: realTime(),
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: UNAVAILABLE, type: "text" }],
        isError: true,
      });
    }

    // 2. Execute read against the copy via production `readsServerOf`.
    try {
      const res = await dispatchToLifeServer(
        readsServerOf(agentService, config.agentId, grant),
        req,
        rawBody,
        `reads:${config.agentId}`,
        { readsFor: config.agentId }
      );
      const resText = await res.text();
      if (!res.ok) {
        appendMcpLog(config.logPath, {
          input: args,
          outputPreview: UNAVAILABLE,
          server: "life_connector",
          source: "unrecorded",
          tool: fullTool,
          ts: realTime(),
        });
        return jsonRpcOk(parsed.id, {
          content: [{ text: UNAVAILABLE, type: "text" }],
          isError: true,
        });
      }
      const rpc = ToolCallResultSchema.safeParse(
        extractJsonRpcPayload(resText)
      );
      const isErr = rpc.success && rpc.data.result?.isError === true;
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: resText.slice(0, 200),
        server: "life_connector",
        source: isErr ? "refused" : "copy-read",
        tool: fullTool,
        ts: realTime(),
      });
      return new Response(resText, {
        headers: res.headers,
        status: res.status,
      });
    } catch {
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: UNAVAILABLE,
        server: "life_connector",
        source: "unrecorded",
        tool: fullTool,
        ts: realTime(),
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: UNAVAILABLE, type: "text" }],
        isError: true,
      });
    }
  };

  /** The first basic read that fails on this copy, with why: a broken copy must stop a run before any model call. */
  const brokenReadOf = async (): Promise<string | undefined> => {
    for (const name of BASIC_READS.filter((n) => listedReadsTools.has(n))) {
      const body = JSON.stringify({
        id: 0,
        jsonrpc: "2.0",
        method: "tools/call",
        params: { arguments: {}, name },
      });
      const res = await dispatchToLifeServer(
        readsServerOf(agentService, config.agentId, grant),
        new Request("http://127.0.0.1/reads", {
          body,
          headers: { "content-type": "application/json" },
          method: "POST",
        }),
        body,
        `reads:${config.agentId}`,
        { readsFor: config.agentId }
      );
      const parsed = ToolCallResultSchema.safeParse(
        extractJsonRpcPayload(await res.text())
      );
      const result = parsed.success ? parsed.data.result : undefined;
      if (result === undefined || result.isError === true) {
        return `${name}: ${(result?.content ?? []).map((c) => c.text ?? "").join(" ")}`;
      }
    }
    return undefined;
  };

  const server = Bun.serve({
    development: false,
    fetch: (req) => {
      const { pathname } = new URL(req.url);
      if (pathname.startsWith("/mcp")) {
        return handleAgentService(req);
      }
      if (pathname.startsWith("/reads")) {
        return handleReads(req);
      }
      return new Response("not found", { status: 404 });
    },
    hostname: "127.0.0.1",
    idleTimeout: 255,
    maxRequestBodySize: 2_000_000,
    port: 0,
  });

  return {
    brokenReadOf,
    agentServiceUrl: `http://127.0.0.1:${server.port}/mcp`,
    close: async () => {
      await server.stop(true);
      db.close();
    },
    port: server.port,
    readsUrl: `http://127.0.0.1:${server.port}/reads`,
  };
}

if (import.meta.main) {
  const configPath = parseScriptArgs({ allowPositionals: true }).positionals[0];
  if (configPath === undefined || configPath === "") {
    throw new Error("usage: bun turn-replay-mcp.ts <config.json>");
  }
  const config = McpMockConfigSchema.parse(
    JSON.parse(readFileSync(configPath, "utf8"))
  );
  const started = await startReplayMcpServer(config);
  const broken = await started.brokenReadOf();
  if (broken !== undefined) {
    throw new Error(`the copy can't be read, ${broken}`);
  }
  process.stdout.write(
    `${JSON.stringify({
      agentServiceUrl: started.agentServiceUrl,
      port: started.port,
      readsUrl: started.readsUrl,
    })}\n`
  );
}
