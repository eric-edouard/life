import { createMcpHandler } from "@modelcontextprotocol/server";

import {
  agentOf,
  assignmentOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { CHAT_LOOKUPS } from "../../core/agent-tool-wire";
import { log } from "../../core/log";
import { notDone } from "../../core/refused";
import { same } from "../../core/secret";
import { buildServer } from "../../host/http/mcp";
import type { LifeServer } from "../../host/http/mcp-tool";
import { activeTurnOf } from "../agent-turns/active-turns";
import { isReadingThisLife } from "../runtimes/connector-reads";
import type { TurnCredentialGrant } from "../runtimes/session-tool-credentials";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import { AGENT_TOOL_PREFIX, CONNECTOR_TOOL } from "../runtimes/tool-results";
import type { AgentService } from "../store/agent-service-writes";
import { registeredAgentToolServer } from "./agent-tool-mcp";
import { isolatedToolRoleOf } from "./registered-agent-tool";

// In-process scoped Life tool dispatch for isolated Pi runs (D05f revision 2): positive allowlist of read-only
// reader-role context tools (`agent_service`) and `onlyLifeLookups` connector reads (`life_connector`) when
// `isReadingThisLife()`. No writes, plugins, file, network, second-Mac, signed-in site or delegation tools.

export const MAX_ISOLATED_TOOL_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Positive allowlist of read-only reader-role context tools on `agent_service`. */
const ISOLATED_AGENT_SERVICE_TOOLS: ReadonlySet<string> = new Set([
  "read_agent_turn_context",
  "read_assignment_question",
  "read_forwarded_owner_ask",
]);

const ISOLATED_CONNECTOR_TOOLS: ReadonlySet<string> = new Set(CHAT_LOOKUPS);

const CANONICAL_TOOL_NAME =
  /^mcp__(?<server>agent_service|life_connector)__(?<tool>[a-z][a-z0-9_]*)$/u;

const DATA_PREFIX = "data:";

export type IsolatedToolRequest =
  | { operation: "list" }
  | {
      arguments: Record<string, unknown>;
      name: string;
      operation: "call";
    };

export interface IsolatedToolDefinition {
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
}

export interface IsolatedToolListResult {
  tools: IsolatedToolDefinition[];
}

export interface IsolatedToolCallResult {
  content: { text: string; type: "text" }[];
  isError?: boolean;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const assertWithinLimit = (value: unknown, limitBytes: number): void => {
  const bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
  if (bytes > limitBytes) {
    throw notDone("Isolated tool response exceeds 2 MiB limit.");
  }
};

/** Verifies the live callback, exact root turn grant, active allowed role, open turn and open bound assignment. */
function requireLiveGrant(
  service: AgentService,
  grant: TurnCredentialGrant,
  live: () => boolean
): { hasAgentContextTools: boolean } {
  if (!live()) {
    throw notDone("Isolated tool grant is no longer live.");
  }
  const active = activeTurnCredentialOf(service.db, grant.turnId);
  if (
    active === undefined ||
    !same(active.key, grant.key) ||
    active.agentId !== grant.agentId ||
    active.assignmentId !== grant.assignmentId ||
    active.power !== grant.power ||
    (active.subjectId ?? null) !== (grant.subjectId ?? null) ||
    active.turnId !== grant.turnId ||
    activeTurnOf(service.db, grant.turnId)?.isToolAccessClosed === true
  ) {
    throw notDone("Isolated tool grant is no longer valid.");
  }
  const agent = agentOf(service.db, grant.agentId);
  if (agent === null || agent.status !== "active") {
    throw notDone("Isolated tool agent is not active.");
  }
  const isolatedRole = isolatedToolRoleOf(agent);
  if (!isolatedRole) {
    throw notDone("Isolated tool role is not permitted.");
  }
  const turn = turnOf(service.db, grant.turnId);
  const assignment = assignmentOf(service.db, grant.assignmentId);
  if (
    turn === null ||
    turn.ended_at !== null ||
    turn.agent_id !== grant.agentId ||
    turn.assignment_id !== grant.assignmentId ||
    assignment === null ||
    assignment.closed_at !== null ||
    (assignment.matter_id ?? undefined) !== (grant.subjectId ?? undefined)
  ) {
    throw notDone("Isolated tool turn authority has ended.");
  }
  return isolatedRole;
}

/** Reads a response body up to `limitBytes` UTF-8 bytes without unbounded buffering. */
async function readBoundedText(
  res: Response,
  limitBytes: number
): Promise<string> {
  if (res.body === null) {
    return "";
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    let part = await reader.read();
    while (!part.done) {
      total += part.value.byteLength;
      if (total > limitBytes) {
        try {
          await reader.cancel();
        } catch (error) {
          log("mcp.call", {
            error: true,
            refused: error instanceof Error ? error.name : "cancel",
          });
        }
        throw notDone("Isolated tool response exceeds 2 MiB limit.");
      }
      chunks.push(part.value);
      part = await reader.read();
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** Extracts the JSON-RPC payload from either a JSON or SSE MCP response. */
function parseMcpJsonRpc(res: Response, body: string): Record<string, unknown> {
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  let raw = body.trim();
  if (!contentType.includes("application/json")) {
    const dataLine = body
      .split(/\r?\n/u)
      .find((line) => line.startsWith(DATA_PREFIX));
    raw =
      dataLine !== undefined ? dataLine.slice(DATA_PREFIX.length).trim() : "";
  }
  if (raw === "") {
    throw notDone("Empty MCP response.");
  }
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainRecord(parsed)) {
    throw notDone("Invalid MCP response.");
  }
  return parsed;
}

/** Runs one JSON-RPC request in process against `server` and always closes it. */
async function invokeMcp(
  server: LifeServer,
  method: "tools/list" | "tools/call",
  params: Record<string, unknown> | undefined,
  clientId: string,
  extra: Record<string, string>,
  limitBytes: number
): Promise<Record<string, unknown>> {
  try {
    const res = await createMcpHandler(() => server.mcp, {}).fetch(
      new Request("http://127.0.0.1/isolated-mcp", {
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method,
          ...(params === undefined ? {} : { params }),
        }),
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        method: "POST",
      }),
      { authInfo: { clientId, extra, scopes: [], token: "" } }
    );
    if (!res.ok) {
      throw notDone(`MCP handler failed (${res.status}).`);
    }
    // Allow small JSON-RPC/SSE envelope overhead above the final response byte cap while still bounding reads.
    const raw = await readBoundedText(res, limitBytes + 64 * 1024);
    const parsed = parseMcpJsonRpc(res, raw);
    if ("error" in parsed && parsed.error !== undefined) {
      throw notDone("MCP protocol error.");
    }
    if (!isPlainRecord(parsed.result)) {
      throw notDone("Missing MCP result.");
    }
    return parsed.result;
  } finally {
    try {
      await server.mcp.close();
    } catch (error) {
      log("mcp.call", {
        error: true,
        refused: error instanceof Error ? error.name : "close",
      });
    }
  }
}

function parseListedTools(
  result: Record<string, unknown>,
  prefix: string,
  allowed: ReadonlySet<string>
): IsolatedToolDefinition[] {
  if (!Array.isArray(result.tools)) {
    throw new TypeError("Invalid MCP tools/list result.");
  }
  const tools: IsolatedToolDefinition[] = [];
  for (const item of result.tools) {
    if (
      !isPlainRecord(item) ||
      typeof item.name !== "string" ||
      !allowed.has(item.name)
    ) {
      throw notDone("Unexpected tool in isolated catalog.");
    }
    tools.push({
      description: typeof item.description === "string" ? item.description : "",
      inputSchema: isPlainRecord(item.inputSchema)
        ? item.inputSchema
        : { type: "object" },
      name: `${prefix}${item.name}`,
    });
  }
  return tools;
}

function parseCallResult(
  result: Record<string, unknown>
): IsolatedToolCallResult {
  if (!Array.isArray(result.content)) {
    throw new TypeError("Invalid MCP tools/call result.");
  }
  const content: { text: string; type: "text" }[] = [];
  for (const item of result.content) {
    if (
      !isPlainRecord(item) ||
      item.type !== "text" ||
      typeof item.text !== "string"
    ) {
      throw notDone("Unsupported content in isolated tool result.");
    }
    content.push({ text: item.text, type: "text" });
  }
  return result.isError === true ? { content, isError: true } : { content };
}

/**
 * In-process scoped Life tool dispatcher for one isolated turn grant:
 * - `list` (once per dispatcher): canonical `mcp__<server>__<tool>` catalog of read-only reader-role context tools
 *   (`agent_service`) and `onlyLifeLookups` connector reads (`life_connector`) when `isReadingThisLife()`.
 * - `call`: dispatches one positively allowlisted canonical tool and returns `{ content, isError? }`.
 * Throws on protocol/refusal errors, disallowed tools, oversized (> 2 MiB) responses, or grant loss.
 */
export function isolatedToolsOf(
  service: AgentService,
  grant: TurnCredentialGrant,
  live: () => boolean,
  maxResponseBytes = MAX_ISOLATED_TOOL_RESPONSE_BYTES
): (
  request: IsolatedToolRequest
) => Promise<IsolatedToolListResult | IsolatedToolCallResult> {
  const limitBytes =
    Number.isFinite(maxResponseBytes) && maxResponseBytes > 0
      ? Math.min(Math.floor(maxResponseBytes), MAX_ISOLATED_TOOL_RESPONSE_BYTES)
      : MAX_ISOLATED_TOOL_RESPONSE_BYTES;
  let issuedNames: Set<string> | undefined;

  const agentExtra = () => ({
    agent: grant.agentId,
    traceId: grant.traceId,
    turn: String(grant.turnId),
  });
  const readsExtra = () => ({
    readsFor: grant.agentId,
    traceId: grant.traceId,
  });

  return async (request) => {
    const raw: unknown = request;
    if (!isPlainRecord(raw)) {
      throw new TypeError("Invalid isolated tool request.");
    }
    const { hasAgentContextTools } = requireLiveGrant(service, grant, live);
    const { operation } = raw;

    if (operation === "list") {
      if (issuedNames !== undefined) {
        throw notDone("Repeated tool discovery is not allowed.");
      }
      const tools: IsolatedToolDefinition[] = [];
      if (hasAgentContextTools) {
        const agentResult = await invokeMcp(
          registeredAgentToolServer(service, grant.agentId, grant, {
            allowedTools: ISOLATED_AGENT_SERVICE_TOOLS,
          }),
          "tools/list",
          undefined,
          "registered-agent-tools",
          agentExtra(),
          limitBytes
        );
        tools.push(
          ...parseListedTools(
            agentResult,
            AGENT_TOOL_PREFIX,
            ISOLATED_AGENT_SERVICE_TOOLS
          )
        );
      }
      if (isReadingThisLife()) {
        const readsResult = await invokeMcp(
          buildServer("reads", { onlyLifeLookups: true }),
          "tools/list",
          undefined,
          `reads:${grant.agentId}`,
          readsExtra(),
          limitBytes
        );
        tools.push(
          ...parseListedTools(
            readsResult,
            CONNECTOR_TOOL,
            ISOLATED_CONNECTOR_TOOLS
          )
        );
      }
      requireLiveGrant(service, grant, live);
      const response: IsolatedToolListResult = { tools };
      assertWithinLimit(response, limitBytes);
      issuedNames = new Set(tools.map((t) => t.name));
      return response;
    }

    if (operation !== "call") {
      throw notDone("Unsupported isolated tool operation.");
    }
    const callName = raw.name;
    const callArgs = raw.arguments;
    if (typeof callName !== "string" || !isPlainRecord(callArgs)) {
      throw new TypeError("Invalid isolated tool call arguments.");
    }
    const matched = CANONICAL_TOOL_NAME.exec(callName);
    const serverName = matched?.groups?.server;
    const toolName = matched?.groups?.tool;
    if (serverName === undefined || toolName === undefined) {
      throw notDone("Malformed isolated tool name.");
    }
    if (issuedNames !== undefined && !issuedNames.has(callName)) {
      throw notDone("Tool is not in the issued isolated catalog.");
    }

    let rawResult: Record<string, unknown>;
    if (serverName === "agent_service") {
      if (
        !(hasAgentContextTools && ISOLATED_AGENT_SERVICE_TOOLS.has(toolName))
      ) {
        throw notDone("Disallowed agent_service tool.");
      }
      rawResult = await invokeMcp(
        registeredAgentToolServer(service, grant.agentId, grant, {
          allowedTools: ISOLATED_AGENT_SERVICE_TOOLS,
        }),
        "tools/call",
        { arguments: callArgs, name: toolName },
        "registered-agent-tools",
        agentExtra(),
        limitBytes
      );
    } else if (serverName === "life_connector") {
      if (!(isReadingThisLife() && ISOLATED_CONNECTOR_TOOLS.has(toolName))) {
        throw notDone("Disallowed life_connector tool.");
      }
      rawResult = await invokeMcp(
        buildServer("reads", { onlyLifeLookups: true }),
        "tools/call",
        { arguments: callArgs, name: toolName },
        `reads:${grant.agentId}`,
        readsExtra(),
        limitBytes
      );
    } else {
      throw notDone("Unknown isolated tool server.");
    }

    requireLiveGrant(service, grant, live);
    const response = parseCallResult(rawResult);
    assertWithinLimit(response, limitBytes);
    return response;
  };
}
