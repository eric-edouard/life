import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

// The one place Life runs sudo (the Vault plan's section 4, his yes of 23 Dec 2026): the password he approved on his
// phone checks alone (`-v`, which runs nothing), then one command once. Privacy: the password is written only to sudo's
// stdin, only after sudo printed this run's own random prompt, and is in no argument, environment, log, file or result;
// the kept output is scrubbed of it. Code already running as his user can still replace Life and catch it: no sandbox
// (SECURITY.md, "An admin command").

/** The most bytes a password may be. */
const PASSWORD_BYTES = 255;
/** A newline or another control character would reach the command as what follows. */
const PASSWORD_CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
/** How much of a command's output is kept. */
const OUTPUT_KEPT = 4096;
/** How long sudo has to ask; then its stdin closes, so nothing waits on it. */
const PROMPT_MS = 20_000;
/** After that, how long the check has before it is killed; a command is never killed. */
const CHECK_GIVE_UP_MS = 10_000;
/** How long a process that has exited may still say something (a service it left behind holds the pipe). */
const AFTER_EXIT_MS = 2000;
/** Everything sudo and the command see of the environment. */
const CLEAN_ENV = { LC_ALL: "C", PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };

/** Where sudo is and how long it gets: a test's fake and short waits. */
export interface SudoOptions {
  giveUpMs?: number;
  promptMs?: number;
  sudo?: string;
}

/** Why `password` is never sent to anything; false when it may be. */
export const passwordProblemOf = (password: string): string | false =>
  (password === "" ||
    PASSWORD_CONTROL.test(password) ||
    Buffer.byteLength(password) > PASSWORD_BYTES) &&
  "that password can't be used";

/** The last `OUTPUT_KEPT` bytes of `chunks` with the password scrubbed. */
const keptOf = (buffer: Buffer, isCut: boolean, password: string): string => {
  // A cut may leave the end of an echoed password at the start: drop as much as one holds.
  const whole = isCut ? buffer.subarray(PASSWORD_BYTES) : buffer;
  return Buffer.from(whole.toString("utf-8").replaceAll(password, "•••"))
    .subarray(-OUTPUT_KEPT)
    .toString("utf-8");
};

/**
 * One sudo call: `args` after this run's prompt flags, the password written once when it asks. `giveUpMs` ends a call
 * that never finishes (the password check or storage approval).
 */
const callSudo = (
  args: readonly string[],
  password: string,
  { giveUpMs, promptMs = PROMPT_MS, sudo = "/usr/bin/sudo" }: SudoOptions
): Promise<{ asked: boolean; exitCode: number | null; output: string }> => {
  const prompt = `life-${randomBytes(16).toString("hex")}: `;
  return new Promise((resolve, reject) => {
    const child = spawn(sudo, ["-k", "-S", "-p", prompt, ...args], {
      cwd: "/",
      env: CLEAN_ENV,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let asked = false;
    let said = "";
    let buffer = Buffer.alloc(0);
    let isCut = false;
    const room = OUTPUT_KEPT + 2 * PASSWORD_BYTES;
    const keep = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > room) {
        buffer = buffer.subarray(-room);
        isCut = true;
      }
    };
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const noPrompt = setTimeout(() => {
      child.stdin.end();
    }, promptMs);
    if (giveUpMs !== undefined) {
      giveUp = setTimeout(() => {
        child.kill("SIGKILL");
      }, giveUpMs);
    }
    // A process gone before the password is read: nothing to do.
    child.stdin.on("error", () => undefined);
    child.stdout.on("data", keep);
    child.stderr.on("data", (chunk: Buffer) => {
      keep(chunk);
      if (asked) {
        return;
      }
      // The prompt has no newline and may come in pieces.
      said = (said + chunk.toString("latin1")).slice(-4 * prompt.length);
      if (said.includes(prompt)) {
        asked = true;
        clearTimeout(noPrompt);
        // Closed stdin already (too late): write nothing.
        if (!child.stdin.writableEnded) {
          child.stdin.end(`${password}\n`);
        }
      }
    });
    const settle = (exitCode: number | null) => {
      clearTimeout(noPrompt);
      clearTimeout(giveUp);
      child.stdin.end();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        asked,
        exitCode,
        output: keptOf(buffer, isCut, password).replaceAll(prompt, ""),
      });
    };
    child.on("error", (error) => {
      clearTimeout(noPrompt);
      clearTimeout(giveUp);
      reject(error);
    });
    child.on("exit", (code) => {
      const after = setTimeout(() => settle(code), AFTER_EXIT_MS);
      child.on("close", () => {
        clearTimeout(after);
        settle(code);
      });
    });
  });
};

/**
 * Whether macOS takes `password`, running nothing: `accepted` only when sudo asked for it and then succeeded, `refused`
 * when it asked and didn't, `notAsked` when it never asked (no password was sent).
 */
export const checkAdminPassword = async (
  password: string,
  options: SudoOptions = {}
): Promise<"accepted" | "notAsked" | "refused"> => {
  const { promptMs = PROMPT_MS } = options;
  const { asked, exitCode } = await callSudo(["-v"], password, {
    giveUpMs: promptMs + CHECK_GIVE_UP_MS,
    ...options,
  });
  if (!asked) {
    return "notAsked";
  }
  return exitCode === 0 ? "accepted" : "refused";
};

/** `command` run once as administrator, to its end however long that takes: how it ended and what it last said. */
export const runAdminCommand = async (
  command: readonly string[],
  password: string,
  options: SudoOptions & { commandTimeoutMs?: number } = {}
): Promise<{
  exitCode?: number;
  lastLine: string;
  output: string;
  result: "done" | "failed";
}> => {
  const { exitCode, output } = await callSudo(["--", ...command], password, {
    ...options,
    giveUpMs: options.commandTimeoutMs,
  });
  return {
    ...(exitCode === null ? {} : { exitCode }),
    lastLine: output.trimEnd().split("\n").at(-1)?.trim() ?? "",
    output,
    result: exitCode === 0 ? "done" : "failed",
  };
};
