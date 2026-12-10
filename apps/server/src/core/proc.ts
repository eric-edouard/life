// Running other programs: one process to its end, one started and left to run, or one line from a server (git: `git.ts`).
// Every child is spawned hidden (`windowsHide`): life.exe is a GUI-subsystem program on Windows, so a console child
// would open its own visible window on his desktop; a no-op on every other system.

import { MIN } from "./clock";
import { log } from "./log";
import { cliEnv, HAS_LOGIN_SHELL } from "./platform";

/**
 * Ends this process within a second of its driver's end (`driver`, its parent's pid, which the parent passes: read at
 * start, the parent may already be gone): a worker never outlives the process that waits on it.
 */
export function endWithDriver(driver: number) {
  const check = () => {
    if (process.ppid !== driver) {
      process.exit(1);
    }
  };
  check();
  setInterval(check, 1000).unref();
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
    stdin?: string;
    timeout?: number;
  } = {}
) {
  let proc: Bun.Subprocess<Blob | undefined, "pipe", "pipe">;
  const timeout = o.timeout ?? MIN;
  const started = performance.now();
  try {
    proc = Bun.spawn(cmd, {
      cwd: o.cwd,
      env: o.env,
      stderr: "pipe",
      stdin: o.stdin === undefined ? undefined : new Blob([o.stdin]),
      stdout: "pipe",
      timeout,
      windowsHide: true,
    });
  } catch (e) {
    return {
      code: -1,
      killed: null,
      stderr: (e as Error).message,
      stdout: "",
      timedOut: false,
    };
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const killed = proc.signalCode;
  const timedOut = killed !== null && performance.now() - started >= timeout;
  return { code, killed, stderr, stdout, timedOut };
}

/** `exec` for a step that must work: its output, or an error with what it said, named by its first two words. */
export async function execOk(
  cmd: string[],
  o: Parameters<typeof exec>[1] = {}
) {
  const r = await exec(cmd, o);
  if (r.code !== 0) {
    throw new Error(
      `${cmd.slice(0, 2).join(" ")}: ${(r.stderr || r.stdout).trim().slice(-800)}`
    );
  }
  return r.stdout;
}

/**
 * The program the desk launches for a CLI: found on the PATH as it is now (`cliEnv`), less any `node_modules/.bin` (where
 * `bun run` puts Life's own pinned Codex, which is not his); the bare name when none is found.
 */
export function readProgram(name: string) {
  const path = (cliEnv().PATH ?? "")
    .split(":")
    .filter((d) => !d.endsWith("node_modules/.bin"))
    .join(":");
  return Bun.which(name, { PATH: path }) ?? name;
}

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
) {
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
    return;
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
}

/**
 * What `probe` gives once it gives anything, tried every `every` ms until `ms` have passed by the clock (a loaded Mac's
 * tries take longer than their wait); else throws `what` isn't answering.
 */
export async function untilAnswers<T>(
  probe: () => Promise<T | undefined>,
  what: string,
  ms = 30_000,
  every = 1000
): Promise<T> {
  const end = performance.now() + ms;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: a try, until it answers
    const answer = await probe().catch(() => undefined);
    if (answer !== undefined) {
      return answer;
    }
    if (performance.now() >= end) {
      throw new Error(`${what} isn't answering`);
    }
    await Bun.sleep(every);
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

const LOGIN_MARK = "LIFE_LOGIN_ENV_MARK";
const loginEnvs = new Map<string, Record<string, string>>();

/**
 * The environment of his login shell (his keys, his PATH), read by running it interactive and login: `env -0` between
 * two markers, so a profile's own output never mixes in. Only an agent of his own Life is given it (`host-sessions.ts`).
 * A failure gives `{}` and is logged without a value, and is tried again next time. Values are never logged or stored.
 * ponytail: read once per desk process, so a change to his shell profile takes effect at the desk's next start;
 * upgrade path: read again when the profile's mtime changes.
 */
export async function readLoginEnv(shell = process.env.SHELL ?? "/bin/zsh") {
  const known = loginEnvs.get(shell);
  if (known || !HAS_LOGIN_SHELL) {
    return known ?? {};
  }
  const r = await exec(
    [shell, "-ilc", `printf ${LOGIN_MARK}; env -0; printf ${LOGIN_MARK}`],
    { env: cliEnv(), timeout: 15_000 }
  );
  const [, body] = r.stdout.split(LOGIN_MARK);
  if (r.code !== 0 || body === undefined) {
    log("desk.runtime", { code: r.code, ok: false, what: "login-env" });
    return {};
  }
  const env: Record<string, string> = {};
  for (const entry of body.split("\0")) {
    const eq = entry.indexOf("=");
    if (eq > 0) {
      env[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
  }
  loginEnvs.set(shell, env);
  return env;
}
