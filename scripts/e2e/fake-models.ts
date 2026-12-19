import { z } from "zod";

// Made-up model endpoints for the real provider CLIs (Codex's OpenAI Responses, Claude Code's Anthropic Messages) on
// loopback: no account, no secret, nothing leaves the machine. Used by the T3 isolation test and the installed Windows
// Ask Life proof (`scripts/e2e/windows-ask-life.ts`).

/** One model request the loopback fake endpoint heard. */
export interface Heard {
  body: string;
  path: string;
}

/** Made-up OpenAI Responses and Anthropic Messages endpoints: each request recorded, a short answer streamed after `delayMs`. */
export function fakeModels(delayMs: number, port = 0) {
  const heard: Heard[] = [];
  /** What the provider sent back for the `GUARD-CASE` turn's one call. */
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
                // What the guard answered, said back: a refusal shows in the answer.
                content: [
                  {
                    annotations: [],
                    text: JSON.stringify(outputs),
                    type: "output_text",
                  },
                ],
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
        // The `GUARD-CASE` turn on Claude Code: a send through its Bash tool, once; then what the guard answered, said back.
        const results = (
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
            .safeParse(parsed).data?.messages ?? []
        ).flatMap((m) =>
          typeof m.content === "string"
            ? []
            : m.content.filter((c) => c.type === "tool_result")
        );
        const isGuardCase =
          body.includes("GUARD-CASE") && body.includes('"name":"Bash"');
        if (isGuardCase) {
          guardOutputs.push(...results.map((r) => JSON.stringify(r)));
        }
        const isSend = isGuardCase && results.length === 0;
        const send = {
          command:
            "gog gmail send --to someone@example.com --subject hi --body hi",
        };
        const text = isGuardCase ? JSON.stringify(results) : "ok";
        const stopReason = isSend ? "tool_use" : "end_turn";
        if (!(isObject && "stream" in parsed && parsed.stream === true)) {
          return Response.json({
            ...message,
            content: [
              isSend
                ? {
                    id: "toolu_guard",
                    input: send,
                    name: "Bash",
                    type: "tool_use",
                  }
                : { text, type: "text" },
            ],
            stop_reason: stopReason,
          });
        }
        return new Response(
          sse([
            ["message_start", { message, type: "message_start" }],
            [
              "content_block_start",
              {
                content_block: isSend
                  ? {
                      id: "toolu_guard",
                      input: {},
                      name: "Bash",
                      type: "tool_use",
                    }
                  : { text: "", type: "text" },
                index: 0,
                type: "content_block_start",
              },
            ],
            [
              "content_block_delta",
              {
                delta: isSend
                  ? {
                      partial_json: JSON.stringify(send),
                      type: "input_json_delta",
                    }
                  : { text, type: "text_delta" },
                index: 0,
                type: "content_block_delta",
              },
            ],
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
          { headers: { "content-type": "text/event-stream" } }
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
