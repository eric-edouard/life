import { describe, expect, it } from "bun:test";

import { macAnswer } from "./mac-llm";

const NOISE_PREFIX_LEN = 500;

describe("mac-llm Codex catalog rejection classification", (): void => {
  it("classifies long-prefix model_not_in_accessible_catalog stderr as model_unavailable before truncation", (): void => {
    const noisy = `${"x".repeat(NOISE_PREFIX_LEN)}\nHTTP 400 model_not_in_accessible_catalog: The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.`;
    const out = macAnswer("codex", {
      final: "",
      status: 1,
      stderr: noisy,
      stdout: "",
      timedOut: false,
    });
    expect(out).toMatchObject({ ok: false, reason: "model_unavailable" });
  });
});
