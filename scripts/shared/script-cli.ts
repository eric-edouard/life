import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ParseArgsConfig } from "node:util";
import { parseArgs } from "node:util";

// Shared script primitives: `parseScriptArgs` over `node:util` `parseArgs`, `timedStep`, `withScratchDir`, and
// `execSyncResult` for synchronous script helpers that cannot await `execOk`.

type ScriptArgsConfig = Omit<ParseArgsConfig, "args">;

/**
 * Parses CLI flags for a script using `node:util` `parseArgs`. Prints `usage` to stdout and exits 0 on `--help`/`-h`
 * (when `help` is declared or defaulted), and prints the error + `usage` to stderr and exits 2 on invalid arguments.
 */
const parseScriptArgs = <T extends ScriptArgsConfig>(
  config: T & { usage?: string },
  argv: readonly string[] = process.argv.slice(2)
) => {
  const { usage, ...rest } = config;
  const options = {
    help: { short: "h", type: "boolean" as const },
    ...rest.options,
  };
  try {
    const parsed = parseArgs({
      strict: true,
      ...rest,
      args: [...argv],
      options,
    } as T & { args: string[]; options: typeof options });
    if ((parsed.values as { help?: boolean }).help === true) {
      if (usage !== undefined) {
        process.stdout.write(`${usage}\n`);
      }
      return process.exit(0);
    }
    return parsed;
  } catch (error) {
    if (usage === undefined) {
      throw error;
    }
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    );
    process.stderr.write(`${usage}\n`);
    return process.exit(2);
  }
};

/** Runs `run` and prints how many seconds `name` took. */
const timedStep = async <T>(
  name: string,
  run: () => Promise<T>
): Promise<T> => {
  const t0 = performance.now();
  const out = await run();
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  process.stdout.write(`[${secs}s] ${name}\n`);
  return out;
};

/** Runs `fn` with a fresh temp directory under `os.tmpdir()` and removes it on exit. */
const withScratchDir = async <T>(
  prefix: string,
  fn: (dir: string) => Promise<T> | T
): Promise<T> => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};

/**
 * Synchronous one-shot subprocess helper for script functions that must stay synchronous (git commands should use
 * `git`/`gitOut` from `@life/server/src/core/proc`, and async scripts should use `exec`/`execOk`).
 */
const execSyncResult = (
  cmd: string[],
  o: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    stdin?: string;
    timeout?: number;
  } = {}
): {
  code: number;
  killed?: NodeJS.Signals | number;
  stderr: string;
  stdout: string;
} => {
  const proc = Bun.spawnSync(cmd, {
    cwd: o.cwd,
    env: o.env,
    stderr: "pipe",
    stdin: o.stdin === undefined ? undefined : Buffer.from(o.stdin),
    stdout: "pipe",
    timeout: o.timeout,
    windowsHide: true,
  });
  return {
    // A process a signal killed has no exit code: 128, never a code a caller reads as an ordinary answer (diff's 1).
    code: proc.exitCode ?? 128,
    ...(proc.signalCode !== undefined ? { killed: proc.signalCode } : {}),
    stderr: proc.stderr.toString(),
    stdout: proc.stdout.toString(),
  };
};

// Children started by development drivers cannot outlive their driver.
const children = new Set<{ kill: () => void }>();
process.once("exit", () => {
  for (const child of children) {
    child.kill();
  }
});
const startScriptProcess = <
  const In extends Bun.Spawn.Writable = "ignore",
  const Out extends Bun.Spawn.Readable = "pipe",
  const Err extends Bun.Spawn.Readable = "inherit",
>(
  command: string[],
  options: Bun.Spawn.SpawnOptions<In, Out, Err>
): Bun.Subprocess<In, Out, Err> => {
  const child = Bun.spawn(command, { windowsHide: true, ...options });
  children.add(child);
  void child.exited
    .catch(() => undefined)
    .finally(() => {
      children.delete(child);
    });
  return child;
};

/** Readiness is one line on stdout, bounded even when the child never prints or exits. */
const firstScriptLine = async (
  child: Bun.Subprocess<"ignore", "pipe">,
  timeout = 30_000
): Promise<string> => {
  const reader = child.stdout.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (() => {
        const decoder = new TextDecoder();
        const read = async (line: string): Promise<string> => {
          const { value, done } = await reader.read();
          const text = line + decoder.decode(value, { stream: !done });
          if (text.includes("\n")) {
            return text.split("\n")[0] ?? "";
          }
          if (done) {
            throw new Error("child exited before readiness");
          }
          return await read(text);
        };
        return read("");
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("child readiness timed out")),
          timeout
        );
      }),
    ]);
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    clearTimeout(timer);
    await reader.cancel();
    reader.releaseLock();
  }
};

export type { ScriptArgsConfig };
export {
  execSyncResult,
  firstScriptLine,
  parseScriptArgs,
  startScriptProcess,
  timedStep,
  withScratchDir,
};
