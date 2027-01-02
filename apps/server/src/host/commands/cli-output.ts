import type { Command, CommandOptions } from "commander";
import { CommanderError } from "commander";

// Shared output, refusal handling, and Commander execution for CLI commands.

/** Prints `value` as formatted JSON and returns exit code 0. */
export const printJson = (value: unknown) => {
  process.stdout.write(`${JSON.stringify(value, undefined, 2)}\n`);
  return 0;
};

/** Runs a CLI command body; a thrown refusal prints its message to stderr and exits 2. */
export async function refusingCommand(run: () => number | Promise<number>) {
  try {
    return await run();
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
}

/** Shared exit-code slot for nested Commander actions returning numeric exit codes. */
export interface ExitSlot {
  code: number;
}

/** Wraps an async action returning an exit code into a Commander action handler writing `slot.code`. */
export function setExit<A extends readonly unknown[]>(
  slot: ExitSlot,
  run: (...args: A) => number | Promise<number>
) {
  return async (...args: A) => {
    slot.code = await run(...args);
  };
}

/** Registers a subcommand on `parent` with optional flags and a numeric-exit action handler. */
export function addSub<A extends readonly unknown[]>(
  parent: Command,
  spec: string,
  slot: ExitSlot,
  run: (...args: A) => number | Promise<number>,
  o: {
    cmd?: CommandOptions;
    options?: readonly string[];
    required?: readonly string[];
  } = {}
) {
  const sub = parent.command(spec, o.cmd);
  for (const flag of o.options ?? []) {
    sub.option(flag);
  }
  for (const flag of o.required ?? []) {
    sub.requiredOption(flag);
  }
  return sub.action(setExit(slot, run));
}

/** Enables `exitOverride()` recursively on `cmd` and every registered subcommand. */
export function applyExitOverride(cmd: Command): Command {
  cmd.exitOverride();
  for (const sub of cmd.commands) {
    applyExitOverride(sub);
  }
  return cmd;
}

/**
 * Runs a Commander `Command` against user `args` (excluding `node`/`script`), catching `CommanderError` so help exits
 * 0 and any CLI usage error exits 2 without killing the process or logging a crash.
 */
export async function runCommander(
  build: (slot: ExitSlot) => Command,
  args: string[]
): Promise<number> {
  const slot: ExitSlot = { code: 0 };
  const cmd = applyExitOverride(build(slot));
  try {
    await cmd.parseAsync(args, { from: "user" });
    return slot.code;
  } catch (e) {
    if (e instanceof CommanderError) {
      if (e.exitCode !== 0 && e.code === "commander.unknownCommand") {
        cmd.outputHelp({ error: true });
      }
      return e.exitCode === 0 ? 0 : 2;
    }
    throw e;
  }
}
