// What a model call's run means: the program's raw output (`runVoiceModelCall`) read into an answer or a failure. Pure;
// tested in mac-llm-answer.test.ts.

import type { MacEngine } from "@voice/db/schema";

import type { ModelOutput, ModelReply } from "./mac-types";

// A call is killed after this.
export const CALL_TIMEOUT_MS = 170_000;

// "auth" (signed out, or not installed) and "limit" (the subscription's limit) keep that engine from being asked
// for a while; the others fail the call alone.
export type MacFailure =
  | "auth"
  | "limit"
  | "model_unavailable"
  | "timeout"
  | "failed";

export type MacAnswer =
  | ({ ok: true } & ModelReply)
  | { detail: string; ok: false; reason: MacFailure };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;
const record = (value: unknown): Record<string, unknown> | null =>
  isRecord(value) ? value : null;
const parse = (text: string) => {
  try {
    return record(JSON.parse(text));
  } catch {
    return null;
  }
};
const count = (value: unknown) => (typeof value === "number" ? value : 0);

const CATALOG_REJECTION =
  /model_not_found|model_not_in_accessible_catalog|not supported when using Codex with a ChatGPT account/iu;

function reason(
  message: string,
  status?: unknown
): Exclude<MacFailure, "timeout"> {
  if (CATALOG_REJECTION.test(message)) {
    return "model_unavailable";
  }
  const text = message.toLowerCase();
  if (
    status === 401 ||
    // The plan ended or its payment is past due: the owner's to fix, like a sign-in.
    status === 403 ||
    ["authenticat", "oauth", "/login", "api key"].some((w) => text.includes(w))
  ) {
    return "auth";
  }
  if (
    status === 429 ||
    [
      "usage limit",
      "rate limit",
      "rate_limit",
      "hit your limit",
      "limit reached",
    ].some((w) => text.includes(w))
  ) {
    return "limit";
  }
  return "failed";
}

const NEWLINE = /\r?\n/;
const KEY = /\bsk-[A-Za-z0-9_-]{16,}/g;
// One line of at most 200 characters, with anything shaped like a key removed.
function short(message: string) {
  const firstLine = message.trim().split(NEWLINE)[0];
  const line =
    firstLine !== undefined && firstLine !== "" ? firstLine : "no output";
  return line.replace(KEY, "[redacted]").slice(0, 200);
}

const failure = (message: string, status?: unknown): MacAnswer => ({
  detail: short(message),
  ok: false,
  reason: reason(message, status),
});

const str = (value: unknown, otherwise: string) =>
  typeof value === "string" ? value : otherwise;
const tokens = (usage: unknown) => ({
  inputTokens: count(record(usage)?.input_tokens),
  outputTokens: count(record(usage)?.output_tokens),
});

// `claude -p --output-format json`: the structured output, else the result text.
function claude(stdout: string, stderr: string): MacAnswer {
  const output = parse(stdout) ?? {};
  const text =
    output.structured_output === undefined
      ? output.result
      : JSON.stringify(output.structured_output);
  if (output.is_error === false && typeof text === "string") {
    return { ok: true, text, ...tokens(output.usage) };
  }
  return failure(str(output.result, "") || stderr, output.api_error_status);
}

// `codex exec --json`: a completed turn and a final answer are both required. Only `turn.failed`
// fails it: an `error` event can be a retry Codex recovers from ("Reconnecting… 1/5"), and its
// message is kept only as the detail of a failure.
interface CodexRun {
  completed: boolean;
  error: string;
  failed: boolean;
  inputTokens: number;
  outputTokens: number;
  text: string;
}
type Event = Record<string, unknown>;
const CODEX_EVENTS: Record<string, (run: CodexRun, e: Event) => CodexRun> = {
  error: (run, e) => ({ ...run, error: str(e.message, run.error) }),
  "item.completed": (run, e) => {
    const item = record(e.item);
    return item?.type === "agent_message" && !run.text
      ? { ...run, text: str(item.text, "") }
      : run;
  },
  "turn.completed": (run, e) => ({
    ...run,
    completed: true,
    ...tokens(e.usage),
  }),
  "turn.failed": (run, e) => ({
    ...run,
    error: str(record(e.error)?.message, run.error),
    failed: true,
  }),
};
function codex(
  events: string,
  final: string,
  stderr: string,
  status: number
): MacAnswer {
  const start: CodexRun = {
    completed: false,
    error: "",
    failed: false,
    inputTokens: 0,
    outputTokens: 0,
    text: final.trim(),
  };
  const run = events
    .split("\n")
    .map(parse)
    .reduce(
      (sofar, event) =>
        CODEX_EVENTS[str(event?.type, "")]?.(sofar, event ?? {}) ?? sofar,
      start
    );
  const answered = run.completed && !run.failed && run.text !== "";
  if (status === 0 && answered) {
    const { inputTokens, outputTokens, text } = run;
    return { inputTokens, ok: true, outputTokens, text };
  }
  const detail = [run.error, stderr].filter(Boolean).join("\n");
  return failure(detail);
}

function openrouter(stdout: string, stderr: string, status: number): MacAnswer {
  const output = parse(stdout);
  if (status === 0 && output && typeof output.text === "string") {
    const costUsd =
      typeof output.costUsd === "number" ? output.costUsd : undefined;
    return {
      ...(costUsd === undefined ? {} : { costUsd }),
      inputTokens: count(output.inputTokens),
      ok: true,
      outputTokens: count(output.outputTokens),
      text: output.text,
    };
  }
  return failure(stderr || stdout, status);
}

export function macAnswer(engine: MacEngine, output: ModelOutput): MacAnswer {
  if ("unrun" in output) {
    return {
      detail: short(output.unrun),
      ok: false,
      reason: output.canRetryLater ? "auth" : "failed",
    };
  }
  if (output.timedOut) {
    return {
      detail: `${engine} ran over ${CALL_TIMEOUT_MS / 1000} s`,
      ok: false,
      reason: "timeout",
    };
  }
  if (engine === "openrouter") {
    return openrouter(output.stdout, output.stderr, output.status);
  }
  return engine === "codex"
    ? codex(output.stdout, output.final ?? "", output.stderr, output.status)
    : claude(output.stdout, output.stderr);
}
