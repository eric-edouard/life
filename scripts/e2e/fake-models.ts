import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { z } from "zod";

// Made-up model endpoints for the real provider CLIs (Codex's OpenAI Responses, Claude Code's Anthropic Messages, and
// OpenAI Chat Completions) on loopback: no account, no secret, nothing leaves the machine. Used by the T3 isolation
// test, the installed Windows Ask Life proof (`scripts/e2e/windows-ask-life.ts`), and deterministic E2E cassette runs.

/** One model request the loopback fake endpoint heard. */
export interface Heard {
  body: string;
  path: string;
}

/** One recorded cassette entry stored in JSON. */
export interface CassetteEntry {
  key: string;
  response: string;
}

/** Parsed request details passed to a record-mode upstream callback. */
export interface CassetteRequest {
  body: string;
  input: string;
  model: string;
  path: string;
  promptName?: string;
  scenarioTag?: string;
  system: string;
}

/** Optional deterministic cassette store configuration for `fakeModels`. */
export interface FakeModelsOptions {
  /** What an Anthropic request with this body costs: the input tokens it reports (10) and a wait before its answer. */
  costOf?: (body: string) => { delayMs?: number; inputTokens?: number };
  /** Inline cassette map: exact `<tag>:<sha256>` key or fallback `<promptName>` -> response text. */
  cassettes?: Record<string, string>;
  /** JSON file storing `{ key, response }[]` entries (loaded on startup, written on record). */
  cassetteFile?: string;
  /** `"replay"` (default) reads from cassettes; `"record"` calls `upstream` on miss and persists to `cassetteFile`. */
  mode?: "record" | "replay";
  /** Default scenario tag when not provided on the request. */
  scenarioTag?: string;
  /** In `"replay"` mode, return 404 JSON on cassette miss instead of falling back to `"ok"`. Default `false`. */
  strict?: boolean;
  /** Injectable upstream callback for `"record"` mode (never dials external URLs directly). */
  upstream?: (req: CassetteRequest) => Promise<string> | string;
}

type SseStream = (events: [string, unknown][]) => ReadableStream<Uint8Array>;

const SSE_HEADERS = { headers: { "content-type": "text/event-stream" } };
const GUARD_SEND_CMD = "gog life ask hi";
const FAKE_CREATED = 1_700_000_000;
const FAKE_USAGE = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 1,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 11,
};
const CHAT_USAGE = {
  completion_tokens: 1,
  prompt_tokens: 10,
  total_tokens: 11,
};

const CassetteFileSchema = z.union([
  z.array(z.object({ key: z.string(), response: z.string() })),
  z.record(z.string(), z.string()),
]);

const JsonObjectSchema = z.record(z.string(), z.unknown());
const MessageListSchema = z.array(
  z.looseObject({ content: z.unknown(), role: z.string().optional() })
);
const ContentPartSchema = z.looseObject({
  content: z.unknown().optional(),
  text: z.string().optional(),
});

const normalizeText = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

/** Deterministic cassette key: `(<scenarioTag || promptName>, sha256(normalizedSystem + normalizedInput))`. */
export function cassetteKey(
  tag: string | undefined,
  system: string,
  input: string
): string {
  const hash = sha256Hex(`${normalizeText(system)}\n${normalizeText(input)}`);
  const prefix = tag?.trim();
  return prefix !== undefined && prefix !== "" ? `${prefix}:${hash}` : hash;
}

function parseJsonObject(body: string): Record<string, unknown> {
  if (!body) {
    return {};
  }
  try {
    return JsonObjectSchema.safeParse(JSON.parse(body)).data ?? {};
  } catch {
    return {};
  }
}

function extractText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  const list = z.array(z.unknown()).safeParse(value).data;
  if (list) {
    return list
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        const obj = ContentPartSchema.safeParse(part).data;
        if (obj?.text !== undefined) {
          return obj.text;
        }
        if (obj?.content !== undefined) {
          return extractText(obj.content);
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function parseCassetteRequest(
  req: Request,
  path: string,
  body: string,
  defaultScenarioTag?: string
): CassetteRequest {
  const parsed = parseJsonObject(body);
  const metadata = JsonObjectSchema.safeParse(parsed.metadata).data ?? {};
  const meta = JsonObjectSchema.safeParse(parsed.meta).data ?? {};
  const model = nonEmptyString(parsed.model) ?? "m";
  const scenarioTag =
    nonEmptyString(req.headers.get("x-life-scenario")) ??
    nonEmptyString(req.headers.get("x-scenario-tag")) ??
    nonEmptyString(parsed.scenarioTag) ??
    nonEmptyString(metadata.scenarioTag) ??
    nonEmptyString(defaultScenarioTag);
  const promptName =
    nonEmptyString(req.headers.get("x-life-prompt")) ??
    nonEmptyString(req.headers.get("x-prompt-name")) ??
    nonEmptyString(parsed.promptName) ??
    nonEmptyString(metadata.promptName) ??
    nonEmptyString(meta.prompt);

  const systemParts: string[] = [];
  const inputParts: string[] = [];
  if ("system" in parsed) {
    const sys = extractText(parsed.system);
    if (sys) {
      systemParts.push(sys);
    }
  }
  if ("instructions" in parsed) {
    const instr = extractText(parsed.instructions);
    if (instr) {
      systemParts.push(instr);
    }
  }
  const messages = MessageListSchema.safeParse(parsed.messages).data;
  if (messages) {
    for (const msg of messages) {
      const text = extractText(msg.content);
      if (!text) {
        continue;
      }
      if (msg.role === "system" || msg.role === "developer") {
        systemParts.push(text);
      } else {
        inputParts.push(text);
      }
    }
  } else if ("input" in parsed) {
    const inputText =
      typeof parsed.input === "string"
        ? parsed.input
        : extractText(parsed.input) || JSON.stringify(parsed.input);
    if (inputText) {
      inputParts.push(inputText);
    }
  }

  return {
    body,
    input: inputParts.join("\n"),
    model,
    path,
    promptName,
    scenarioTag,
    system: systemParts.join("\n"),
  };
}

type CassetteResolution =
  | { ok: true; text: string }
  | {
      error: { key: string; message: string; type: string };
      ok: false;
      status: number;
    };

function createCassetteStore(options: FakeModelsOptions) {
  const entries = new Map<string, string>();
  if (options.cassetteFile !== undefined && existsSync(options.cassetteFile)) {
    const loaded = CassetteFileSchema.parse(
      JSON.parse(readFileSync(options.cassetteFile, "utf8"))
    );
    if (Array.isArray(loaded)) {
      for (const entry of loaded) {
        entries.set(entry.key, entry.response);
      }
    } else {
      for (const [key, response] of Object.entries(loaded)) {
        entries.set(key, response);
      }
    }
  }
  if (options.cassettes) {
    for (const [key, response] of Object.entries(options.cassettes)) {
      entries.set(key, response);
    }
  }

  const persist = () => {
    if (options.cassetteFile === undefined) {
      return;
    }
    const list: CassetteEntry[] = [...entries.entries()].map(
      ([key, response]) => ({ key, response })
    );
    mkdirSync(dirname(options.cassetteFile), { recursive: true });
    writeFileSync(
      options.cassetteFile,
      `${JSON.stringify(list, null, 2)}\n`,
      "utf8"
    );
  };

  const mode = options.mode ?? "replay";
  const strict = options.strict ?? false;

  return {
    async resolve(req: CassetteRequest): Promise<CassetteResolution> {
      const tag = req.scenarioTag ?? req.promptName;
      const exactKey = cassetteKey(tag, req.system, req.input);
      const exactHit = entries.get(exactKey);
      if (exactHit !== undefined) {
        return { ok: true, text: exactHit };
      }
      if (req.promptName !== undefined) {
        const fallbackHit = entries.get(req.promptName);
        if (fallbackHit !== undefined) {
          return { ok: true, text: fallbackHit };
        }
      }
      if (mode === "record") {
        if (!options.upstream) {
          return {
            error: {
              key: exactKey,
              message: "record mode requires an upstream callback",
              type: "cassette_error",
            },
            ok: false,
            status: 500,
          };
        }
        const recorded = await options.upstream(req);
        entries.set(exactKey, recorded);
        persist();
        return { ok: true, text: recorded };
      }
      if (strict) {
        return {
          error: {
            key: exactKey,
            message: `Cassette miss for key: ${exactKey}`,
            type: "cassette_miss",
          },
          ok: false,
          status: 404,
        };
      }
      return { ok: true, text: "ok" };
    },
  };
}

function respondGuardResponses(
  body: string,
  heardCount: number,
  guardOutputs: string[],
  sse: SseStream
): Response {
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
          arguments: JSON.stringify({ cmd: GUARD_SEND_CMD }),
          call_id: "call_guard",
          id: "fc_guard",
          name: "exec_command",
          status: "completed",
          type: "function_call",
        }
      : {
          // What the guard answered, said back: a refusal shows in the answer.
          content: [
            {
              annotations: [],
              text: JSON.stringify(outputs),
              type: "output_text",
            },
          ],
          id: `msg_${heardCount}`,
          role: "assistant",
          status: "completed",
          type: "message",
        };
  const response = {
    id: `resp_${heardCount}`,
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
          response: { ...response, usage: FAKE_USAGE },
          type: "response.completed",
        },
      ],
    ]),
    SSE_HEADERS
  );
}

function respondPlainResponses(
  heardCount: number,
  sse: SseStream,
  text = "ok"
): Response {
  const item = {
    content: [{ annotations: [], text, type: "output_text" }],
    id: `msg_${heardCount}`,
    role: "assistant",
    status: "completed",
    type: "message",
  };
  const response = {
    id: `resp_${heardCount}`,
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
          delta: text,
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
          response: { ...response, usage: FAKE_USAGE },
          type: "response.completed",
        },
      ],
    ]),
    SSE_HEADERS
  );
}

function respondChatCompletions(
  body: string,
  heardCount: number,
  text: string,
  delayMs: number,
  enc: TextEncoder
): Response {
  const parsed = parseJsonObject(body);
  const model = nonEmptyString(parsed.model) ?? "m";
  const isStream = parsed.stream === true;
  const id = `chatcmpl_${heardCount}`;
  if (!isStream) {
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          index: 0,
          message: { content: text, role: "assistant" },
        },
      ],
      created: FAKE_CREATED,
      id,
      model,
      object: "chat.completion",
      usage: CHAT_USAGE,
    });
  }
  const chunks = [
    {
      choices: [
        {
          delta: { content: text, role: "assistant" },
          finish_reason: null,
          index: 0,
        },
      ],
      created: FAKE_CREATED,
      id,
      model,
      object: "chat.completion.chunk",
    },
    {
      choices: [{ delta: {}, finish_reason: "stop", index: 0 }],
      created: FAKE_CREATED,
      id,
      model,
      object: "chat.completion.chunk",
      usage: CHAT_USAGE,
    },
  ];
  return new Response(
    new ReadableStream({
      async start(c) {
        for (const [i, chunk] of chunks.entries()) {
          if (i === 1 && delayMs > 0) {
            await Bun.sleep(delayMs);
          }
          c.enqueue(enc.encode(`data: ${JSON.stringify(chunk)}\n\n`));
        }
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    }),
    SSE_HEADERS
  );
}

function toolResultsOf(parsed: unknown) {
  const messages =
    z
      .object({
        messages: z.array(
          z.looseObject({
            content: z.union([
              z.string(),
              z.array(z.looseObject({ type: z.string().optional() })),
            ]),
          })
        ),
      })
      .safeParse(parsed).data?.messages ?? [];
  return messages.flatMap((m) =>
    typeof m.content === "string"
      ? []
      : m.content.filter((c) => c.type === "tool_result")
  );
}

const CALL = /CALL-(?<tool>\w+)/gu;

/** The tool a Claude Code turn is asked for next: the newest message naming `CALL-<tool>`s gets them one by one, a call per result. */
function askedCallOf(parsed: unknown): string | undefined {
  const messages =
    z.object({ messages: z.array(z.unknown()) }).safeParse(parsed).data
      ?.messages ?? [];
  const isCalling = (m: unknown) =>
    JSON.stringify(m).includes("CALL-") &&
    toolResultsOf({ messages: [m] }).length === 0;
  const asked = messages.findLastIndex(isCalling);
  const done = toolResultsOf({ messages: messages.slice(asked + 1) }).length;
  const tools = Array.from(
    JSON.stringify(messages[asked] ?? "").matchAll(CALL),
    (m) => m.groups?.tool
  );
  return tools[done];
}

function respondAnthropicMessages(
  body: string,
  heardCount: number,
  guardOutputs: string[],
  sse: SseStream,
  inputs: Record<string, unknown>,
  defaultText = "ok",
  inputTokens = 10
): Response {
  const parsed: unknown = JSON.parse(body || "{}");
  const isObject = typeof parsed === "object" && parsed !== null;
  const model =
    isObject && "model" in parsed && typeof parsed.model === "string"
      ? parsed.model
      : "m";
  const message = {
    content: [],
    id: `msg_${heardCount}`,
    model,
    role: "assistant",
    stop_reason: null,
    stop_sequence: null,
    type: "message",
    usage: { input_tokens: inputTokens, output_tokens: 0 },
  };
  // The `GUARD-CASE` turn on Claude Code: a send through its Bash tool, once; then what the guard answered, said back.
  const results = toolResultsOf(parsed);
  const isGuardCase =
    body.includes("GUARD-CASE") && body.includes('"name":"Bash"');
  if (isGuardCase) {
    guardOutputs.push(...results.map((r) => JSON.stringify(r)));
  }
  // A side request (a title, a suggestion) offers no tools and gets no call.
  const asked = body.includes('"name":"Bash"')
    ? askedCallOf(parsed)
    : undefined;
  const call =
    isGuardCase && results.length === 0
      ? { input: { command: GUARD_SEND_CMD }, name: "Bash" }
      : asked === undefined
        ? undefined
        : { input: inputs[asked] ?? {}, name: asked };
  const callId = `toolu_${heardCount}`;
  const text = isGuardCase ? JSON.stringify(results) : defaultText;
  const stopReason = call ? "tool_use" : "end_turn";
  const isStream = isObject && "stream" in parsed && parsed.stream === true;
  if (!isStream) {
    const block = call
      ? { ...call, id: callId, type: "tool_use" }
      : { text, type: "text" };
    return Response.json({
      ...message,
      content: [block],
      stop_reason: stopReason,
    });
  }
  const contentBlock = call
    ? { id: callId, input: {}, name: call.name, type: "tool_use" }
    : { text: "", type: "text" };
  const delta = call
    ? { partial_json: JSON.stringify(call.input), type: "input_json_delta" }
    : { text, type: "text_delta" };
  return new Response(
    sse([
      ["message_start", { message, type: "message_start" }],
      [
        "content_block_start",
        { content_block: contentBlock, index: 0, type: "content_block_start" },
      ],
      ["content_block_delta", { delta, index: 0, type: "content_block_delta" }],
      ["content_block_stop", { index: 0, type: "content_block_stop" }],
      [
        "message_delta",
        {
          delta: { stop_reason: stopReason, stop_sequence: null },
          type: "message_delta",
          usage: { output_tokens: 1 },
        },
      ],
      ["message_stop", { type: "message_stop" }],
    ]),
    SSE_HEADERS
  );
}

/**
 * Made-up OpenAI Responses, OpenAI Chat Completions, and Anthropic Messages endpoints: each request recorded, a short
 * answer streamed after `delayMs`; on Claude Code, a prompt's `CALL-<tool>`s are called first, with `inputs`' input
 * for each. Optional `options` enables deterministic cassette replay or record mode.
 */
export function fakeModels(
  delayMs: number,
  port = 0,
  inputs: Record<string, unknown> = {},
  options: FakeModelsOptions = {}
) {
  const heard: Heard[] = [];
  /** What the provider sent back for the `GUARD-CASE` turn's one call. */
  const guardOutputs: string[] = [];
  const enc = new TextEncoder();
  const store = createCassetteStore(options);
  const sse: SseStream = (events) =>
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
      const segments = path.split("/");
      if (segments.at(-2) === "chat" && segments.at(-1) === "completions") {
        const resolved = await store.resolve(
          parseCassetteRequest(req, path, body, options.scenarioTag)
        );
        if (!resolved.ok) {
          return Response.json(
            { error: resolved.error },
            { status: resolved.status }
          );
        }
        return respondChatCompletions(
          body,
          heard.length,
          resolved.text,
          delayMs,
          enc
        );
      }
      if (path.endsWith("/responses") && body.includes("GUARD-CASE")) {
        return respondGuardResponses(body, heard.length, guardOutputs, sse);
      }
      if (path.endsWith("/responses")) {
        const resolved = await store.resolve(
          parseCassetteRequest(req, path, body, options.scenarioTag)
        );
        if (!resolved.ok) {
          return Response.json(
            { error: resolved.error },
            { status: resolved.status }
          );
        }
        return respondPlainResponses(heard.length, sse, resolved.text);
      }
      if (path.endsWith("/messages")) {
        const isSpecial =
          body.includes("GUARD-CASE") || body.includes('"name":"Bash"');
        let defaultText = "ok";
        if (!isSpecial) {
          const resolved = await store.resolve(
            parseCassetteRequest(req, path, body, options.scenarioTag)
          );
          if (!resolved.ok) {
            return Response.json(
              { error: resolved.error },
              { status: resolved.status }
            );
          }
          defaultText = resolved.text;
        }
        const cost = options.costOf?.(body);
        await Bun.sleep(cost?.delayMs ?? 0);
        return respondAnthropicMessages(
          body,
          heard.length,
          guardOutputs,
          sse,
          inputs,
          defaultText,
          cost?.inputTokens
        );
      }
      return Response.json({ data: [], models: [] });
    },
    idleTimeout: 255,
    port,
  });
  return {
    guardOutputs,
    heard,
    server,
    url: `http://127.0.0.1:${server.port}`,
  };
}
