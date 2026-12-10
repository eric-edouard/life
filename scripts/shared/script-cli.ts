import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ParseArgsConfig } from "node:util";
import { parseArgs } from "node:util";

// Shared script primitives: `parseScriptArgs` over `node:util` `parseArgs`, `timedStep`, `withScratchDir`, and
// `execSyncResult` for synchronous script helpers that cannot await `execOk`.

export type ScriptArgsConfig = Omit<ParseArgsConfig, "args">;

/** Parses `argv` with `node:util` `parseArgs` (`strict: true` by default); throws on unknown options or bad types. */
export function parseArgsOrThrow<T extends ScriptArgsConfig>(
  config: T,
  argv: readonly string[] = process.argv.slice(2)
) {
  return parseArgs({
    strict: true,
    ...config,
    args: [...argv],
  } as T & { args: string[] });
}

/**
 * Parses CLI flags for a script using `node:util` `parseArgs`. Prints `usage` to stdout and exits 0 on `--help`/`-h`
 * (when `help` is declared or defaulted), and prints the error + `usage` to stderr and exits 2 on invalid arguments.
 */
export function parseScriptArgs<T extends ScriptArgsConfig>(
  config: T & { usage?: string },
  argv: readonly string[] = process.argv.slice(2)
) {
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
    if ((parsed.values as { help?: boolean }).help) {
      if (usage) {
        console.log(usage);
      }
      process.exit(0);
    }
    return parsed;
  } catch (e) {
    console.error((e as Error).message);
    if (usage) {
      console.error(usage);
    }
    process.exit(2);
  }
}

/** Runs `run` and prints how many seconds `name` took. */
export async function timedStep<T>(name: string, run: () => Promise<T>) {
  const t0 = performance.now();
  const out = await run();
  const secs = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(`[${secs}s] ${name}`);
  return out;
}

/** Runs `fn` with a fresh temp directory under `os.tmpdir()` and removes it on exit. */
export async function withScratchDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T> | T
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}

/**
 * Synchronous one-shot subprocess helper for script functions that must stay synchronous (git commands should use
 * `git`/`gitOut` from `@life/server/src/core/proc`, and async scripts should use `exec`/`execOk`).
 */
export function execSyncResult(
  cmd: string[],
  o: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    stdin?: string;
  } = {}
) {
  const proc = Bun.spawnSync(cmd, {
    cwd: o.cwd,
    env: o.env,
    stderr: "pipe",
    stdin: o.stdin === undefined ? undefined : Buffer.from(o.stdin),
    stdout: "pipe",
    windowsHide: true,
  });
  return {
    code: proc.exitCode,
    stderr: proc.stderr.toString(),
    stdout: proc.stdout.toString(),
  };
}
