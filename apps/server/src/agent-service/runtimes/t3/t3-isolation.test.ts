import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { AGENT_ACTS_ENV, ROOT_SESSIONS_ENV } from "../../../core/agent-acts";
import { embeddedT3Dir } from "../../../core/platform";
import type { Agent } from "../contract";
import { SEND_FACTS_ENV } from "../send-guard";
import { guardToolHooksOf } from "../send-guard-env";
import { REAL_T3_CLIENT_DEPS, t3ClientOf } from "./t3-client";
import { REAL_T3_RUNTIME_DEPS, t3RuntimesOf } from "./t3-runtime";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";

// instructions-per-thread, end to end: the real embedded T3 server a build made (`LIFE_EMBEDDED_T3_DIR`, with Life's
// patch 0003), the real Codex and Claude Code, and made-up model endpoints that record every request the providers
// send. Two agents with disjoint sentinel identities overlap on one instance (both start orders), follow up, resume
// after a server restart and change a priority; every request a provider sends for one agent carries that agent's
// sentinel and never the other's, and the changed priority reaches the next turn. Skipped where a built server or a
// provider is missing (the hosted runners).

const CODEX = Bun.which("codex");
const CLAUDE = Bun.which("claude");
const BUILT = embeddedT3Dir();
const GUARD = join(import.meta.dir, "..", "send-guard-hook.ts");
const isBuilt = BUILT !== undefined;
const dir = mkdtempSync(join(tmpdir(), "life-t3-isolation-"));
afterAll(() => rmSync(dir, { force: true, recursive: true }));

interface Heard {
  body: string;
  path: string;
}

/** Made-up OpenAI Responses and Anthropic Messages endpoints: each request recorded, a short answer streamed after `delayMs`. */
function fakeModels(delayMs: number) {
  const heard: Heard[] = [];
  /** What Codex sent back for the `GUARD-CASE` turn's one call. */
  const guardOutputs: string[] = [];
  const enc = new TextEncoder();
  const sse = (events: [string, unknown][]) =>
    new ReadableStream({
      async start(c) {
        for (const [i, [event, data]] of events.entries()) {
          if (i === 1) {
            await Bun.sleep(delayMs);
          }
          c.enqueue(
            enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        }
        c.close();
      },
    });
  const server = Bun.serve({
    async fetch(req) {
      const path = new URL(req.url).pathname;
      const body = req.method === "POST" ? await req.text() : "";
      heard.push({ body, path });
      if (path.endsWith("/responses") && body.includes("GUARD-CASE")) {
        const input = z
          .object({
            input: z.array(z.looseObject({ type: z.string().optional() })),
          })
          .safeParse(JSON.parse(body)).data?.input;
        const outputs = (input ?? []).filter(
          (i) => i.type === "function_call_output"
        );
        guardOutputs.push(...outputs.map((o) => JSON.stringify(o)));
        // A send, once: the guard must refuse it before it runs.
        const item =
          outputs.length === 0
            ? {
                arguments: JSON.stringify({
                  cmd: "gog gmail send --to someone@example.com --subject hi --body hi",
                }),
                call_id: "call_guard",
                id: "fc_guard",
                name: "exec_command",
                status: "completed",
                type: "function_call",
              }
            : {
                content: [{ annotations: [], text: "ok", type: "output_text" }],
                id: `msg_${heard.length}`,
                role: "assistant",
                status: "completed",
                type: "message",
              };
        const response = {
          id: `resp_${heard.length}`,
          output: [item],
          status: "completed",
        };
        return new Response(
          sse([
            [
              "response.created",
              {
                response: { ...response, output: [], status: "in_progress" },
                type: "response.created",
              },
            ],
            [
              "response.output_item.done",
              { item, output_index: 0, type: "response.output_item.done" },
            ],
            [
              "response.completed",
              {
                response: {
                  ...response,
                  usage: {
                    input_tokens: 10,
                    input_tokens_details: { cached_tokens: 0 },
                    output_tokens: 1,
                    output_tokens_details: { reasoning_tokens: 0 },
                    total_tokens: 11,
                  },
                },
                type: "response.completed",
              },
            ],
          ]),
          { headers: { "content-type": "text/event-stream" } }
        );
      }
      if (path.endsWith("/responses")) {
        const item = {
          content: [{ annotations: [], text: "ok", type: "output_text" }],
          id: `msg_${heard.length}`,
          role: "assistant",
          status: "completed",
          type: "message",
        };
        const response = {
          id: `resp_${heard.length}`,
          output: [item],
          status: "completed",
        };
        return new Response(
          sse([
            [
              "response.created",
              {
                response: { ...response, output: [], status: "in_progress" },
                type: "response.created",
              },
            ],
            [
              "response.output_item.added",
              {
                item: { ...item, content: [], status: "in_progress" },
                output_index: 0,
                type: "response.output_item.added",
              },
            ],
            [
              "response.output_text.delta",
              {
                content_index: 0,
                delta: "ok",
                item_id: item.id,
                output_index: 0,
                type: "response.output_text.delta",
              },
            ],
            [
              "response.output_item.done",
              { item, output_index: 0, type: "response.output_item.done" },
            ],
            [
              "response.completed",
              {
                response: {
                  ...response,
                  usage: {
                    input_tokens: 10,
                    input_tokens_details: { cached_tokens: 0 },
                    output_tokens: 1,
                    output_tokens_details: { reasoning_tokens: 0 },
                    total_tokens: 11,
                  },
                },
                type: "response.completed",
              },
            ],
          ]),
          { headers: { "content-type": "text/event-stream" } }
        );
      }
      if (path.endsWith("/messages")) {
        const parsed: unknown = JSON.parse(body || "{}");
        const isObject = typeof parsed === "object" && parsed !== null;
        const model =
          isObject && "model" in parsed && typeof parsed.model === "string"
            ? parsed.model
            : "m";
        const message = {
          content: [],
          id: `msg_${heard.length}`,
          model,
          role: "assistant",
          stop_reason: null,
          stop_sequence: null,
          type: "message",
          usage: { input_tokens: 10, output_tokens: 0 },
        };
        if (!(isObject && "stream" in parsed && parsed.stream === true)) {
          return Response.json({
            ...message,
            content: [{ text: "ok", type: "text" }],
            stop_reason: "end_turn",
          });
        }
        return new Response(
          sse([
            ["message_start", { message, type: "message_start" }],
            [
              "content_block_start",
              {
                content_block: { text: "", type: "text" },
                index: 0,
                type: "content_block_start",
              },
            ],
            [
              "content_block_delta",
              {
                delta: { text: "ok", type: "text_delta" },
                index: 0,
                type: "content_block_delta",
              },
            ],
            ["content_block_stop", { index: 0, type: "content_block_stop" }],
            [
              "message_delta",
              {
                delta: { stop_reason: "end_turn", stop_sequence: null },
                type: "message_delta",
                usage: { output_tokens: 1 },
              },
            ],
            ["message_stop", { type: "message_stop" }],
          ]),
          { headers: { "content-type": "text/event-stream" } }
        );
      }
      return Response.json({ data: [], models: [] });
    },
    idleTimeout: 255,
    port: 0,
  });
  return {
    guardOutputs,
    heard,
    server,
    url: `http://127.0.0.1:${server.port}`,
  };
}

/** A loopback port free now. */
function freePort() {
  const s = Bun.serve({ fetch: () => new Response(), port: 0 });
  const port = s.port ?? 0;
  s.stop(true);
  return port;
}

const sentinel = (k: string) => `SENTINEL-${k}-7Q`;
const agentOf = (k: string, over: Partial<Agent> = {}): Agent => ({
  // A permanent key arms no tool bridge: this test is about instructions alone.
  agentToolConnection: { key: `permanent-${k}`, url: "http://127.0.0.1:1/mcp" },
  folder: join(dir, "work"),
  id: `agt_${k}`,
  inForce: `Standing instruction for ${sentinel(k)}.`,
  isMainSession: false,
  power: "full",
  // A long multilingual brief with a tail marker, past Codex's 4,000-byte context entry.
  selection: { instanceId: "codex", model: null },
  rules: `You are ${sentinel(k)}.\n${`${["Règle:", "規則は", "守る", "—", "правило", "соблюдать."].join(" ")} `.repeat(120)}\nTAIL-${k}-END`,
  title: `Agent ${k}`,
  ...over,
});

/** Every request a provider sent that carries agent `k`'s own message marker. */
const requestsOf = (heard: Heard[], k: string) =>
  heard.filter(
    (h) =>
      h.body.includes(`MSG-${k}-`) && /\/(responses|messages)$/.test(h.path)
  );

/** Every string inside a parsed request body, depth first. */
const stringsOf = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap(stringsOf);
  }
  return [];
};

/** What a request gave the model with authority: Codex's developer items, Claude's system prompt. */
const developerTextOf = (body: string): string => {
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== "object" || parsed === null) {
    return "";
  }
  if ("system" in parsed) {
    return stringsOf(parsed.system).join("\n");
  }
  const input =
    "input" in parsed && Array.isArray(parsed.input) ? parsed.input : [];
  return input
    .filter(
      (item: unknown) =>
        typeof item === "object" &&
        item !== null &&
        "role" in item &&
        item.role === "developer"
    )
    .flatMap(stringsOf)
    .join("\n");
};

const CODEX_REPLACES = "They replace all earlier host instructions.";
const CLAUDE_REPLACES = "They replace any earlier host instructions";

for (const provider of ["codex", "claude"] as const) {
  const program = provider === "codex" ? CODEX : CLAUDE;
  test.skipIf(!(isBuilt && program !== null))(
    `instructions-per-thread on real ${provider}: overlapping agents' provider inputs carry only their own instructions, through follow-up, restart and a changed priority`,
    async () => {
      const models = fakeModels(1500);
      const base = join(dir, `t3-${provider}`);
      const work = join(dir, "work");
      mkdirSync(work, { recursive: true });
      const codexHome = join(dir, `codex-home-${provider}`);
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(
        join(codexHome, "config.toml"),
        `model = "gpt-fake"\nopenai_base_url = "${models.url}/v1"\n`
      );
      // A made-up API key: T3 lists the instance as signed in, so Life's catalog check lets its turns run.
      writeFileSync(
        join(codexHome, "auth.json"),
        JSON.stringify({ OPENAI_API_KEY: "sk-made-up" })
      );
      // The shared file every thread reads holds none of either agent's instructions.
      writeFileSync(join(codexHome, "AGENTS.md"), "");
      const claudeLogin = join(dir, `claude-login-${provider}`);
      mkdirSync(claudeLogin, { recursive: true });
      writeFileSync(
        join(claudeLogin, ".claude.json"),
        JSON.stringify({ hasCompletedOnboarding: true })
      );
      const environment = (vars: Record<string, string>) =>
        Object.entries({
          ...vars,
          PATH: process.env.PATH ?? "/usr/bin:/bin",
        }).map(([name, value]) => ({ name, sensitive: false, value }));
      // T3's own instance, as its settings hold it: Life writes none and keeps what is stored.
      mkdirSync(join(base, "userdata"), { recursive: true });
      writeFileSync(
        join(base, "userdata", "settings.json"),
        JSON.stringify({
          providerInstances:
            provider === "codex"
              ? {
                  codex: {
                    config: { binaryPath: CODEX, homePath: codexHome },
                    driver: "codex",
                    enabled: true,
                    environment: environment({}),
                  },
                }
              : {
                  claudeAgent: {
                    config: {
                      binaryPath: CLAUDE,
                      homePath: claudeLogin,
                    },
                    driver: "claudeAgent",
                    enabled: true,
                    environment: environment({
                      ANTHROPIC_API_KEY: "sk-made-up",
                      ANTHROPIC_BASE_URL: models.url,
                      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
                    }),
                  },
                },
        })
      );
      const port = freePort();
      let server: Awaited<ReturnType<typeof startT3Server>> | undefined;
      const runtimes = t3RuntimesOf({
        ...REAL_T3_RUNTIME_DEPS,
        clientOf: (endpoint) => t3ClientOf(endpoint, REAL_T3_CLIENT_DEPS),
        holdTurnSession: () => true,
        // An agent runs only with tool hooks on (`readT3Refusal`): Life's real send guard, on every platform.
        prepare: () =>
          Promise.resolve({
            mcpServers: {},
            toolHooks: guardToolHooksOf(GUARD),
          }),
        start: async (settings) => {
          server = await startT3Server(REAL_T3_SERVER_DEPS, {
            base,
            env: {
              BUN_BE_BUN: "1",
              [AGENT_ACTS_ENV]: join(dir, `acts-${provider}.jsonl`),
              [ROOT_SESSIONS_ENV]: join(dir, `roots-${provider}.json`),
              [SEND_FACTS_ENV]: JSON.stringify({ ownAddresses: [] }),
            },
            files: embeddedT3FilesOf(BUILT ?? ""),
            port,
            settings,
          });
          return server;
        },
      });
      // On T3's own instance, at the model it offers by default.
      const selection = {
        instanceId: provider === "codex" ? "codex" : "claudeAgent",
        model: null,
      };
      const agentOn = (k: string, over: Partial<Agent> = {}) =>
        agentOf(k, { selection, ...over });
      const rt = runtimes.runtime(selection.instanceId);
      try {
        // Both start orders, overlapping: B's instructions are set while A's turn runs, and the other way round.
        const [a, b] = await Promise.all([
          rt.start(agentOn("A"), "MSG-A-1 first brief"),
          Bun.sleep(200).then(() =>
            rt.start(agentOn("B"), "MSG-B-1 first brief")
          ),
        ]);
        const [c, d] = await Promise.all([
          rt.start(agentOn("D"), "MSG-D-1 first brief"),
          rt.start(agentOn("C"), "MSG-C-1 first brief"),
        ]);
        const ended = await Promise.all([a, b, c, d].map((r) => r.ended));
        // What failed, where only a hosted runner sees it: each failed turn's error, then T3's own logs.
        if (ended.some((e) => !e.ok)) {
          for (const log of new Bun.Glob("**/*.log").scanSync(base)) {
            const text = readFileSync(join(base, log), "utf8");
            process.stderr.write(`== ${log}\n${text.slice(-20_000)}\n`);
          }
        }
        // A turn that failed shows why.
        expect(ended.map((e) => e.ok || e.why)).toEqual([
          true,
          true,
          true,
          true,
        ]);
        // A follow-up on each of A and B while the other's turn runs.
        const [a2, b2] = await Promise.all([
          rt.send(agentOn("A"), a.ref, "MSG-A-2 follow-up"),
          rt.send(agentOn("B"), b.ref, "MSG-B-2 follow-up"),
        ]);
        await Promise.all([a2.ended, b2.ended]);
        // A changed priority reaches A's next turn, after the server restarts (T3 holds nothing across it).
        await server?.stop();
        await server?.exited;
        await Bun.sleep(500);
        const a3 = await rt.send(
          agentOn("A", {
            inForce: `Changed priority for ${sentinel("A")}: PRIORITY-FLIGHT-FIRST.`,
          }),
          a.ref,
          "MSG-A-3 after a change"
        );
        await a3.ended;
        // On Codex, a send the model calls reaches Life's guard as T3's hook and is refused before it runs (Windows
        // too: its hooks' trust key differs, patch 0004).
        const guardCheckCodex = provider === "codex";
        const guarded = guardCheckCodex
          ? await (
              await rt.start(agentOn("G"), "GUARD-CASE send it")
            ).ended.then((e) =>
              e.ok ? models.guardOutputs.join("\n") : (e.why ?? "")
            )
          : "";
        expect(
          guarded.includes("Life's send guard refused this") || !guardCheckCodex
        ).toBe(true);
      } finally {
        await server?.stop();
        models.server.stop(true);
      }
      for (const [k, others] of [
        ["A", ["B", "C", "D"]],
        ["B", ["A", "C", "D"]],
        ["C", ["A", "B", "D"]],
        ["D", ["A", "B", "C"]],
      ] as const) {
        const own = requestsOf(models.heard, k);
        expect(own.length).toBeGreaterThan(0);
        for (const r of own) {
          expect(r.body).toContain(sentinel(k));
          expect(r.body).toContain(`TAIL-${k}-END`);
          // Its instructions come with authority: developer items on Codex, the system prompt on Claude.
          expect(developerTextOf(r.body)).toContain(sentinel(k));
          for (const o of others) {
            expect(r.body).not.toContain(sentinel(o));
          }
        }
      }
      const lastA = requestsOf(models.heard, "A").filter((r) =>
        r.body.includes("MSG-A-3")
      );
      expect(lastA.length).toBeGreaterThan(0);
      const changed = lastA.at(-1)?.body ?? "";
      expect(changed).toContain("PRIORITY-FLIGHT-FIRST");
      // Codex: the newest set, as developer context, says it replaces older ones still in the history.
      // Claude: the resumed session keeps its first system prompt, so the change goes with the prompt.
      expect(changed).toContain(
        provider === "codex" ? CODEX_REPLACES : CLAUDE_REPLACES
      );
      expect(developerTextOf(changed).includes("PRIORITY-FLIGHT-FIRST")).toBe(
        provider === "codex"
      );
      // An unchanged follow-up on a resumed Claude session repeats nothing.
      const followUps = requestsOf(models.heard, "B").filter((h) =>
        h.body.includes("MSG-B-2")
      );
      expect(followUps.length).toBeGreaterThan(0);
      expect(followUps.some((r) => r.body.includes(CLAUDE_REPLACES))).toBe(
        false
      );
    },
    240_000
  );
}
