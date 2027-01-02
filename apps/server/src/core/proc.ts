// Running other programs: one process to its end, one started and left to run, or one line from a server (git: `git.ts`).
// Every child is spawned hidden (`windowsHide`): life.exe is a GUI-subsystem program on Windows, so a console child
// would open its own visible window on his desktop; a no-op on every other system.

import { existsSync } from "node:fs";
import { delimiter, posix, win32 } from "node:path";

import { cliEnv } from "./cli-env";
import { MIN } from "./clock";
import { WINDOWS } from "./platform";
import { thrownErrorOf } from "./thrown-error";

/** Ends `pid` and every process under it on Windows, where there are no process groups (`process.kill(-pid)` throws). */
export function killTree(pid: number) {
  Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
    stderr: "ignore",
    stdout: "ignore",
    timeout: 10_000,
    windowsHide: true,
  });
}

/** Terminates a live child process cleanly across platforms (`killTree` on Windows, `proc.kill()` on POSIX). */
export function killProcess(proc: {
  exitCode: number | null;
  kill: () => void;
  pid: number;
}): void {
  if (proc.exitCode !== null) {
    return;
  }
  if (WINDOWS) {
    killTree(proc.pid);
  } else {
    proc.kill();
  }
}

/**
 * Runs `cmd` to its end: its exit code, output, the signal that killed it (SIGTERM after `timeout` ms), if any, and
 * whether that was the timeout rather than a kill from outside.
 * A program that cannot start (not on PATH) exits -1 with the reason, like any failure.
 */
export async function exec(
  cmd: string[],
  o: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    /** `cmd` leads its own process group: its timeout or abort kills the whole group, and its end sweeps what it left in it. */
    group?: boolean;
    /** Cancels the running process (or its process group / tree) and awaits termination before returning. */
    signal?: AbortSignal;
    stdin?: string;
    timeout?: number;
  } = {}
) {
  if (o.signal?.aborted === true) {
    return {
      code: -1,
      killed: "SIGTERM" as NodeJS.Signals | null,
      stderr: "",
      stdout: "",
      timedOut: false,
    };
  }
  let proc: Bun.Subprocess<Blob | "ignore", "pipe", "pipe">;
  const timeout = o.timeout ?? MIN;
  const started = performance.now();
  try {
    proc = Bun.spawn(cmd, {
      cwd: o.cwd,
      detached: o.group === true,
      env: o.env,
      stderr: "pipe",
      stdin: o.stdin === undefined ? "ignore" : new Blob([o.stdin]),
      stdout: "pipe",
      // A group's timeout is the group's own (below): Bun's would end the leader alone. On Windows every timeout is
      // ours: a launcher (a venv's python.exe) leaves a child holding the output open, and only its tree's end closes it.
      timeout: o.group === true || WINDOWS ? undefined : timeout,
      windowsHide: true,
    });
  } catch (e) {
    return {
      code: -1,
      killed: null,
      stderr: thrownErrorOf(e).message,
      stdout: "",
      timedOut: false,
    };
  }
  const group = o.group === true ? proc.pid : undefined;
  const state = { aborted: false, groupTimedOut: false };
  let forceKillTimer: ReturnType<typeof setTimeout> | undefined;
  const endChild = (sig: NodeJS.Signals) => {
    if (WINDOWS) {
      if (proc.exitCode === null) {
        killTree(proc.pid);
      }
    } else if (group !== undefined) {
      killGroup(group, sig);
    } else if (proc.exitCode === null) {
      proc.kill(sig);
    }
  };
  const onAbort = () => {
    state.aborted = true;
    endChild("SIGTERM");
    if (!WINDOWS) {
      forceKillTimer = setTimeout(() => endChild("SIGKILL"), 250);
    }
  };
  o.signal?.addEventListener("abort", onAbort, { once: true });
  const timer =
    (group === undefined && !WINDOWS) || timeout <= 0
      ? undefined
      : setTimeout(() => {
          state.groupTimedOut = true;
          endChild("SIGKILL");
        }, timeout);
  let stdout: string;
  let stderr: string;
  let code: number;
  try {
    [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
  } finally {
    clearTimeout(timer);
    clearTimeout(forceKillTimer);
    o.signal?.removeEventListener("abort", onAbort);
    if (group !== undefined && !WINDOWS && killGroup(group, "SIGKILL")) {
      await waitGroupGone(group);
    }
  }
  // A tree ended by `taskkill` has no signal; it reads as the timeout's kill, as a group's does.
  const killed = state.groupTimedOut
    ? "SIGKILL"
    : state.aborted
      ? (proc.signalCode ?? "SIGTERM")
      : proc.signalCode;
  const timedOut =
    !state.aborted &&
    (state.groupTimedOut ||
      (killed !== null &&
        timeout > 0 &&
        performance.now() - started >= timeout));
  return { code, killed, stderr, stdout, timedOut };
}

/**
 * Sends `signal` to every process in the group `group` leads (a child spawned `detached`); whether any was there.
 * Never the caller's own group, nor 0 or 1.
 */
export function killGroup(group: number, signal: NodeJS.Signals | 0) {
  if (group <= 1 || group === process.pid) {
    return false;
  }
  try {
    process.kill(-group, signal);
    return true;
  } catch {
    return false;
  }
}

/** Polls until every member of process group `group` is reaped (or `timeoutMs` passes) so callers never race with SIGKILL teardown. */
async function waitGroupGone(group: number, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (killGroup(group, 0) && performance.now() < deadline) {
    await Bun.sleep(10);
  }
}

/** Builds an AbortError representing caller cancellation. */
export const abortError = (): Error =>
  Object.assign(new Error("aborted"), { name: "AbortError" });

/** Throws AbortError when `signal` has aborted. A call, so a check after an await is not narrowed away by an earlier one. */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted === true) {
    throw abortError();
  }
}

/** Whether `error` represents an explicit caller abort. */
export const isAbortError = (error: unknown): boolean =>
  error instanceof Error && error.name === "AbortError";

/** Sleeps `ms` milliseconds, rejecting immediately with AbortError if `signal` aborts. */
export function sleepAbortable(
  ms: number,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted === true) {
    return Promise.reject(abortError());
  }
  if (!signal) {
    return Bun.sleep(ms);
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** A program killed at its timeout: what it was doing may still have happened (a write it had sent on). */
export class TimedOut extends Error {}

const FAILURE_TAIL = 800;
const FAILURE_LINES = 5;
const FAILURE_LINE_LENGTH = 300;

/** The end of what a failed program said, after its first error lines: a compiler's error sits above a long command line. */
const failureTextOf = (said: string): string =>
  [
    ...said
      .slice(0, -FAILURE_TAIL)
      .split("\n")
      .filter((line) => /\berror: /u.test(line))
      .slice(0, FAILURE_LINES)
      .map((line) => line.slice(0, FAILURE_LINE_LENGTH)),
    said.slice(-FAILURE_TAIL),
  ].join("\n");

/** `exec` for a step that must work: its output, or an error with what it said, named by its first two words (`TimedOut` at its timeout, `AbortError` when cancelled). */
export async function execOk(
  cmd: string[],
  o: Parameters<typeof exec>[1] = {}
) {
  const r = await exec(cmd, o);
  if (o.signal?.aborted === true && r.code !== 0) {
    throw abortError();
  }
  if (r.code !== 0) {
    throw new (r.timedOut ? TimedOut : Error)(
      `${cmd.slice(0, 2).join(" ")}: ${failureTextOf(Bun.stripANSI(r.stderr || r.stdout).trim())}`
    );
  }
  return r.stdout;
}

/**
 * The program the agent service launches for a CLI: found on the PATH as it is now (`cliEnv`), less any `node_modules/.bin` (where
 * `bun run` puts Life's own pinned Codex, which is not his); the bare name when none is found.
 */
export function readProgram(name: string) {
  const path = (cliEnv().PATH ?? "")
    .split(delimiter)
    .filter((d) => !d.replaceAll("\\", "/").endsWith("node_modules/.bin"))
    .join(delimiter);
  return Bun.which(name, { PATH: path }) ?? name;
}

const POSIX_TOOL_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/opt/local/bin",
  "/usr/bin",
];

function windowsToolDirs(env: Record<string, string | undefined>): string[] {
  const dirs: string[] = [];
  if (env.LOCALAPPDATA !== undefined && env.LOCALAPPDATA !== "") {
    dirs.push(win32.join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"));
  }
  if (env.USERPROFILE !== undefined && env.USERPROFILE !== "") {
    dirs.push(win32.join(env.USERPROFILE, "scoop", "shims"));
  }
  dirs.push("C:\\ProgramData\\chocolatey\\bin");
  if (env.ProgramFiles !== undefined && env.ProgramFiles !== "") {
    dirs.push(
      win32.join(env.ProgramFiles, "ffmpeg", "bin"),
      win32.join(env.ProgramFiles, "poppler", "Library", "bin")
    );
  }
  return dirs;
}

/**
 * Resolves a helper binary (such as `ffmpeg`, `pdftotext`, `pdftoppm`, `sips`, `textutil`) even when Life runs as a
 * service with a minimal `PATH` (launchd omits `/opt/homebrew/bin`; Windows services omit user shims).
 * Search order: explicit `configured` path -> `PATH` -> bundled `tools/bin` beside the executable -> standard OS dirs.
 */
export function resolveBinary(
  name: string,
  opts: {
    configured?: string;
    env?: Record<string, string | undefined>;
    execPath?: string;
    exists?: (path: string) => boolean;
    extraDirs?: readonly string[];
    which?: (bin: string, o?: { PATH?: string }) => string | null;
    windows?: boolean;
  } = {}
): string | null {
  if (opts.configured !== undefined && opts.configured.length > 0) {
    return opts.configured;
  }
  const env = opts.env ?? process.env;
  const which = opts.which ?? Bun.which;
  const onPath = which(
    name,
    env.PATH === undefined ? undefined : { PATH: env.PATH }
  );
  if (onPath !== null && onPath.length > 0) {
    return onPath;
  }
  const isWin = opts.windows ?? WINDOWS;
  const path = isWin ? win32 : posix;
  const exists = opts.exists ?? existsSync;
  const execDir = path.dirname(opts.execPath ?? process.execPath);
  const dirs = [
    path.join(execDir, "tools", "bin"),
    ...(opts.extraDirs ?? (isWin ? windowsToolDirs(env) : POSIX_TOOL_DIRS)),
  ];
  const filename =
    isWin && !name.toLowerCase().endsWith(".exe") ? `${name}.exe` : name;
  for (const dir of dirs) {
    const candidate = path.join(dir, filename);
    if (exists(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** Resolved absolute path for `name`, or the bare `name` when not found (so `exec` reports a clear failure). */
export const binaryPathOf = (name: string): string =>
  resolveBinary(name) ?? name;

/**
 * Runs `cmd` with `input` on its stdin, kept open (a server that quits at the end of its input before answering), to
 * the first whole line of its output that `done` accepts: that line, or undefined when it exits, refuses its input,
 * `done` throws or `timeout` ms pass first. It is killed either way.
 */
export async function firstLine(
  cmd: string[],
  input: string,
  done: (line: string) => boolean,
  o: { env?: Record<string, string>; timeout?: number } = {}
): Promise<string | undefined> {
  let proc: Bun.Subprocess<"pipe", "pipe", "ignore">;
  try {
    proc = Bun.spawn(cmd, {
      env: o.env,
      stderr: "ignore",
      stdin: "pipe",
      stdout: "pipe",
      timeout: o.timeout ?? MIN,
      windowsHide: true,
    });
  } catch {
    return undefined;
  }
  let out = "";
  try {
    // Awaited, so a server gone before reading (EPIPE) rejects here, not as an unhandled error.
    await proc.stdin.write(input);
    await proc.stdin.flush();
    for await (const chunk of proc.stdout.pipeThrough(
      new TextDecoderStream()
    )) {
      out += chunk;
      const line = out.split("\n").slice(0, -1).find(done);
      if (line !== undefined) {
        return line;
      }
    }
  } catch {
    // No answer.
  } finally {
    proc.kill();
  }
  return undefined;
}

/**
 * What `probe` gives once it gives anything, tried every `every` ms until `ms` have passed by the clock (a loaded Mac's
 * tries take longer than their wait); else throws `what` isn't answering. Rejects immediately with AbortError if
 * `signal` aborts.
 */
export async function untilAnswers<T>(
  probe: () => Promise<T | undefined>,
  what: string,
  ms = 30_000,
  every = 1000,
  signal?: AbortSignal
): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    if (signal?.aborted === true) {
      throw abortError();
    }
    let answer: T | undefined;
    try {
      answer = await probe();
    } catch {
      answer = undefined;
    }
    throwIfAborted(signal);
    if (answer !== undefined) {
      return answer;
    }
    if (performance.now() >= end) {
      throw new Error(`${what} isn't answering`);
    }
    await sleepAbortable(every, signal);
  }
}

/**
 * Builds a minimal subprocess environment carrying only the allowlisted keys from `process.env` plus `overrides`,
 * so secrets (such as `loadSignInKeys` and API tokens) never leak to external CLIs.
 */
export function allowlistEnv(
  keys: readonly string[],
  overrides: Record<string, string> = {}
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {};
  for (const key of keys) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return { ...env, ...overrides };
}

export function forceStopGroup(pid: number) {
  if (WINDOWS) killTree(pid);
  else killGroup(pid, "SIGKILL");
}
export function stopGroupedChild(proc: Bun.Subprocess, stopped: () => void) {
  const { pid } = proc;
  if (WINDOWS) {
    if (proc.exitCode === null) forceStopGroup(pid);
    stopped();
    return;
  }
  killGroup(pid, "SIGTERM");
  const timer = setTimeout(() => {
    forceStopGroup(pid);
    stopped();
  }, 250);
  void proc.exited.then(() => {
    if (!killGroup(pid, 0)) {
      clearTimeout(timer);
      stopped();
    }
  });
}

export function spawnGroupedChild(
  cmd: string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    stdin: "pipe";
    stdout: "pipe";
    stderr: "ignore";
    windowsHide: true;
  }
) {
  return Bun.spawn(cmd, { ...options, detached: !WINDOWS });
}
