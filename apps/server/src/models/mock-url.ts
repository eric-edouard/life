// Loopback mock LLM resolver and OpenAI Chat Completions client (`LIFE_LLM_MOCK_URL`).
// Active only on a measured copy (`isMeasuredCopy() && !isOwnLife(dataDir)`); strictly loopback `http:` only so
// nothing can ever leave the Mac.
import { z } from "zod";

import { isMeasuredCopy } from "../core/clock";
import { isOwnLife } from "../core/platform";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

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

/**
 * Resolves `LIFE_LLM_MOCK_URL` to a validated loopback `http:` base URL (no trailing slash), or `null` when
 * disabled or outside a measured copy (`isMeasuredCopy() && !isOwnLife(dataDir)`).
 */
export function resolveMockLlmUrl(
  env: Record<string, string | undefined> = process.env,
  dataDir?: string
): string | null {
  const measured =
    env === process.env
      ? isMeasuredCopy()
      : (env.LIFE_NOW !== undefined && env.LIFE_NOW !== "") ||
        (env.LIFE_REPLAY_CLOCK !== undefined && env.LIFE_REPLAY_CLOCK !== "");
  if (!measured || isOwnLife(dataDir)) {
    return null;
  }
  const raw = env.LIFE_LLM_MOCK_URL?.trim();
  if (raw === undefined || raw === "") {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`LIFE_LLM_MOCK_URL is not a valid URL: ${raw}`);
  }
  if (parsed.protocol !== "http:") {
    throw new Error(
      `LIFE_LLM_MOCK_URL must use http: protocol, got ${parsed.protocol}`
    );
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `LIFE_LLM_MOCK_URL must target loopback (127.0.0.1, localhost, or [::1]), got ${parsed.hostname}`
    );
  }
  const path = parsed.pathname.replace(/\/+$/u, "");
  return `${parsed.origin}${path}`;
}

/** Sends one OpenAI Chat Completions request to the validated loopback mock server. */
export async function fetchMockCompletion(
  mockUrl: string,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<MockCompletionResult> {
  const res = await fetch(`${mockUrl}/v1/chat/completions`, {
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
