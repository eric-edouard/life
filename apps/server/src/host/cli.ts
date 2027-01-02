import { ProtocolError } from "@modelcontextprotocol/server";
import { Command, CommanderError } from "commander";

import { drainReporting } from "../core/developer-reporting";
import { log, setLogDir } from "../core/log";
import { errorOf, setLogProcess } from "../core/log-line";
import { loadSignInKeys } from "../core/secret";
import { tendHeap } from "../core/tend-heap";
import { OWNER_WRITES, UNDER_AGENT_ENV } from "../core/write-allowlists";
import { PollParams } from "../events/events";
import type { PluginCapability } from "../plugins/contract";
import {
  registerPluginCardSubmitter,
  registerPluginHostReader,
} from "../plugins/host-rpc";
import { closePlugins, loadPlugins } from "../plugins/loader";
import { buildArchiveCommand } from "./commands/archive-command";
import { buildBackupCommand } from "./commands/backup-command";
import { buildBridgeCommand } from "./commands/bridge-command";
import { buildBrowserCommand } from "./commands/browser-command";
import { buildChatMarksCommand } from "./commands/chat-marks-command";
import { buildChatSyncCommand } from "./commands/chat-sync-command";
import type { ExitSlot } from "./commands/cli-output";
import { addSub, runCommander } from "./commands/cli-output";
import { buildComputerCommand } from "./commands/computer-command";
import { buildComputerScreenCommand } from "./commands/computer-screen-command";
import { buildDesignCommand } from "./commands/design-command";
import { buildAgentsCommand } from "./commands/grants-command";
import { buildImessageAutomationCommand } from "./commands/imessage-automation-command";
import { buildInstructionsCommand } from "./commands/instructions-command";
import { buildMemoryCommand } from "./commands/memory-command";
import { buildMoveCommand } from "./commands/move-command";
import { buildPairCommand } from "./commands/pair-command";
import { buildPeerCommand } from "./commands/peer-command";
import { buildPluginCommand } from "./commands/plugin-command";
import { addRootCommands } from "./commands/root-commands";
import { runSatelliteCli } from "./commands/satellite-command";
import { buildSettingsCommand } from "./commands/settings-command";
import { buildSignInCommand } from "./commands/sign-in-command";
import { buildVisualCommand } from "./commands/visual-command";
import { buildVoiceCommand } from "./commands/voice-command";
import { buildWatchCommand } from "./commands/watch-command";
import { buildWebAddressCommand } from "./commands/web-address-command";
import { gateway } from "./gateway";
import { waitForEvents } from "./http/event-poll";
import { askLifeMainSession } from "./http/tools/agent-tools";
import {
  pluginCardSubmitter,
  pluginHostReader,
} from "./messaging/plugin-host-reader";
import { hostPlatform } from "./platform/host-platform";
import type { NonHostRole } from "./platform/host-role";
import { nonHostRole } from "./platform/host-role";
import { prepareVoiceSecrets } from "./processes/voice";
import { isBeforeWriteBoundary } from "./updates/recovery-handshake";
import { SATELLITE_ROOT, satellitePaths } from "./watcher/satellite-store";
import { superviseCommand } from "./windows/supervise";

class OwnerWriteRefusedError extends Error {
  constructor() {
    super("refused: Life's own agents never write as him");
  }
}

/** Whether `bun life <command> <verb>` writes as him (`OWNER_WRITES`). Pure. */
export const isOwnerWriteOf = (command: string, verb?: string): boolean => {
  const writes = OWNER_WRITES[command];
  return (
    writes === true ||
    Boolean(
      typeof verb === "string" && verb.length > 0 && writes?.includes(verb)
    )
  );
};

/**
 * Pre-parse owner-write check over raw user args: checks the first two non-dash tokens so registered agents are refused
 * before argument parsing or validation (even with `--` or flags before the command/verb). Pure.
 */
export function isPreParseOwnerWrite(args: readonly string[]): boolean {
  const [command, verb] = args.filter((a) => !a.startsWith("-"));
  return (
    command !== undefined && command.length > 0 && isOwnerWriteOf(command, verb)
  );
}

function buildEventsCommand(slot: ExitSlot): Command {
  const cmd = new Command("events");
  addSub(
    cmd,
    "wait <event-or-card> [args]",
    slot,
    async (
      name: string,
      args: string | undefined,
      opts: { cursor?: string },
      sub: Command
    ) => {
      let poll: Parameters<typeof waitForEvents>[0];
      try {
        const parsedArgs: unknown = JSON.parse(args ?? "{}");
        poll = PollParams.parse({
          arguments: parsedArgs,
          cursor: opts.cursor ?? null,
          name,
        });
      } catch (error) {
        sub.outputHelp({ error: true });
        process.stderr.write(
          `${error instanceof Error ? error.message : String(error)}\n`
        );
        return 2;
      }
      try {
        // An ended caller (a closed ssh, a stopped script) leaves its child to launchd: a wait nobody reads would stay
        // for days, at 60 MB each. Windows keeps the parent's id: there it ends with its news, as before.
        const caller = process.ppid;
        const news = await waitForEvents(
          poll,
          undefined,
          () => process.ppid === caller
        );
        if (!news) {
          return 1;
        }
        process.stdout.write(`${JSON.stringify(news)}\n`);
        return 0;
      } catch (error) {
        if (error instanceof ProtocolError) {
          process.stderr.write(`${error.message}\n`);
          return 2;
        }
        throw error;
      }
    },
    { options: ["--cursor <cursor>"] }
  );
  return cmd;
}

/** Commands that use live plugin subprocesses; narrow daemons restrict loaded capabilities. */
const PLUGIN_COMMANDS: Readonly<
  Record<string, readonly PluginCapability[] | true>
> = {
  "agent-service": ["payments", "source"],
  ask: true,
  "change-directory-entry": ["source"],
  "chat-sync": ["events"],
  events: ["payments", "source"],
  gateway: true,
  memory: true,
  move: true,
  settings: ["source"],
  status: true,
  watch: true,
};

/** Plugin capabilities `bun life <args>` should load, or `null` when the command uses no live plugins. Pure. */
export function pluginCapabilitiesForCli(
  args: readonly string[]
): readonly PluginCapability[] | true | null {
  const command = args.find((a) => !a.startsWith("-"));
  return command === undefined ? null : (PLUGIN_COMMANDS[command] ?? null);
}

/** What leads an update to its write boundary, or answers while it does. Anything else could convert data too early. */
const BEFORE_WRITE_BOUNDARY = new Set([
  "admit",
  "agent-service migrate",
  "app",
  "encrypt-storage",
  "gateway",
  "supervise",
]);

class UpdateStartingError extends Error {
  constructor() {
    super("refused: an update is starting, try again in a minute");
  }
}

/** Long-running host services that must never start on a parked or helper Mac. */
const HOST_SERVICES = new Set([
  "agent-service",
  "agent-service run",
  "archive",
  "archive run",
  "chat-sync",
  "chat-sync run",
  "gateway",
  "watch",
  "watch run",
]);

class NonHostRefusedError extends Error {
  constructor(role: NonHostRole) {
    super(
      `refused: this Mac is ${role === "helper" ? "a helper" : "parked"}, so host services must not run here`
    );
  }
}

/** Command builders mounted onto the root `life` CLI from a higher layer (the agent service: `agent-service/life-entry.ts`). */
export type ExtraCommandBuilder = (slot: ExitSlot) => Command;

/**
 * Builds the root `life` Commander tree: zero options on the root or any command with subcommands, `exitOverride()` on
 * every command, and an authoritative `preAction` hook enforcing `OWNER_WRITES` under a registered agent (`UNDER_AGENT_ENV`).
 */
export function buildProgram(
  extra: readonly ExtraCommandBuilder[] = [],
  slot: ExitSlot = { code: 0 },
  machineDir?: string
): Command {
  const program = new Command("life");
  program.hook("preAction", (_thisCommand, actionCommand) => {
    const chain: string[] = [];
    for (
      let cur: Command = actionCommand;
      cur.parent !== null;
      cur = cur.parent
    ) {
      chain.unshift(cur.name());
    }
    if (
      (process.env[UNDER_AGENT_ENV] ?? "") !== "" &&
      isOwnerWriteOf(chain[0] ?? "", chain[1])
    ) {
      throw new OwnerWriteRefusedError();
    }
    const joined = chain.join(" ");
    if (HOST_SERVICES.has(joined)) {
      const blocked = nonHostRole(machineDir);
      if (blocked !== undefined) {
        throw new NonHostRefusedError(blocked);
      }
    }
    if (!BEFORE_WRITE_BOUNDARY.has(joined) && isBeforeWriteBoundary()) {
      throw new UpdateStartingError();
    }
  });

  for (const builder of [
    buildAgentsCommand,
    buildArchiveCommand,
    buildBackupCommand,
    buildBridgeCommand,
    buildBrowserCommand,
    buildChatMarksCommand,
    buildChatSyncCommand,
    buildComputerCommand,
    buildComputerScreenCommand,
    buildDesignCommand,
    buildEventsCommand,
    buildImessageAutomationCommand,
    buildInstructionsCommand,
    buildMemoryCommand,
    buildMoveCommand,
    buildPairCommand,
    buildPeerCommand,
    buildPluginCommand,
    buildSettingsCommand,
    buildSignInCommand,
    buildVisualCommand,
    buildVoiceCommand,
    buildWebAddressCommand,
    ...extra,
  ]) {
    program.addCommand(builder(slot));
  }

  addRootCommands(program, slot);

  addSub(
    program,
    "ask <words...>",
    slot,
    async (parts: string[], opts: { matter?: string }) => {
      const words = parts.join(" ").trim();
      if (!words) {
        process.stderr.write(
          "usage: bun life ask '<his words>' [--matter <id>]\n"
        );
        return 2;
      }
      const answer = await askLifeMainSession(
        {
          words,
          ...(typeof opts.matter === "string" &&
            opts.matter.length > 0 && { matter: opts.matter }),
        },
        (line) => {
          process.stdout.write(`${JSON.stringify(line)}\n`);
        }
      );
      process.stdout.write(`${JSON.stringify(answer)}\n`);
      return "kind" in answer && answer.kind === "reply" ? 0 : 1;
    },
    { options: ["--matter <id>"] }
  );

  addSub(program, "gateway", slot, async () => {
    await gateway((event) => {
      process.stdout.write(
        `${event.at} ${event.kind === "actions" ? `actions: ${event.state}` : "new code or sources: restarting"}\n`
      );
    });
    return 0;
  });

  addSub(program, "supervise", slot, async () => {
    const result = await hostPlatform.supervise(superviseCommand);
    if (result === 2) {
      process.stderr.write(
        "supervise is the Windows supervisor's: Life.app is the Mac's\n"
      );
    }
    return result;
  });

  program.addCommand(buildWatchCommand(slot));

  return program;
}

/**
 * Runs the `life` CLI against user `args` (excluding `node`/`script`), enforcing `OWNER_WRITES` pre-parse and via
 * `preAction`, and returning the process exit code without calling `process.exit`.
 */
export async function runCli(
  userArgs: readonly string[],
  extra: readonly ExtraCommandBuilder[] = [],
  machineDir?: string
): Promise<number> {
  const command = userArgs.find((a) => !a.startsWith("-"));
  setLogProcess(command);
  // Pre-parse refusal: registered agents are refused before parsing or running any owner-write command.
  if (
    (process.env[UNDER_AGENT_ENV] ?? "") !== "" &&
    isPreParseOwnerWrite(userArgs)
  ) {
    process.stderr.write("refused: Life's own agents never write as him\n");
    return 2;
  }

  try {
    return await runCommander(
      (slot) => buildProgram(extra, slot, machineDir),
      [...userArgs]
    );
  } catch (error) {
    if (
      error instanceof OwnerWriteRefusedError ||
      error instanceof UpdateStartingError ||
      error instanceof NonHostRefusedError
    ) {
      process.stderr.write(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

/**
 * Runs the `life` CLI: host's commands and `extra` from the layer above (the agent service's, `agent-service/life-entry.ts`, the one
 * entry: host never imports the agent service).
 */
export async function main(
  extra: readonly ExtraCommandBuilder[] = []
): Promise<void> {
  const rawArgs = process.argv.slice(2);
  // Pre-init short-circuit for parked-Mac satellite mode: runs BEFORE primary secrets, plugins, or Voice init.
  if (rawArgs[0] === "satellite") {
    if (
      (process.env[UNDER_AGENT_ENV] ?? "") !== "" &&
      isPreParseOwnerWrite(rawArgs)
    ) {
      process.stderr.write("refused: Life's own agents never write as him\n");
      process.exit(2);
    }
    setLogDir(satellitePaths(SATELLITE_ROOT).logDir);
    const code = await runSatelliteCli(rawArgs.slice(1));
    if (code !== 0) {
      process.exit(code);
    }
    return;
  }
  // A card's own scripts run in its preview: before his keys and plugins are loaded.
  if (rawArgs[0] === "visual") {
    process.exit(await runCommander(buildVisualCommand, rawArgs.slice(1)));
  }
  // The keys the sign-in command made, over the environment's copies: a newer sign-in is never shadowed by an older one.
  loadSignInKeys();
  registerPluginHostReader(pluginHostReader);
  registerPluginCardSubmitter(pluginCardSubmitter);
  // On Windows no command is the host itself: Life.app's Swift supervisor has no Windows twin, so `life.exe` is it.
  const userArgs = hostPlatform.defaultArgs(rawArgs);
  // Owner-installed local plugins (`$LIFE_STATE_DIR/plugins/`): errors are logged and skipped, never fatal.
  const pluginCaps = pluginCapabilitiesForCli(userArgs);
  if (pluginCaps !== null) {
    await loadPlugins(
      pluginCaps === true ? undefined : { capabilities: pluginCaps }
    );
  }

  const crashed = async (e: unknown): Promise<never> => {
    if (e instanceof OwnerWriteRefusedError) {
      process.stderr.write(`${e.message}\n`);
      closePlugins();
      process.exit(2);
    }
    if (e instanceof CommanderError) {
      closePlugins();
      process.exit(e.exitCode === 0 ? 0 : 2);
    }
    process.stderr.write(
      `${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`
    );
    log("run.error", {
      command: userArgs[0],
      ...errorOf(e),
      step: "crash",
    });
    await drainReporting();
    closePlugins();
    process.exit(1);
  };
  const onCrash = (e: unknown): void => {
    void crashed(e);
  };
  process.on("uncaughtException", onCrash).on("unhandledRejection", onCrash);
  tendHeap(userArgs[0], (fields) => log("perf.heap", fields));

  try {
    prepareVoiceSecrets();
    const code = await runCli(userArgs, extra);
    await drainReporting();
    closePlugins();
    process.exit(code);
  } catch (error) {
    await crashed(error);
  }
}
