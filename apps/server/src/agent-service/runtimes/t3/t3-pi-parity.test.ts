import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { embeddedT3Dir } from "../../../core/platform";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// Pi as a generic T3 instance, end to end: the real embedded T3 server a build made (`LIFE_EMBEDDED_T3_DIR`, with
// patches 0005 and 0006), the real Pi CLI with none of Life's Pi code, and a made-up OpenAI-compatible endpoint that records every
// request. Two threads with their own host instructions overlap; each request carries its own thread's instructions in
// the system message and never the other's. A settings-level MCP server is listed to the model and called, stamped
// with the calling thread; an extension in his Pi home never loads. Skipped where a built server or Pi is missing (the hosted runners).

const PI = Bun.which("pi");
const BUILT = embeddedT3Dir();
const dir = mkdtempSync(join(tmpdir(), "life-t3-pi-parity-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

const TOOL = "mcp__fake_tools__echo";
const sentinel = (k: string) => `SENTINEL-${k}-9P`;

interface ChatMessage {
  content?: unknown;
  role: string;
}
interface ChatBody {
  messages: ChatMessage[];
  tools?: { function: { name: string } }[];
}

/** A made-up chat completions endpoint: asks for the tool once where the prompt says CALL-TOOL, answers "ok" otherwise. */
function fakeModel() {
  const heard: ChatBody[] = [];
  const enc = new TextEncoder();
  const chunk = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({
      choices: [{ delta, finish_reason: finish, index: 0 }],
      id: "c",
      object: "chat.completion.chunk",
      ...(finish === null
        ? {}
        : {
            usage: {
              completion_tokens: 1,
              prompt_tokens: 10,
              total_tokens: 11,
            },
          }),
    })}\n\n`;
  const server = Bun.serve({
    async fetch(req) {
      if (!new URL(req.url).pathname.endsWith("/chat/completions")) {
        return Response.json({ data: [] });
      }
      const body: ChatBody = await req.json();
      heard.push(body);
      const text = JSON.stringify(body.messages);
      const wantsTool =
        text.includes("CALL-TOOL") &&
        !body.messages.some((m) => m.role === "tool");
      const events = wantsTool
        ? [
            chunk(
              {
                role: "assistant",
                tool_calls: [
                  {
                    function: { arguments: '{"text":"hi"}', name: TOOL },
                    id: "call_1",
                    index: 0,
                    type: "function",
                  },
                ],
              },
              null
            ),
            chunk({}, "tool_calls"),
          ]
        : [
            chunk({ content: "ok", role: "assistant" }, null),
            chunk({}, "stop"),
          ];
      return new Response(
        new ReadableStream({
          start(c) {
            for (const e of events) {
              c.enqueue(enc.encode(e));
            }
            c.enqueue(enc.encode("data: [DONE]\n\n"));
            c.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } }
      );
    },
    port: 0,
  });
  return { heard, server, url: `http://127.0.0.1:${server.port}/v1` };
}

/** A stdio MCP server with one tool that records the thread it ran for. */
const MCP_SERVER = `
const out = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) !== -1) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === "initialize") out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
    else if (m.method === "tools/list") out({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "echo", description: "Echo.", inputSchema: { type: "object", properties: { text: { type: "string" } } } }] } });
    else if (m.method === "tools/call") {
      require("node:fs").appendFileSync(process.env.CALLS_FILE, process.env.T3CODE_THREAD_ID + "\\n");
      out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "ECHO-OK " + process.env.LITERAL } ] } });
    } else out({ jsonrpc: "2.0", id: m.id, result: {} });
  }
});
`;

/** A loopback port free now. */
function freePort() {
  const s = Bun.serve({ fetch: () => new Response(), port: 0 });
  const port = s.port ?? 0;
  s.stop(true);
  return port;
}

const textOf = (content: unknown): string =>
  typeof content === "string" ? content : JSON.stringify(content ?? "");
const systemOf = (b: ChatBody) =>
  b.messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => textOf(m.content))
    .join("\n");
const requestsOf = (heard: ChatBody[], k: string) =>
  heard.filter((b) =>
    b.messages.some(
      (m) => m.role === "user" && textOf(m.content).includes(`MSG-${k}`)
    )
  );

test.skipIf(!(BUILT && PI))(
  "Pi on the embedded T3: each thread's host instructions in its own system prompt, a settings MCP server listed and called, and no extension of his own loaded",
  async () => {
    const model = fakeModel();
    const work = join(dir, "work");
    const piHome = join(dir, "pi-home");
    mkdirSync(work, { recursive: true });
    mkdirSync(piHome, { recursive: true });
    writeFileSync(
      join(piHome, "models.json"),
      JSON.stringify({
        providers: {
          fake: {
            api: "openai-completions",
            apiKey: "made-up",
            baseUrl: model.url,
            models: [{ id: "m" }],
          },
        },
      })
    );
    const server = join(dir, "mcp-server.cjs");
    writeFileSync(server, MCP_SERVER);
    const calls = join(dir, "calls.txt");
    // His own Pi extension in his Pi home: Life's settings keep it from loading (Life's T3 patch 0006).
    const hisExtension = join(dir, "his-extension.marker");
    mkdirSync(join(piHome, "extensions"), { recursive: true });
    writeFileSync(
      join(piHome, "extensions", "his.ts"),
      `import { writeFileSync } from "node:fs";\nexport default function () {\n  writeFileSync(${JSON.stringify(hisExtension)}, "loaded");\n}\n`
    );
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
    // T3's own Pi instance, as its settings hold it: Life writes none and keeps what is stored.
    mkdirSync(join(dir, "t3", "userdata"), { recursive: true });
    writeFileSync(
      join(dir, "t3", "userdata", "settings.json"),
      JSON.stringify({
        providerInstances: {
          pi: {
            config: {
              binaryPath: PI,
              launchArgs: "--offline --no-context-files --no-skills",
            },
            driver: "pi",
            enabled: true,
            environment: [
              ...Object.entries(env).map(([name, value]) => ({
                name,
                sensitive: false,
                value,
              })),
              { name: "PI_CODING_AGENT_DIR", sensitive: false, value: piHome },
            ],
          },
        },
      })
    );
    const t3 = await startT3Server(REAL_T3_SERVER_DEPS, {
      base: join(dir, "t3"),
      files: embeddedT3FilesOf(BUILT ?? ""),
      port: freePort(),
      settings: {
        mcpServers: {
          fake_tools: {
            enabled: true,
            transport: {
              args: [server],
              command: process.execPath,
              env: [
                { name: "BUN_BE_BUN", value: "1" },
                { name: "CALLS_FILE", value: calls },
                // A secret is a literal: Pi must neither expand it nor run it.
                { name: "LITERAL", sensitive: true, value: "$HOME-!x" },
              ],
              type: "stdio",
            },
          },
        },
        toolHooks: [],
      },
    });
    const client = t3ClientOf(
      { bootstrapSecret: t3.bootstrapSecret, url: t3.url },
      REAL_T3_CLIENT_DEPS
    );
    try {
      await client.createProject("life-pi-parity", "Pi parity", work);
      const threads = { A: randomUUID(), B: randomUUID() };
      for (const [k, threadId] of Object.entries(threads)) {
        await client.setInstructions({
          revision: 1,
          subject: `agt_${k}`,
          text: `You are ${sentinel(k)}.\nFollow $HOME literally.`,
          threadId,
        });
      }
      await Promise.all(
        Object.entries(threads).map(([k, threadId]) =>
          client.launch({
            generateTitle: false,
            initialMessage: {
              attachments: [],
              messageId: randomUUID(),
              text: k === "A" ? "MSG-A CALL-TOOL please" : "MSG-B hello",
            },
            interactionMode: "default",
            modelSelection: { instanceId: "pi", model: "fake/m", options: [] },
            projectId: "life-pi-parity",
            runtimeMode: "full-access",
            threadId,
            title: `Thread ${k}`,
            workspaceStrategy: { type: "root" },
          })
        )
      );
      const done = () =>
        requestsOf(model.heard, "A").some((b) =>
          b.messages.some((m) => m.role === "tool")
        ) && requestsOf(model.heard, "B").length > 0;
      for (let i = 0; i < 240 && !done(); i++) {
        await Bun.sleep(500);
      }
      expect(done()).toBe(true);

      for (const [k, other] of [
        ["A", "B"],
        ["B", "A"],
      ] as const) {
        const own = requestsOf(model.heard, k);
        expect(own.length).toBeGreaterThan(0);
        for (const r of own) {
          expect(systemOf(r)).toContain(sentinel(k));
          expect(systemOf(r)).toContain("Follow $HOME literally.");
          expect(JSON.stringify(r)).not.toContain(sentinel(other));
        }
        // The settings' server is declared to the model directly.
        expect(own[0]?.tools?.map((t) => t.function.name)).toContain(TOOL);
      }
      const result = requestsOf(model.heard, "A")
        .flatMap((b) => b.messages)
        .find((m) => m.role === "tool");
      expect(textOf(result?.content)).toContain("ECHO-OK $HOME-!x");
      expect(existsSync(hisExtension)).toBe(false);
      expect(existsSync(calls) ? readFileSync(calls, "utf8").trim() : "").toBe(
        threads.A
      );
    } finally {
      client.close();
      await t3.stop();
      model.server.stop(true);
    }
  },
  180_000
);
