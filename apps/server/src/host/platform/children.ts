import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

import { clock } from "../../core/clock";
import { linesFrom } from "../../core/line-stream";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { selfCommandOf } from "../../core/paths";
import { LOGS, WINDOWS } from "../../core/platform";
import { powershellCommandOf } from "../../core/windows-powershell";
import type { SetupRunner } from "./host-platform-contract";
import type { Containment } from "./job-object";
import { supervisorJob } from "./job-object";
import openPageScript from "./open-page.ps1" with { type: "file" };

// The Windows host's processes: its children started, stopped and read, and a page opened in his browser. Nothing of
// setup's page here (`setup-server.ts` serves it, `supervise.ts` runs the supervisor).

/** Whether a process runs now: one Life isn't allowed to touch still runs. */
export const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/** A child of the supervisor: the process it started, its tree stopped with it. */
export interface Child {
  exited: Promise<unknown>;
  pid: number;
}

export type { SetupRunner } from "./host-platform-contract";

const OPEN_BROWSER_TIMEOUT_MS = 15_000;
let openPageSource: string | undefined;
// Use the registered URL handler. Keep the fragment key out of PowerShell source, argv and diagnostics.
const openPageScriptText = () =>
  (openPageSource ??= readFileSync(openPageScript, "utf8"));

const spawnBounded = async (
  args: string[],
  input: string | undefined,
  timeoutMs: number
): Promise<number> => {
  const child = Bun.spawn(args, {
    ...(input !== undefined && { stdin: Buffer.from(input) }),
    stderr: "ignore",
    stdout: "ignore",
    windowsHide: true,
  });
  const state = { timedOut: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    try {
      stopRunningChild(child);
    } catch (error) {
      log("run.error", {
        ...errorOf(error),
        step: "windows.open-browser.stop",
      });
    }
  }, timeoutMs);
  try {
    const code = await child.exited;
    return state.timedOut ? 124 : code;
  } finally {
    clearTimeout(timer);
  }
};

const waitBounded = <T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      resolve(onTimeout());
    }, timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
  });

export async function openInBrowser(
  url: string,
  launch?: (args: string[], input: string) => Promise<number>,
  fallbackLaunch?: (target: string) => Promise<number>,
  timeoutMs = OPEN_BROWSER_TIMEOUT_MS
): Promise<boolean> {
  if (!/^https:\/\/|^http:\/\/127\.0\.0\.1:\d+\//u.test(url)) {
    return false;
  }
  const runLaunch =
    launch ??
    ((args: string[], input: string) => spawnBounded(args, input, timeoutMs));
  const runFallback =
    fallbackLaunch ??
    ((target: string) =>
      spawnBounded(["explorer.exe", target], undefined, timeoutMs));
  try {
    const code = await waitBounded(
      runLaunch(powershellCommandOf(openPageScriptText()), url),
      timeoutMs,
      () => 124
    );
    if (code === 0) {
      return true;
    }
    log("run.error", {
      ...errorOf(`Life couldn't open the default browser (exit ${code}).`),
      step: "windows.open-browser",
    });
    return false;
  } catch {
    // No interpreter on this PC. Never log the exception, which can include the URL.
    // `explorer.exe` commonly exits 1 even after opening the URL, so any non-throwing completion counts as opened.
    try {
      const fallbackCode = await waitBounded(
        runFallback(url),
        timeoutMs,
        () => 124
      );
      if (fallbackCode !== 124) {
        return true;
      }
    } catch {
      // Fall through to structured error below.
    }
    log("run.error", {
      ...errorOf("Life couldn't open the default browser."),
      step: "windows.open-browser",
    });
    return false;
  }
}

/** Lines of a stream, each handed to `onLine` as it comes: a command's output, the tray's clicks. A web stream, as
 * `Bun.spawn` gives one. */
export async function onLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
) {
  for await (const line of linesFrom(stream)) {
    onLine(line);
  }
}

/**
 * Puts a process of Life's, just spawned, in the supervisor's job (`job-object.ts`), before its runtime has started
 * anything, so what it starts is born in the job too. One the job refused is ended at once: never a process that would
 * outlive the supervisor and run beside the next start's. With no job at all, it runs as before the job. The caller
 * says which in its own place (the child's log, setup's error).
 */
export function containOrEnd(
  pid: number,
  add: (pid: number) => Containment = (p) => supervisorJob.add(p),
  end: (pid: number) => void = (p) => stopChild({ pid: p })
): Containment {
  const containment = add(pid);
  if (containment === "refused") {
    end(pid);
  }
  return containment;
}

/** Setup's error for a helper command the job refused: it was stopped before it did anything. */
export const REFUSED_HELPER =
  "Not done: Windows wouldn't let Life keep this step with it, so it was stopped. Try again.";

const stopRunningChild = (child: { kill: () => void; pid: number }): void => {
  if (WINDOWS) {
    stopChild({ pid: child.pid });
  } else {
    child.kill();
  }
};

const readLastErrorLine = async (
  stderr: ReadableStream<Uint8Array>
): Promise<string> => {
  let error = "";
  await onLines(stderr, (line) => {
    if (line.trim()) {
      error = line;
    }
  });
  return error;
};

const finishHelperChild = async (
  child: Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">,
  input: string | undefined,
  onLine: (line: string) => void,
  wasAborted: () => boolean
): Promise<{ code: number; error?: string }> => {
  if (input !== undefined && child.stdin) {
    void child.stdin.write(input);
    await child.stdin.end();
  }
  const errors = readLastErrorLine(child.stderr);
  await onLines(child.stdout, onLine);
  const error = await errors;
  const code = await child.exited;
  if (wasAborted()) {
    return { code: code === 0 ? 1 : code, error: "Cancelled." };
  }
  return { code, ...(error ? { error } : {}) };
};

const runWithAbortSignal = async (
  child: Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">,
  input: string | undefined,
  onLine: (line: string) => void,
  signal?: AbortSignal
): Promise<{ code: number; error?: string }> => {
  let isAborted = false;
  const onAbort = (): void => {
    isAborted = true;
    stopRunningChild(child);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await finishHelperChild(child, input, onLine, () => isAborted);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
};

/** Setup's helper commands, each its stdout lines as they come and the last line of its errors, kept in the job like
 * the children: a long one (a sign-in) never outlives the supervisor. */
export const runHelperOf =
  (
    contain: (pid: number) => Containment = containOrEnd,
    commandOf: (args: string[]) => string[] = selfCommandOf
  ): SetupRunner =>
  async (args, input, onLine, signal) => {
    if (signal?.aborted === true) {
      return { code: 1, error: "Cancelled." };
    }
    const child = Bun.spawn(commandOf(args), {
      env: process.env,
      stderr: "pipe",
      stdin: input === undefined ? "ignore" : "pipe",
      stdout: "pipe",
      windowsHide: true,
    });
    if (contain(child.pid) === "refused") {
      await child.exited;
      return { code: 1, error: REFUSED_HELPER };
    }
    return await runWithAbortSignal(child, input, onLine, signal);
  };

/** One helper command of setup's (`runHelperOf`), in the supervisor's job. */
export const runHelper: SetupRunner = runHelperOf();

/** What a child's log says of its place in the job, when it is not in it: why it stopped, or that it may outlive a crash. */
export const containmentLineOf = (containment: Containment, at: string) =>
  ({
    contained: undefined,
    "no job": `${at} life: no job object on this PC: this process may outlive a crash of Life`,
    refused: `${at} life: Windows refused this process Life's job object: stopped, started again after the delay`,
  })[containment];

/** Starts a child of this supervisor with `args`, its output appended to its own log, in the supervisor's job: it ends
 * with the supervisor, however that ends (`containOrEnd`). One the job refused ends at once, said in its log, and the
 * supervisor starts it again after its delay. */
export function startChild(name: string, args: string[]): Child {
  mkdirSync(LOGS, { recursive: true });
  const logFile = openSync(
    join(LOGS, `life-${name.replaceAll(" ", "-")}.log`),
    "a"
  );
  const child = Bun.spawn(selfCommandOf(args), {
    env: process.env,
    stderr: logFile,
    stdin: "ignore",
    stdout: logFile,
    windowsHide: true,
  });
  const line = containmentLineOf(
    containOrEnd(child.pid),
    clock().toISOString()
  );
  if (line !== undefined) {
    writeSync(logFile, `${line}\n`);
  }
  // `Bun.spawn` keeps its own copy of the descriptor: this one would stay open, one per restart.
  closeSync(logFile);
  return { exited: child.exited, pid: child.pid };
}

/** What `taskkill` answered: its exit code (null when it timed out) and its errors, which name each pid it couldn't end. */
interface TaskkillAnswer {
  code: number | null;
  errors: string;
}

const taskkill = (pid: number): TaskkillAnswer => {
  // Bounded: this runs on the supervisor's one loop, and a taskkill that never returns would freeze setup's page and the tray.
  const result = Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
    stderr: "pipe",
    stdout: "ignore",
    timeout: 10_000,
    windowsHide: true,
  });
  return {
    code: result.exitCode,
    errors: result.stderr.toString("utf8").trim(),
  };
};

/** How long a process Windows couldn't end is given to go: one already ending refuses the kill, then is gone. */
const STOP_CONFIRM_MS = 5000;
const STOP_RETRY_MS = 200;

/**
 * Ends a child and everything it started. A process already ending refuses `taskkill`, so a refusal is asked again until
 * the tree is gone, for `STOP_CONFIRM_MS`. Throws when termination is not confirmed.
 */
export function stopChild(
  child: Pick<Child, "pid">,
  machine = {
    isAlive: isProcessAlive,
    kill: taskkill,
    now: () => performance.now(),
    sleep: (ms: number) => Bun.sleepSync(ms),
  }
) {
  const until = machine.now() + STOP_CONFIRM_MS;
  // The pids `taskkill`'s errors named: once the root is gone, it finds no tree and says nothing of a survivor under it.
  // An error names the process' parent too, which is this very process for a direct child: never waited for.
  let named: number[] = [];
  for (;;) {
    const { code, errors } = machine.kill(child.pid);
    // 0 = terminated, 128 = already gone. Anything else (including timeout -> null) leaves the child unconfirmed.
    const isAnswered = code === 0 || code === 128;
    named.push(...(errors.match(/\d+/gu) ?? []).map(Number));
    named = named.filter(
      (pid) => pid > 0 && pid !== process.pid && machine.isAlive(pid)
    );
    if (isAnswered && named.length === 0) {
      return;
    }
    if (machine.now() >= until) {
      const detail = errors || named.join(", ");
      throw new Error(
        `taskkill pid ${child.pid} failed (code ${code ?? "timeout"})${detail ? `: ${detail}` : ""}`
      );
    }
    machine.sleep(STOP_RETRY_MS);
  }
}

/** Setup's address, optionally targeting one page; the local key stays in its fragment. */
export const setupPageUrlOf = (url: string, step?: string) =>
  step !== undefined && step !== ""
    ? `${url}&step=${encodeURIComponent(step)}`
    : url;
