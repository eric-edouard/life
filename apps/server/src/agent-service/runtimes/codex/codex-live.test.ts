import { afterAll, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { runtimeFakeShell } from "../../test-support/runtime-fakes";
import {
  TEST_LAUNCH_WITHIN_MS,
  TEST_RUNTIME_TIMEOUT_MS,
} from "../../test-support/test-launch";
import type { Agent } from "../contract";
import { codexAppRuntime } from "./codex-app-runtime";

// Life's Codex runtime on the real `codex app-server` (skipped where it isn't installed), hermetic: its own Codex home,
// a local fake model speaking the Responses API, and a made-up MCP server as the agent's agent tool server. Proves the send guard's
// hook runs on MCP calls and the invalid-call stop ends a turn, on Codex itself.

const codex = Bun.which("codex");
const dir = mkdtempSync(join(tmpdir(), "life-codex-live-"));
/** The calls the made-up MCP server ran: a refused one never reaches it. */
const heard: string[] = [];
const mcp = createMcpHandler(() => {
  const server = new McpServer({ name: "made_up", version: "1" });
  const ran = (line: string) => {
    heard.push(line);
    return { content: [{ text: "ok", type: "text" as const }] };
  };
  server.registerTool(
    "send_message",
    {
      description: "Send a message",
      inputSchema: z.object({ text: z.string() }),
    },
    ({ text }) => ran(`send_message ${text}`)
  );
  server.registerTool(
    "read_note",
    { description: "Read a note", inputSchema: z.object({ id: z.string() }) },
    ({ id }) => ran(`read_note ${id}`)
  );
  return server;
});
const agentToolConnection = Bun.serve({
  fetch: (req) => mcp.fetch(req),
  hostname: "127.0.0.1",
  port: 0,
});
/** What the model is handed back for each call, in order. */
const outputs: string[] = [];
let requests = 0;

const sse = (item: unknown) =>
  new Response(
    [
      { response: { id: "r" }, type: "response.created" },
      { item, type: "response.output_item.done" },
      {
        response: {
          id: "r",
          usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
        },
        type: "response.completed",
      },
    ]
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join(""),
    { headers: { "content-type": "text/event-stream" } }
  );
const callOf = (name: string, args: unknown) => ({
  arguments: JSON.stringify(args),
  call_id: `c${requests}`,
  name,
  namespace: "mcp__desk",
  type: "function_call",
});

/** The fake model: first a send (refused by the guard), then `read_note` called wrong until the turn stops. */
const model = Bun.serve({
  fetch: async (req) => {
    if (req.method !== "POST") {
      return Response.json({ data: [], models: [] });
    }
    const body = (await req.json()) as { input: { output?: unknown }[] };
    const last = body.input.at(-1)?.output;
    if (last !== undefined) {
      outputs.push(JSON.stringify(last));
    }
    requests += 1;
    return requests === 1
      ? sse(callOf("send_message", { text: "hi" }))
      : sse(callOf("read_note", { wrong: 1 }));
  },
  hostname: "127.0.0.1",
  port: 0,
});
afterAll(() => {
  model.stop(true);
  agentToolConnection.stop(true);
});

/** The cached wrapper receives only made-up per-run settings, then replaces itself with the real Codex. */
const program = runtimeFakeShell(
  String.raw`
export CODEX_HOME="$LIFE_TEST_CODEX_HOME"
exec "$LIFE_TEST_CODEX" "$@" -c 'model_provider="fake"' -c 'model="made-up"' -c "model_providers.fake={name=\"fake\",base_url=\"http://127.0.0.1:$LIFE_TEST_CODEX_PORT/v1\",wire_api=\"responses\"}"
`,
  {
    LIFE_TEST_CODEX: codex ?? "codex",
    LIFE_TEST_CODEX_HOME: dir,
    LIFE_TEST_CODEX_PORT: String(model.port),
  }
);

const agent: Agent = {
  agentToolConnection: {
    key: "made-up-key",
    url: `http://127.0.0.1:${agentToolConnection.port}/mcp`,
  },
  effort: null,
  folder: dir,
  id: "agt_0123456789ab",
  model: null,
  title: "Agent: Test",
};

test.skipIf(!codex)(
  "live Codex: the send guard refuses an MCP server's send before the server hears it, and five wrong calls of one tool stop the turn",
  async () => {
    const rt = codexAppRuntime(true, TEST_LAUNCH_WITHIN_MS, 1000, {
      readProgram: () => program,
    });
    const run = await rt.start(agent, "go");
    // A stopped turn still carries what it spent.
    expect(await run.ended).toMatchObject({
      ok: false,
      usage: { tokensOut: expect.any(Number) },
      why: "mcp__desk__read_note was called wrong 5 times",
    });
    expect(outputs[0]).toContain("Agents don't send");
    expect(heard).toEqual([]);
    expect(outputs.slice(1).join()).toContain(
      "Invalid arguments for tool read_note"
    );
  },
  TEST_RUNTIME_TIMEOUT_MS
);
