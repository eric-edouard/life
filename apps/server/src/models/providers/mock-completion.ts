// OpenAI Chat Completions loopback transport for `LIFE_LLM_MOCK_URL` (measured copies only).
import { z } from "zod";

import { localHttp } from "../../core/local-http";

const MockCompletion = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({ content: z.string().nullable() }),
      })
    )
    .min(1),
  usage: z
    .object({
      completion_tokens: z.number().optional(),
      prompt_tokens: z.number().optional(),
    })
    .optional(),
});

export type MockCompletionResult =
  | { inputTokens: number; ok: true; outputTokens: number; text: string }
  | { detail: string; ok: false; status: number };

/** Sends one OpenAI Chat Completions request to the validated loopback mock server. */
export async function fetchMockCompletion(
  mockUrl: string,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<MockCompletionResult> {
  const target = new URL(`${mockUrl}/v1/chat/completions`);
  const res = await fetch(target.href, {
    ...localHttp(target),
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
    signal,
  });
  if (!res.ok) {
    return {
      detail: `mock LLM answered ${res.status}`,
      ok: false,
      status: res.status,
    };
  }
  const parsed = MockCompletion.parse(await res.json());
  return {
    inputTokens: parsed.usage?.prompt_tokens ?? 0,
    ok: true,
    outputTokens: parsed.usage?.completion_tokens ?? 0,
    text: parsed.choices[0]?.message.content ?? "",
  };
}
