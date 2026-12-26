import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { testWorkspace } from "../shared/test-workspace";
import { cassetteKey, fakeModels } from "./fake-models";

const UsageSchema = z.object({
  completion_tokens: z.number(),
  prompt_tokens: z.number(),
  total_tokens: z.number(),
});

const ChatCompletionSchema = z.object({
  choices: z.array(
    z.object({
      finish_reason: z.string(),
      index: z.number(),
      message: z.object({ content: z.string(), role: z.string() }),
    })
  ),
  id: z.string(),
  model: z.string(),
  object: z.string(),
  usage: UsageSchema,
});

const ChatChunkSchema = z.object({
  choices: z.array(
    z.object({
      delta: z.object({
        content: z.string().optional(),
        role: z.string().optional(),
      }),
      finish_reason: z.string().nullable(),
    })
  ),
  model: z.string(),
  object: z.string(),
  usage: UsageSchema.optional(),
});

const CassetteErrorSchema = z.object({
  error: z.object({ key: z.string(), type: z.string() }),
});

const CassetteListSchema = z.array(
  z.object({ key: z.string(), response: z.string() })
);

const AnthropicMessageSchema = z.object({
  content: z.array(z.object({ text: z.string(), type: z.string() })),
  model: z.string(),
  stop_reason: z.string(),
});

describe("fakeModels", () => {
  test("serves /v1/chat/completions non-streaming JSON", async () => {
    const models = fakeModels(0);
    try {
      const res = await fetch(`${models.url}/v1/chat/completions`, {
        body: JSON.stringify({
          messages: [
            { content: "You are concise.", role: "system" },
            { content: "Say hello.", role: "user" },
          ],
          model: "gpt-test",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(res.status).toBe(200);
      const data = ChatCompletionSchema.parse(await res.json());
      expect(data.object).toBe("chat.completion");
      expect(data.model).toBe("gpt-test");
      expect(data.choices).toStrictEqual([
        {
          finish_reason: "stop",
          index: 0,
          message: { content: "ok", role: "assistant" },
        },
      ]);
      expect(data.usage).toStrictEqual({
        completion_tokens: 1,
        prompt_tokens: 10,
        total_tokens: 11,
      });
      expect(models.heard).toHaveLength(1);
      expect(models.heard[0]?.path).toBe("/v1/chat/completions");
    } finally {
      await models.server.stop(true);
    }
  });

  test("serves /v1/chat/completions SSE streaming when stream is true", async () => {
    const key = cassetteKey("stream-case", "sys", "hello world");
    const models = fakeModels(
      0,
      0,
      {},
      { cassettes: { [key]: "streamed-reply" }, scenarioTag: "stream-case" }
    );
    try {
      const res = await fetch(`${models.url}/v1/chat/completions`, {
        body: JSON.stringify({
          messages: [
            { content: "  sys  ", role: "system" },
            { content: "hello\n  world", role: "user" },
          ],
          model: "gpt-stream",
          stream: true,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const raw = await res.text();
      const lines = raw
        .split("\n\n")
        .map((chunk) => chunk.trim())
        .filter(Boolean);
      expect(lines.at(-1)).toBe("data: [DONE]");
      const payloads = lines
        .slice(0, -1)
        .map((line) =>
          ChatChunkSchema.parse(JSON.parse(line.replace(/^data:\s*/u, "")))
        );
      expect(payloads).toHaveLength(2);
      expect(payloads[0]?.object).toBe("chat.completion.chunk");
      expect(payloads[0]?.choices[0]?.delta).toStrictEqual({
        content: "streamed-reply",
        role: "assistant",
      });
      expect(payloads[1]?.choices[0]?.finish_reason).toBe("stop");
      expect(payloads[1]?.usage).toStrictEqual({
        completion_tokens: 1,
        prompt_tokens: 10,
        total_tokens: 11,
      });
    } finally {
      await models.server.stop(true);
    }
  });

  test("deterministic cassette lookup supports exact key, promptName fallback, and strict vs non-strict misses", async () => {
    const exact = cassetteKey("daily-brief", "System rules", "Check calendar");
    const cassettes = {
      [exact]: "exact-hit",
      fallback_prompt: "prompt-fallback-hit",
    };

    const nonStrict = fakeModels(0, 0, {}, { cassettes, strict: false });
    const strict = fakeModels(0, 0, {}, { cassettes, strict: true });
    try {
      const post = (
        url: string,
        body: unknown,
        headers?: Record<string, string>
      ) =>
        fetch(`${url}/v1/chat/completions`, {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json", ...headers },
          method: "POST",
        });

      // Exact hit with whitespace differences normalized away
      const rExact = await post(strict.url, {
        messages: [
          { content: "  System\n\trules ", role: "system" },
          { content: "Check   calendar", role: "user" },
        ],
        metadata: { scenarioTag: "daily-brief" },
      });
      expect(rExact.status).toBe(200);
      expect(
        ChatCompletionSchema.parse(await rExact.json()).choices[0]?.message
          .content
      ).toBe("exact-hit");

      // Fallback to promptName when exact hash misses
      const rFallback = await post(
        strict.url,
        {
          messages: [{ content: "different input", role: "user" }],
        },
        { "x-life-prompt": "fallback_prompt" }
      );
      expect(rFallback.status).toBe(200);
      expect(
        ChatCompletionSchema.parse(await rFallback.json()).choices[0]?.message
          .content
      ).toBe("prompt-fallback-hit");

      // Strict miss returns 404
      const rStrictMiss = await post(strict.url, {
        messages: [{ content: "unrecorded", role: "user" }],
      });
      expect(rStrictMiss.status).toBe(404);
      const errBody = CassetteErrorSchema.parse(await rStrictMiss.json());
      expect(errBody.error.type).toBe("cassette_miss");
      expect(errBody.error.key).toBe(cassetteKey(undefined, "", "unrecorded"));

      // Non-strict miss falls back to "ok"
      const rNonStrictMiss = await post(nonStrict.url, {
        messages: [{ content: "unrecorded", role: "user" }],
      });
      expect(rNonStrictMiss.status).toBe(200);
      expect(
        ChatCompletionSchema.parse(await rNonStrictMiss.json()).choices[0]
          ?.message.content
      ).toBe("ok");
    } finally {
      await nonStrict.server.stop(true);
      await strict.server.stop(true);
    }
  });

  test("records to cassetteFile via upstream callback and replays strictly from disk", async () => {
    using dir = testWorkspace();
    const cassetteFile = join(dir.path, "cassettes", "phase2a.json");
    let upstreamCalls = 0;

    const recorder = fakeModels(
      0,
      0,
      {},
      {
        cassetteFile,
        mode: "record",
        scenarioTag: "roundtrip",
        upstream: (req) => {
          upstreamCalls += 1;
          return `recorded:${req.model}:${req.input}`;
        },
      }
    );
    try {
      const payload = {
        messages: [
          { content: "Be helpful", role: "system" },
          { content: "Summarize day", role: "user" },
        ],
        model: "gpt-record",
      };
      const first = await fetch(`${recorder.url}/v1/chat/completions`, {
        body: JSON.stringify(payload),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(first.status).toBe(200);
      expect(
        ChatCompletionSchema.parse(await first.json()).choices[0]?.message
          .content
      ).toBe("recorded:gpt-record:Summarize day");
      expect(upstreamCalls).toBe(1);

      // Second identical call hits in-memory recorded entry without calling upstream again
      const second = await fetch(`${recorder.url}/v1/chat/completions`, {
        body: JSON.stringify(payload),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(second.status).toBe(200);
      expect(upstreamCalls).toBe(1);
    } finally {
      await recorder.server.stop(true);
    }

    const stored = CassetteListSchema.parse(
      JSON.parse(readFileSync(cassetteFile, "utf8"))
    );
    expect(stored).toStrictEqual([
      {
        key: cassetteKey("roundtrip", "Be helpful", "Summarize day"),
        response: "recorded:gpt-record:Summarize day",
      },
    ]);

    // Replay from disk in strict mode with no upstream callback
    const replayer = fakeModels(
      0,
      0,
      {},
      { cassetteFile, mode: "replay", scenarioTag: "roundtrip", strict: true }
    );
    try {
      const replayed = await fetch(`${replayer.url}/v1/chat/completions`, {
        body: JSON.stringify({
          messages: [
            { content: "Be helpful", role: "system" },
            { content: "Summarize day", role: "user" },
          ],
          model: "gpt-record",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(replayed.status).toBe(200);
      expect(
        ChatCompletionSchema.parse(await replayed.json()).choices[0]?.message
          .content
      ).toBe("recorded:gpt-record:Summarize day");
    } finally {
      await replayer.server.stop(true);
    }
  });

  test("preserves existing OpenAI Responses SSE and Anthropic Messages endpoints", async () => {
    const models = fakeModels(0);
    try {
      // OpenAI Responses SSE
      const responsesRes = await fetch(`${models.url}/v1/responses`, {
        body: JSON.stringify({ input: "ping" }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(responsesRes.status).toBe(200);
      expect(responsesRes.headers.get("content-type")).toContain(
        "text/event-stream"
      );
      const responsesSse = await responsesRes.text();
      expect(responsesSse).toContain("event: response.output_text.delta");
      expect(responsesSse).toContain('"delta":"ok"');
      expect(responsesSse).toContain("event: response.completed");

      // Anthropic Messages non-streaming
      const anthropicJson = await fetch(`${models.url}/v1/messages`, {
        body: JSON.stringify({
          messages: [{ content: "hi", role: "user" }],
          model: "claude-test",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(anthropicJson.status).toBe(200);
      const anthropicData = AnthropicMessageSchema.parse(
        await anthropicJson.json()
      );
      expect(anthropicData.model).toBe("claude-test");
      expect(anthropicData.stop_reason).toBe("end_turn");
      expect(anthropicData.content).toStrictEqual([
        { text: "ok", type: "text" },
      ]);

      // Anthropic Messages SSE streaming
      const anthropicStream = await fetch(`${models.url}/v1/messages`, {
        body: JSON.stringify({
          messages: [{ content: "hi", role: "user" }],
          model: "claude-test",
          stream: true,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      expect(anthropicStream.status).toBe(200);
      expect(anthropicStream.headers.get("content-type")).toContain(
        "text/event-stream"
      );
      const anthropicSse = await anthropicStream.text();
      expect(anthropicSse).toContain("event: message_start");
      expect(anthropicSse).toContain('"text":"ok"');
      expect(anthropicSse).toContain("event: message_stop");
    } finally {
      await models.server.stop(true);
    }
  });

  test("matches prompt-keyed cassettes when called directly through askOnce", async () => {
    const { askOnce } = await import("@life/server/src/models/llm");
    const { readsOf } = await import("@life/server/src/memory/runs/run");
    const models = fakeModels(
      0,
      0,
      {},
      {
        cassettes: {
          "answer-first.v3": '{"answer":"from cassette"}',
        },
        strict: true,
      }
    );
    const prevNow = process.env.LIFE_NOW;
    const prevMock = process.env.LIFE_LLM_MOCK_URL;
    try {
      process.env.LIFE_NOW = "2026-12-25T12:00:00Z";
      process.env.LIFE_LLM_MOCK_URL = models.url;
      const reply = await askOnce({
        dir: "",
        ephemeral: true,
        input: "What did we agree?",
        llm: { engine: "openrouter", model: "test/model" },
        prompt: "answer-first.v3",
        reads: readsOf([{ source: "memory", unit: "test" }]),
        run: "fake-models-test",
        system: "Return JSON.",
      });
      expect(reply).toEqual({ answer: "from cassette" });
    } finally {
      if (prevNow === undefined) {
        delete process.env.LIFE_NOW;
      } else {
        process.env.LIFE_NOW = prevNow;
      }
      if (prevMock === undefined) {
        delete process.env.LIFE_LLM_MOCK_URL;
      } else {
        process.env.LIFE_LLM_MOCK_URL = prevMock;
      }
      await models.server.stop(true);
    }
  });
});
