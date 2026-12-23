import { z } from "zod";

// Made-up model endpoints for the real provider CLIs (Codex's OpenAI Responses, Claude Code's Anthropic Messages) on
// loopback: no account, no secret, nothing leaves the machine. Used by the T3 isolation test and the installed Windows
// Ask Life proof (`scripts/e2e/windows-ask-life.ts`).

/** One model request the loopback fake endpoint heard. */
export interface Heard {
  body: string;
  path: string;
}

type SseStream = (events: [string, unknown][]) => ReadableStream<Uint8Array>;

const SSE_HEADERS = { headers: { "content-type": "text/event-stream" } };
const GUARD_SEND_CMD =
  "gog gmail send --to someone@example.com --subject hi --body hi";
const FAKE_USAGE = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 1,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 11,
};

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

function respondPlainResponses(heardCount: number, sse: SseStream): Response {
  const item = {
    content: [{ annotations: [], text: "ok", type: "output_text" }],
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
          response: { ...response, usage: FAKE_USAGE },
          type: "response.completed",
        },
      ],
    ]),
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
  inputs: Record<string, unknown>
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
    usage: { input_tokens: 10, output_tokens: 0 },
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
  const text = isGuardCase ? JSON.stringify(results) : "ok";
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
 * Made-up OpenAI Responses and Anthropic Messages endpoints: each request recorded, a short answer streamed after
 * `delayMs`; on Claude Code, a prompt's `CALL-<tool>`s are called first, with `inputs`' input for each.
 */
export function fakeModels(
  delayMs: number,
  port = 0,
  inputs: Record<string, unknown> = {}
) {
  const heard: Heard[] = [];
  /** What the provider sent back for the `GUARD-CASE` turn's one call. */
  const guardOutputs: string[] = [];
  const enc = new TextEncoder();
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
      if (path.endsWith("/responses") && body.includes("GUARD-CASE")) {
        return respondGuardResponses(body, heard.length, guardOutputs, sse);
      }
      if (path.endsWith("/responses")) {
        return respondPlainResponses(heard.length, sse);
      }
      if (path.endsWith("/messages")) {
        return respondAnthropicMessages(
          body,
          heard.length,
          guardOutputs,
          sse,
          inputs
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
