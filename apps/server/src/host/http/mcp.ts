import { join } from "node:path";

import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { Hono } from "hono";

import { log } from "../../core/log";
import { LIFE_CODE_DIR } from "../../core/paths";
import { briefText } from "../../models/prompt-parts";
import { connector, connectorOrigin } from "../connector/connector-http";
import type { Admitted } from "./auth";
import { SCOPES } from "./auth";
import type { LifeServer } from "./mcp-tool";
import { lifeServerOf, tool } from "./mcp-tool";
import { AGENT_TOOLS } from "./tools/agent-tools";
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
  ...HOST_TOOLS,
  ...SHARED_WRITES.map(connectorWriteOf),
];

// At most 512 characters (OpenAI's guidance; a test checks it): the rules every tool shares, said once.
const instructions = () => briefText("connector-instructions.v4");

/**
 * The connector's tools, without its transport or auth: `createMcp` serves it over HTTP; `reads`: only the
 * tools that read are registered, none that writes or acts, served by the agent tool server (`/reads/<agt_…>`) to every agent
 * session of his own Life (`isReadingThisLife`).
 */
export function buildServer(
  mode: "connector" | "reads" = "connector"
): LifeServer {
  // For registered agents (reads only) the connector may be off: no icons.
  const origin = connectorOrigin();
  const mcp = new McpServer(
    {
      icons: origin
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
    { instructions: instructions() }
  );
  const server = lifeServerOf(mode, mcp);
  for (const t of CONNECTOR_TOOLS) {
    tool(server, t);
  }
  registerEvents(server);
  return server;
}

/**
 * The connector's routes: `/mcp` (behind the port's admission, `admittedPort`), the protected-resource metadata
 * (naming `issuer`) and the icons.
 */
export function createMcp(issuer: string) {
  const { resource } = connector();
  // The SDK's own rejections (a request it refuses before any handler) are logged by their class: its text can quote the request.
  const handler = createMcpHandler(() => buildServer().mcp, {
    onerror: () => log("mcp.call", { error: true, refused: "rejected" }),
  });
  const resourceMetadata = () =>
    Response.json({
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      resource,
      scopes_supported: SCOPES,
    });
  const app = new Hono<Admitted>()
    .all("/mcp", (c) => {
      const req = c.req.raw;
      // A call may run for minutes (Ask Life's turn): Bun's longest idle wait, not its 10 s default.
      (c.env as Bun.Server<undefined> | undefined)?.timeout?.(req, 255);
      return handler.fetch(req, { authInfo: c.get("auth") });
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
