// What the Mac's raw output means (mac-llm.ts), for each engine.
import { expect, test } from "bun:test";

import { macAnswer } from "./mac-llm";

const claude = (stdout: string, stderr = "", timedOut = false) =>
  macAnswer("claude", { status: 0, stderr, stdout, timedOut });

test("a Claude answer is its structured output, else its result", () => {
  expect(
    claude(
      '{"is_error":false,"result":"ignored","structured_output":{"title":"Lunch"},"usage":{"input_tokens":120,"output_tokens":8}}'
    )
  ).toEqual({
    inputTokens: 120,
    ok: true,
    outputTokens: 8,
    text: '{"title":"Lunch"}',
  });
  expect(
    claude(
      '{"is_error":false,"result":"{\\"a\\":1}","usage":{"input_tokens":1,"output_tokens":2}}'
    )
  ).toEqual({ inputTokens: 1, ok: true, outputTokens: 2, text: '{"a":1}' });
});

test("failures map to auth, limit, timeout or failed", () => {
  const reason = (stdout: string, stderr = "") => {
    const answer = claude(stdout, stderr);
    return answer.ok ? null : answer.reason;
  };
  expect(
    reason(
      '{"is_error":true,"result":"Failed to authenticate: OAuth session expired","api_error_status":null}'
    )
  ).toBe("auth");
  expect(
    reason(
      '{"is_error":true,"result":"Claude Code can\'t use your Claude subscription, usually because your plan has ended","api_error_status":403}'
    )
  ).toBe("auth");
  expect(
    reason(
      '{"is_error":true,"result":"Claude AI usage limit reached|1791000000"}'
    )
  ).toBe("limit");
  expect(
    reason('{"is_error":true,"result":"You\'ve hit your limit · resets 3pm"}')
  ).toBe("limit");
  expect(
    reason('{"is_error":true,"result":"Overloaded","api_error_status":429}')
  ).toBe("limit");
  expect(reason('{"is_error":true,"result":"Prompt is too long"}')).toBe(
    "failed"
  );
  // No JSON: stderr says it.
  expect(reason("", "Invalid API key · Please run /login")).toBe("auth");
  expect(reason("", "boom")).toBe("failed");
  expect(claude('{"is_error":false}', "", true)).toEqual({
    detail: "claude ran over 170 s",
    ok: false,
    reason: "timeout",
  });
  // It couldn't start: what a sign-in, an install or an update fixes is auth, anything else failed.
  const signIn = "Open Life → AI accounts and check your ChatGPT sign-in.";
  expect(
    macAnswer("codex", { canRetryLater: true, unrun: signIn })
  ).toMatchObject({
    reason: "auth",
  });
  expect(
    macAnswer("claude", { canRetryLater: false, unrun: "it could not start" })
  ).toEqual({ detail: "it could not start", ok: false, reason: "failed" });
});

test("a failure's detail is one short line with no key", () => {
  const fakeKeyParts = 3;
  const long = "x".repeat(500);
  const detail = (stdout: string, stderr = "") => {
    const answer = claude(stdout, stderr);
    return answer.ok ? null : answer.detail;
  };
  expect(
    detail(
      JSON.stringify({
        is_error: true,
        result: `bad key sk-ant-oat01-${"SECRET".repeat(fakeKeyParts)} used\n${long}`,
      })
    )
  ).toBe("bad key [redacted] used");
  expect(detail("", "disk-full on task-runner")).toBe(
    "disk-full on task-runner"
  );
  expect(detail("", long)).toHaveLength(200);
});

test("a Codex answer needs a completed turn and keeps its usage", () => {
  const answer = (stream: string, final = "{}", status = 0) =>
    macAnswer("codex", {
      final,
      status,
      stderr: "",
      stdout: stream,
      timedOut: false,
    });
  const events = [
    '{"type":"item.completed","item":{"type":"error","message":"warning"}}',
    '{"type":"turn.completed","usage":{"input_tokens":123,"output_tokens":45}}',
  ].join("\n");
  const ok = {
    inputTokens: 123,
    ok: true as const,
    outputTokens: 45,
    text: "{}",
  };
  expect(answer(events)).toEqual(ok);
  // A stream retry Codex recovered from isn't a failure.
  expect(
    answer(`{"type":"error","message":"Reconnecting... 1/5"}\n${events}`)
  ).toEqual(ok);
  // The final file empty: the last agent message.
  expect(
    answer(
      `{"type":"item.completed","item":{"type":"agent_message","text":"{\\"a\\":1}"}}\n${events}`,
      ""
    )
  ).toMatchObject({ ok: true, text: '{"a":1}' });
  for (const failed of [
    answer(""),
    answer(events, ""),
    answer(events, "{}", 1),
  ]) {
    expect(failed.ok).toBe(false);
  }
  expect(
    answer('{"type":"turn.failed","error":{"message":"usage limit reached"}}')
  ).toMatchObject({ ok: false, reason: "limit" });
});

test("an OpenRouter answer parses its JSON text, tokens, costUsd, and failures", () => {
  const ok = macAnswer("openrouter", {
    status: 0,
    stderr: "",
    stdout: JSON.stringify({
      costUsd: 0.0012,
      inputTokens: 400,
      outputTokens: 80,
      text: '{"title":"Walk"}',
    }),
    timedOut: false,
  });
  expect(ok).toEqual({
    costUsd: 0.0012,
    inputTokens: 400,
    ok: true,
    outputTokens: 80,
    text: '{"title":"Walk"}',
  });
  expect(
    macAnswer("openrouter", {
      status: 429,
      stderr: "openrouter 429: rate limit",
      stdout: "",
      timedOut: false,
    })
  ).toMatchObject({ ok: false, reason: "limit" });
  expect(
    macAnswer("openrouter", {
      status: 401,
      stderr: "openrouter 401: invalid api key",
      stdout: "",
      timedOut: false,
    })
  ).toMatchObject({ ok: false, reason: "auth" });
});
