import { join } from "node:path";
import { constants, createGzip } from "node:zlib";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import { CHAT_LOOKUPS } from "../../core/agent-tool-wire";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { LIFE_CODE_DIR } from "../../core/paths";
import { briefText } from "../../models/prompt-parts";
import {
  registeredPluginActions,
  registeredPluginTools,
} from "../../plugins/loader";
import { mintPluginActionProposal } from "../../plugins/plugin-actions";
import { connector, connectorOrigin } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { appKindOfAuth, SCOPES } from "./auth";
import type { LifeServer } from "./mcp-tool";
import { lifeServerOf, tool } from "./mcp-tool";
import { AGENT_TOOLS } from "./tools/agent-tools";
import { AI_ACCOUNT_TOOLS } from "./tools/ai-account-tools";
import { APPOINTMENT_TOOLS } from "./tools/appointment-tools";
import { DESIGN_TOOLS } from "./tools/design-tools";
import { EVENT_TOOLS, registerEvents } from "./tools/event-tools";
import { HOST_TOOLS } from "./tools/host-tools";
import { INSTRUCTION_TOOLS } from "./tools/instruction-tools";
import { LIFE_STATUS_TOOLS } from "./tools/life-status-tools";
import { MATTER_TOOLS } from "./tools/matter-tools";
import { MEMORY_READ_TOOLS } from "./tools/memory-read-tools";
import { MESSAGING_TOOLS } from "./tools/messaging-tools";
import { MONEY_TOOLS } from "./tools/money-tools";
import { OWNER_REQUEST_AND_CONVERSATION_TOOLS } from "./tools/owner-request-tools";
import { PAIRING_TOOLS } from "./tools/pairing-tools";
import { PEER_CONNECTOR_TOOLS } from "./tools/peer-connector-tools";
import { SETTING_TOOLS } from "./tools/setting-tools";
import { connectorWriteOf } from "./tools/shared-write";
import { SHARED_WRITES } from "./tools/shared-writes";
import { TODO_LIST_TOOLS } from "./tools/todo-list-tools";

// Life's connector: one MCP server, served by the gateway on loopback (`serve`, server.ts; a tunnel forwards
// the `connector` setting's origin to it) at /mcp, for Claude and ChatGPT. Every tool calls the same read function as the memory CLI (`bun life memory ...`), so there is
// no second implementation. Its writes are `CONNECTOR_WRITES` (`core/write-allowlists.ts`), each on his explicit word, and nothing else
// (`.claude/rules/acts-and-sends.md`). Built `reads` (`buildServer("reads")`), for every agent session of his own Life at the agent tool server (`/reads/<agt_…>`, `isReadingThisLife`), it registers only the reads, each within `READ_BUDGET`.
// Auth: a Bearer JWT that the connector's OAuth server issued for this resource (EdDSA, `life:read`), to the owner only.

const ICONS: Record<string, string> = {
  "/icon-512.png": "image/png",
  "/icon.svg": "image/svg+xml",
};

/** Every tool of the connector, by family (`tools/`), then the writes it shares with the agent tool server, in the order `tools/list` gives them. */
export const CONNECTOR_TOOLS = [
  ...MEMORY_READ_TOOLS,
  ...LIFE_STATUS_TOOLS,
  ...MATTER_TOOLS,
  ...OWNER_REQUEST_AND_CONVERSATION_TOOLS,
  ...AGENT_TOOLS,
  ...INSTRUCTION_TOOLS,
  ...SETTING_TOOLS,
  ...DESIGN_TOOLS,
  ...TODO_LIST_TOOLS,
  ...APPOINTMENT_TOOLS,
  ...MONEY_TOOLS,
  ...MESSAGING_TOOLS,
  ...EVENT_TOOLS,
  ...PAIRING_TOOLS,
  ...PEER_CONNECTOR_TOOLS,
  ...HOST_TOOLS,
  ...AI_ACCOUNT_TOOLS,
  ...SHARED_WRITES.map(connectorWriteOf),
];

const BUILT_IN_TOOL_NAMES = new Set(CONNECTOR_TOOLS.map((t) => t.name));
const MAX_PLUGIN_ERROR_CHARS = 2000;

// At most 512 characters (OpenAI's guidance; a test checks it): the rules every tool shares, said once.
const instructions = () => briefText("connector-instructions.v4");

export interface BuildServerOptions {
  agentRole?: LifeServer["agentRole"];
  onlyLifeLookups?: boolean;
  excludeTools?: readonly string[];
  /** The main session's reads: the only agent's that hold his conversation with Life (`read_life_conversation`). */
  isMainSession?: true;
  appKind?: LifeServer["appKind"];
}

/**
 * The connector's tools, without its transport or auth: `createMcp` serves it over HTTP; `reads`: only the
 * tools that read are registered, none that writes or acts, served by the agent tool server (`/reads/<agt_…>`) to every agent
 * session of his own Life (`isReadingThisLife`).
 */
export function buildServer(
  mode: "connector" | "reads" = "connector",
  options?: BuildServerOptions
): LifeServer {
  // For registered agents (reads only) the connector may be off: no icons.
  const origin = connectorOrigin();
  const mcp = new McpServer(
    {
      icons:
        origin !== undefined && origin !== ""
          ? [
              {
                mimeType: "image/svg+xml",
                sizes: ["any"],
                src: `${origin}/icon.svg`,
              },
              {
                mimeType: "image/png",
                sizes: ["512x512"],
                src: `${origin}/icon-512.png`,
              },
            ]
          : undefined,
      name: "Life",
      title: "Life",
      version: "1.0.0",
    },
    {
      // Each request builds its own server: the list never changes under one, so no client is told to keep listening.
      capabilities: { tools: { listChanged: false } },
      ...(mode === "connector" ? { instructions: instructions() } : {}),
    }
  );
  const server = lifeServerOf(mode, mcp);
  if (options?.agentRole !== undefined) {
    server.agentRole = options.agentRole;
  }
  if (options?.appKind !== undefined) {
    server.appKind = options.appKind;
  }
  if (mode === "reads" && options?.isMainSession) {
    server.isMainSession = true;
  }
  server.onlyLifeLookups = options?.onlyLifeLookups;
  server.excludeTools = new Set([
    ...(options?.excludeTools ?? []),
    ...(mode === "reads" && !server.isMainSession
      ? ["read_life_conversation"]
      : []),
  ]);
  for (const t of CONNECTOR_TOOLS) {
    if (options?.onlyLifeLookups !== true || CHAT_LOOKUPS.includes(t.name))
      tool(server, t);
  }
  if (options?.onlyLifeLookups === true) return server;
  registerEvents(server);
  for (const pt of registeredPluginTools()) {
    if (BUILT_IN_TOOL_NAMES.has(pt.name)) {
      log("plugins.skip", {
        dir: pt.pluginId,
        reason: `plugin tool "${pt.name}" shadows built-in tool`,
      });
      continue;
    }
    tool(server, {
      access: "read",
      input: pt.input,
      isData: true,
      name: pt.name,
      run: async (args) => {
        try {
          return await pt.run(args);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          throw new Error(
            asDataOf(pt.name, msg.slice(0, MAX_PLUGIN_ERROR_CHARS)),
            { cause: error }
          );
        }
      },
      says: pt.description,
      surfaces: ["connector", "reads"],
    });
  }
  for (const pa of registeredPluginActions()) {
    if (BUILT_IN_TOOL_NAMES.has(pa.name)) {
      log("plugins.skip", {
        dir: pa.pluginId,
        reason: `plugin action "${pa.name}" shadows built-in tool`,
      });
      continue;
    }
    tool(server, {
      access: "read",
      input: pa.input,
      isData: true,
      name: pa.name,
      run: async (args) => {
        try {
          const result = await pa.propose(args);
          if (result.payload !== undefined && pa.execute !== undefined) {
            const proposalId = mintPluginActionProposal({
              actionName: pa.actionName,
              installId: pa.installId,
              payload: result.payload,
              pluginId: pa.pluginId,
              proposal: result,
            });
            return {
              ...result,
              actionName: pa.actionName,
              pluginId: pa.pluginId,
              proposalId,
            };
          }
          return result;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          throw new Error(
            asDataOf(pa.name, msg.slice(0, MAX_PLUGIN_ERROR_CHARS)),
            { cause: error }
          );
        }
      },
      says: `Propose (read-only; returns a card draft for submit_request_for_owner, executes nothing): ${pa.description}`,
      surfaces: ["connector", "reads"],
    });
  }
  return server;
}

const MIN_GZIP_BYTES = 1024;

/** True when `accept-encoding` explicitly allows `gzip` (or `*`) with q > 0. */
export function acceptsGzip(header: string | null): boolean {
  if (header === null || header === "") {
    return false;
  }
  let gzipQ: number | undefined;
  let wildcardQ: number | undefined;
  for (const part of header.toLowerCase().split(",")) {
    const [rawName, ...params] = part.trim().split(";");
    const name = rawName?.trim();
    if (name !== "gzip" && name !== "*") {
      continue;
    }
    let q = 1;
    for (const p of params) {
      const [k, v] = p.trim().split("=");
      if (k?.trim() === "q" && v !== undefined) {
        const parsed = Number(v.trim());
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    if (name === "gzip") {
      gzipQ = q;
    } else {
      wildcardQ = q;
    }
  }
  return (gzipQ ?? wildcardQ ?? 0) > 0;
}

const withVaryAcceptEncoding = (headers: Headers) => {
  const existing = headers.get("vary");
  if (existing === null || existing === "") {
    headers.set("vary", "Accept-Encoding");
    return;
  }
  const has = existing
    .split(",")
    .some((t) => t.trim().toLowerCase() === "accept-encoding");
  if (!has) {
    headers.set("vary", `${existing}, Accept-Encoding`);
  }
};

const gzipSseBody = (body: ReadableStream<Uint8Array>) => {
  const gzip = createGzip();
  const reader = body.getReader();
  const pending: Uint8Array[] = [];
  let closed = false;
  const isClosed = () => closed;
  let gzipError: Error | undefined;
  const closeUpstream = (reason?: unknown) => {
    closed = true;
    gzip.destroy();
    return reader.cancel(reason).catch((error: unknown) => {
      log("mcp.call", {
        error: true,
        refused: error instanceof Error ? error.name : "cancel",
      });
    });
  };
  gzip.on("data", (chunk: Buffer) => {
    pending.push(new Uint8Array(chunk));
  });
  gzip.on("error", (err) => {
    gzipError = err;
    void closeUpstream(err);
  });
  const drain = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (pending.length === 0) {
      return false;
    }
    for (const chunk of pending) {
      controller.enqueue(chunk);
    }
    pending.length = 0;
    return true;
  };
  const writeAndFlush = (chunk: Uint8Array) =>
    new Promise<void>((resolve, reject) => {
      if (gzipError) {
        reject(gzipError);
        return;
      }
      if (closed || gzip.destroyed) {
        resolve();
        return;
      }
      const settle = (err?: Error) => {
        gzip.off("error", onError);
        gzip.off("close", onClose);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };
      const onError = (err: Error) => settle(err);
      const onClose = () => settle(gzipError);
      gzip.once("error", onError);
      gzip.once("close", onClose);
      gzip.write(chunk, (writeErr) => {
        if (writeErr) {
          settle(writeErr);
          return;
        }
        if (closed || gzip.destroyed) {
          settle(gzipError);
          return;
        }
        // Flush each SSE frame immediately so progress notifications never stall.
        gzip.flush(constants.Z_SYNC_FLUSH, () => settle(gzipError));
      });
    });
  const finishGzip = () =>
    new Promise<void>((resolve, reject) => {
      if (gzipError) {
        reject(gzipError);
        return;
      }
      if (closed || gzip.destroyed) {
        resolve();
        return;
      }
      const settle = (err?: Error) => {
        gzip.off("end", onEnd);
        gzip.off("error", onError);
        gzip.off("close", onClose);
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };
      const onEnd = () => settle();
      const onError = (err: Error) => settle(err);
      const onClose = () => settle(gzipError);
      gzip.once("end", onEnd);
      gzip.once("error", onError);
      gzip.once("close", onClose);
      gzip.end();
    });

  return new ReadableStream<Uint8Array>({
    cancel: (reason) => closeUpstream(reason),
    // Pull-driven so downstream backpressure pauses upstream reads; returns after each flushed SSE chunk.
    pull: async (controller) => {
      try {
        while (!isClosed()) {
          const { done, value } = await reader.read();
          if (done) {
            await finishGzip();
            if (!isClosed()) {
              closed = true;
              drain(controller);
              controller.close();
            }
            return;
          }
          if (value.byteLength === 0) {
            continue;
          }
          await writeAndFlush(value);
          if (gzipError) {
            throw gzipError;
          }
          if (!isClosed() && drain(controller)) {
            return;
          }
        }
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        await closeUpstream(error);
        try {
          controller.error(error);
        } catch {
          // Stream may already be cancelled/closed by downstream.
        }
      }
    },
  });
};

/** Compresses eligible `/mcp` JSON (buffered >= 1 KiB) and SSE (`Z_SYNC_FLUSH` streaming) responses when negotiated. */
export async function maybeGzipMcpResponse(
  req: Request,
  res: Response
): Promise<Response> {
  if (
    req.method === "HEAD" ||
    res.status === 204 ||
    res.status === 304 ||
    res.body === null ||
    res.headers.has("content-encoding")
  ) {
    return res;
  }
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  const isSse = contentType.includes("text/event-stream");
  const isJson =
    contentType.includes("application/json") ||
    contentType.includes("text/plain");
  if (!(isSse || isJson)) {
    return res;
  }
  const headers = new Headers(res.headers);
  withVaryAcceptEncoding(headers);
  if (!acceptsGzip(req.headers.get("accept-encoding"))) {
    return new Response(res.body, {
      headers,
      status: res.status,
      statusText: res.statusText,
    });
  }
  if (isSse) {
    headers.set("content-encoding", "gzip");
    headers.delete("content-length");
    return new Response(gzipSseBody(res.body), {
      headers,
      status: res.status,
      statusText: res.statusText,
    });
  }
  const raw = new Uint8Array(await res.arrayBuffer());
  if (raw.byteLength < MIN_GZIP_BYTES) {
    return new Response(raw, {
      headers,
      status: res.status,
      statusText: res.statusText,
    });
  }
  const compressed = Bun.gzipSync(raw);
  headers.set("content-encoding", "gzip");
  headers.set("content-length", String(compressed.byteLength));
  return new Response(compressed, {
    headers,
    status: res.status,
    statusText: res.statusText,
  });
}

const isBunServer = (
  env: unknown
): env is Pick<Bun.Server<undefined>, "timeout"> =>
  typeof env === "object" &&
  env !== null &&
  "timeout" in env &&
  typeof env.timeout === "function";

/**
 * The connector's routes: `/mcp` (behind the port's admission, `admittedPort`), the protected-resource metadata
 * (naming `issuer`) and the icons.
 */
export function createMcp(issuer: string) {
  const { resource } = connector();
  // The SDK's own rejections (a request it refuses before any handler) are logged by their class: its text can quote the request.
  const onerror = () => log("mcp.call", { error: true, refused: "rejected" });
  const handlerFor = (appKind: LifeServer["appKind"]) =>
    createMcpHandler(() => buildServer("connector", { appKind }).mcp, {
      onerror,
    });
  const handlers = {
    phone: handlerFor("phone"),
    macApp: handlerFor("macApp"),
    other: handlerFor("other"),
  };
  const resourceMetadata = () =>
    Response.json({
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      resource,
      scopes_supported: SCOPES,
    });
  const app = new Hono<Admitted>()
    .all("/mcp", async (c) => {
      const req = c.req.raw;
      const auth = c.get("auth");
      // A call may run for minutes (Ask Life's turn): Bun's longest idle wait, not its 10 s default.
      if (isBunServer(c.env)) {
        c.env.timeout(req, 255);
      }
      const handler = handlers[appKindOfAuth(auth)];
      return await maybeGzipMcpResponse(
        req,
        await handler.fetch(req, { authInfo: auth })
      );
    })
    .all("/.well-known/oauth-protected-resource", resourceMetadata)
    .all("/.well-known/oauth-protected-resource/mcp", resourceMetadata);
  for (const [path, type] of Object.entries(ICONS)) {
    app.all(
      path,
      () =>
        new Response(Bun.file(join(LIFE_CODE_DIR, "assets", "icon", path)), {
          headers: {
            "cache-control": "public, max-age=86400",
            "content-type": type,
          },
        })
    );
  }
  return app;
}
