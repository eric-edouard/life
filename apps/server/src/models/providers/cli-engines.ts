// What the CLI engines (claude, codex) share: one headless run of the program in an empty folder, with only what a CLI
// needs in its environment, a few at once.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exec } from "../../core/proc";
import { failureOf, MODEL_TIMEOUT_MS } from "../contract/model-call";

const cliErrorOf = (
  name: string,
  info: {
    code: number;
    killed: number | string | null;
    stderr: string;
    stdout: string;
    timedOut: boolean;
  },
  timeout: number,
  classifyError?: (info: {
    code: number;
    killed: number | string | null;
    stderr: string;
    stdout: string;
    timedOut: boolean;
  }) => Error | undefined
): Error => {
  const classified = classifyError?.(info);
  if (classified !== undefined) {
    return classified;
  }
  // claude reports its errors on stdout, codex on stderr: keep the tail of both.
  const detail = [info.stderr, info.stdout]
    .map((t: string): string => t.trim().slice(-300))
    .filter(Boolean)
    .join(" | ");
  const how = info.timedOut
    ? `timed out after ${timeout / 1000} s`
    : `exited ${info.killed ?? info.code}`;
  return failureOf(
    info.timedOut ? "timed_out" : "cli_error",
    `${name} ${how}: ${detail}`
  );
};

// An engine that starts a program on the Mac for each call is held to a few (an API engine's: `API_CALLS_AT_ONCE`).
export const CLI_CALLS_AT_ONCE = 4;

/** A token count in a CLI's usage: 0 when it names none. */
export const tokenCountOf = (v: unknown) => (typeof v === "number" ? v : 0);

/**
 * A CLI run to its end in an empty folder outside the repo (inside it, claude loads the project's auto-memory and
 * codex its AGENTS.md: recorded content must reach the model with nothing but the prompt). Throws on a failure.
 */
export async function runModelCli(
  name: string,
  args: (cwd: string) => string[],
  o: {
    classifyError?: (info: {
      code: number;
      killed: number | string | null;
      stderr: string;
      stdout: string;
      timedOut: boolean;
    }) => Error | undefined;
    env: Record<string, string>;
    stdin: string;
    timeoutMs?: number;
  }
) {
  const cwd = await mkdtemp(join(tmpdir(), "life-llm-"));
  const timeout = o.timeoutMs ?? MODEL_TIMEOUT_MS;
  const started = performance.now();
  let result: Awaited<ReturnType<typeof exec>>;
  try {
    result = await exec(args(cwd), {
      cwd,
      env: o.env,
      stdin: o.stdin,
      timeout,
    });
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
  const { code, killed, stdout, stderr } = result;
  if (code !== 0) {
    // A CLI wrapper can translate the timeout signal into an ordinary exit 143.
    const timedOut =
      result.timedOut ||
      (code === 143 && performance.now() - started >= timeout);
    throw cliErrorOf(
      name,
      { code, killed, stderr, stdout, timedOut },
      timeout,
      o.classifyError
    );
  }
  return stdout;
}
