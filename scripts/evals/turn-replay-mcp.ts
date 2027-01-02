import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";

import { isReplayedCopy } from "@life/server/src/core/clock";
import { recordIntent } from "@life/server/src/core/replay";
import { admittedPort } from "@life/server/src/host/http/auth";
import { createMcp } from "@life/server/src/host/http/mcp";
import { z } from "zod";

import { replayTokens } from "./replay-connector";
import {
  matchRecordedCall,
  NOT_RECORDED,
  type RecordedToolCall,
} from "./turn-replay-hook";

// Replay MCP server for `scripts/evals/replay-turns.ts`:
// Serves both `/reads` (`life_connector`) and `/mcp` (`agent_service`) on a loopback port.
// For every `tools/call`, enforces the plan's exact 4-tier mock order:
//   1. Recorded result of the same call in that turn (`source: "recorded"`)
//   2. Read from the replayed copy via `createMcp("replay")` (`source: "copy-read"`)
//   3. Write -> records intent in `REPLAY_INTENTS` and returns a real-shaped receipt (`source: "write-intent"`)
//   4. Otherwise -> "not recorded in this replay" (`source: "unrecorded"`)

export interface McpMockConfig {
  agentName: string;
  logPath: string;
  recorded: RecordedToolCall[];
  role: "main" | "worker";
  token: string;
  usedIndicesPath: string;
}

export interface McpCallLogEntry {
  input: Record<string, unknown>;
  outputPreview: string;
  server: "agent_service" | "life_connector";
  source: "copy-read" | "recorded" | "unrecorded" | "write-intent";
  tool: string;
}

/** Real-shaped receipts for agent-service write tools that do not live on the connector. */
const AGENT_WRITE_TOOLS: Record<
  string,
  {
    description: string;
    inputSchema: Record<string, unknown>;
    receipt: (args: Record<string, unknown>) => Record<string, unknown>;
  }
> = {
  change_directory_entry: {
    description: "Record a directory change intent (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({ ok: true, replay: "intent recorded" }),
  },
  change_registered_agent: {
    description: "Start, change, or end a registered agent (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: (a) => ({
      agentId: "agt_replay_mock",
      ok: true,
      replay: "intent recorded",
      verb: a.verb ?? "start",
    }),
  },
  change_todo_item: {
    description: "Change a to-do item (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({
      id: "todo_replay_mock",
      ok: true,
      replay: "intent recorded",
    }),
  },
  correct_memory: {
    description: "Record a memory correction (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({ ok: true, replay: "intent recorded" }),
  },
  create_web_page_draft: {
    description: "Create a Life web page draft (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({ draftId: "draft_replay_mock", ok: true }),
  },
  end_matter: {
    description: "End this assignment's matter (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: {
        outcome: { type: "string" },
        reason: { type: "string" },
      },
      type: "object",
    },
    receipt: (a) => ({
      ended: true,
      outcome: a.outcome ?? "closed",
      replay: "intent recorded",
    }),
  },
  forward_owner_ask_to_agent: {
    description: "Hand the owner's ask to a worker (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: {
        ask: { type: "string" },
        matterId: { type: "string" },
      },
      type: "object",
    },
    receipt: () => ({
      agentId: "agt_replay_worker",
      assignmentId: "asg_replay_mock",
      forwarded: true,
      replay: "intent recorded",
    }),
  },
  note_agent_progress: {
    description:
      "Record a short progress note for the current turn (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: { note: { type: "string" } },
      type: "object",
    },
    receipt: () => ({ noted: true, replay: "intent recorded" }),
  },
  publish_web_page: {
    description: "Publish a Life web page (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({
      ok: true,
      replay: "intent recorded",
      url: "https://replay.local/p/mock",
    }),
  },
  replace_matter_work_notes: {
    description: "Replace the matter's work notes (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({ ok: true, replay: "intent recorded" }),
  },
  report_work_result: {
    description:
      "Report a worker's result back to the owner (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: {
        summary: { type: "string" },
        text: { type: "string" },
      },
      type: "object",
    },
    receipt: () => ({ delivered: true, replay: "intent recorded" }),
  },
  set_assignment_wake_conditions: {
    description: "Set wake conditions for this assignment (mocked in replay).",
    inputSchema: { additionalProperties: true, properties: {}, type: "object" },
    receipt: () => ({ ok: true, parked: true, replay: "intent recorded" }),
  },
  submit_request_for_owner: {
    description:
      "Submit a request card for the owner to decide (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: {
        options: { type: "array" },
        title: { type: "string" },
      },
      type: "object",
    },
    receipt: (a) => ({
      id: "req_replay_mock",
      replay: "intent recorded",
      status: "open",
      title: typeof a.title === "string" ? a.title : "mock request",
    }),
  },
  wait_for_event: {
    description:
      "Park this assignment waiting for an event or time (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: {
        reason: { type: "string" },
        until: { type: "string" },
      },
      type: "object",
    },
    receipt: () => ({ parked: true, replay: "intent recorded" }),
  },
  withdraw_request_for_owner: {
    description: "Withdraw an open request card (mocked in replay).",
    inputSchema: {
      additionalProperties: true,
      properties: { id: { type: "string" } },
      type: "object",
    },
    receipt: (a) => ({
      id: a.id ?? "req_replay_mock",
      replay: "intent recorded",
      withdrawn: true,
    }),
  },
};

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
  agentName: z.string(),
  logPath: z.string(),
  recorded: z.array(
    z.object({
      input: z.record(z.string(), z.unknown()),
      output: z.string(),
      tool: z.string(),
    })
  ),
  role: z.enum(["main", "worker"]),
  token: z.string(),
  usedIndicesPath: z.string(),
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

/**
 * Starts the replay MCP HTTP server on `127.0.0.1:0` in a replayed copy's environment.
 * Exposes `/reads` (`life_connector`) and `/mcp` (`agent_service`).
 */
export function startReplayMcpServer(config: McpMockConfig) {
  if (!isReplayedCopy()) {
    throw new Error("turn-replay-mcp serves a replayed copy only");
  }
  const connectorApp = admittedPort(
    createMcp("replay"),
    replayTokens({ [config.token]: config.agentName })
  );

  const handleAgentService = async (req: Request): Promise<Response> => {
    const body = JsonRpcBody.parse(await req.json());
    if (body.method === "initialize") {
      return jsonRpcOk(body.id, {
        capabilities: { tools: {} },
        protocolVersion: "2024-11-05",
        serverInfo: { name: "agent_service", version: "1.0.0" },
      });
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/list") {
      const tools = Object.entries(AGENT_WRITE_TOOLS).map(([name, def]) => ({
        description: def.description,
        inputSchema: def.inputSchema,
        name,
      }));
      return jsonRpcOk(body.id, { tools });
    }
    if (body.method === "tools/call") {
      const name = body.params?.name ?? "";
      const args = body.params?.arguments ?? {};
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
          source: "recorded",
          tool: fullTool,
        });
        return jsonRpcOk(body.id, {
          content: [{ text: matched.output, type: "text" }],
        });
      }

      // 3. Write -> record intent and return a receipt in that tool's real shape.
      const writeDef = AGENT_WRITE_TOOLS[name];
      if (writeDef) {
        recordIntent({ agent: config.agentName, args, tool: name });
        const receiptText = JSON.stringify(writeDef.receipt(args));
        appendMcpLog(config.logPath, {
          input: args,
          outputPreview: receiptText.slice(0, 200),
          server: "agent_service",
          source: "write-intent",
          tool: fullTool,
        });
        return jsonRpcOk(body.id, {
          content: [{ text: receiptText, type: "text" }],
        });
      }

      // 4. Else: not recorded.
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: NOT_RECORDED,
        server: "agent_service",
        source: "unrecorded",
        tool: fullTool,
      });
      return jsonRpcOk(body.id, {
        content: [{ text: NOT_RECORDED, type: "text" }],
        isError: true,
      });
    }
    return jsonRpcOk(body.id, {});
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

    if (parsed?.method === "tools/call") {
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
          source: "recorded",
          tool: fullTool,
        });
        return jsonRpcOk(parsed.id, {
          content: [{ text: matched.output, type: "text" }],
        });
      }

      // 2. Forward to Life's replay connector (reads from the copy; writes record intents).
      const forwardedUrl = new URL(req.url);
      forwardedUrl.pathname = "/mcp";
      const headers = new Headers(req.headers);
      headers.set("authorization", `Bearer ${config.token}`);
      const res = await connectorApp.fetch(
        new Request(forwardedUrl, {
          body: rawBody,
          headers,
          method: req.method,
        })
      );
      const resText = await res.text();
      if (res.ok && !resText.includes('"isError":true')) {
        const isWrite = name in AGENT_WRITE_TOOLS;
        appendMcpLog(config.logPath, {
          input: args,
          outputPreview: resText.slice(0, 200),
          server: "life_connector",
          source: isWrite ? "write-intent" : "copy-read",
          tool: fullTool,
        });
        return new Response(resText, {
          headers: res.headers,
          status: res.status,
        });
      }

      // 4. Fallback: not recorded.
      appendMcpLog(config.logPath, {
        input: args,
        outputPreview: NOT_RECORDED,
        server: "life_connector",
        source: "unrecorded",
        tool: fullTool,
      });
      return jsonRpcOk(parsed.id, {
        content: [{ text: NOT_RECORDED, type: "text" }],
        isError: true,
      });
    }

    // Forward initialize / tools/list / notifications to connectorApp at /mcp.
    const forwardedUrl = new URL(req.url);
    forwardedUrl.pathname = "/mcp";
    const headers = new Headers(req.headers);
    headers.set("authorization", `Bearer ${config.token}`);
    return connectorApp.fetch(
      new Request(forwardedUrl, {
        body: rawBody || undefined,
        headers,
        method: req.method,
      })
    );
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
    agentServiceUrl: `http://127.0.0.1:${server.port}/mcp`,
    close: () => server.stop(true),
    port: server.port,
    readsUrl: `http://127.0.0.1:${server.port}/reads`,
  };
}

if (import.meta.main) {
  const configPath = process.argv[2];
  if (configPath === undefined || configPath === "") {
    throw new Error("usage: bun turn-replay-mcp.ts <config.json>");
  }
  const config = McpMockConfigSchema.parse(
    JSON.parse(readFileSync(configPath, "utf8"))
  );
  const started = startReplayMcpServer(config);
  process.stdout.write(
    `${JSON.stringify({
      agentServiceUrl: started.agentServiceUrl,
      port: started.port,
      readsUrl: started.readsUrl,
    })}\n`
  );
}
