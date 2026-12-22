import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { ProtocolError } from "@modelcontextprotocol/server";
import { Command, CommanderError } from "commander";

import { drainReporting } from "../core/developer-reporting";
import { ENGINE_CHOICES } from "../core/engine";
import { ROLE_ASKERS } from "../core/life-names";
import { log, tendHeap } from "../core/log";
import { errorOf } from "../core/log-line";
import { off } from "../core/outputs";
import { loadSignInKeys, writeSecret } from "../core/secret";
import { settings } from "../core/settings";
import { OWNER_WRITES, UNDER_AGENT_ENV } from "../core/write-allowlists";
import { PollParams } from "../events/events";
import { integrity, loadTruth } from "../memory/identity/read-truth";
import {
  dryImportFolder,
  exportSourceOf,
  isMemoryImport,
  keepExport,
  NOT_AN_EXPORT,
} from "../memory/intake/imports";
import { dayRange } from "../memory/time/zone-store";
import { entryLine } from "../records/ledger-entry";
import { checks } from "../todo-list/backend";
import type { SettingChange } from "../wire/settings/setting-definitions";
import { timings } from "./acts/asks";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./acts/change-directory-entry";
import { AskedChange, changeAskedTodoItem } from "./acts/change-todo-item";
import { stage } from "./backups/export";
import { importData } from "./backups/import-data";
import { restore } from "./backups/restore";
import { buildArchiveCommand } from "./commands/archive-command";
import { buildBackupCommand } from "./commands/backup-command";
import { buildBridgeCommand } from "./commands/bridge-command";
import { buildCallSoundCommand } from "./commands/call-sound-command";
import { buildChatMarksCommand } from "./commands/chat-marks-command";
import { buildChatSyncCommand } from "./commands/chat-sync-command";
import type { ExitSlot } from "./commands/cli-output";
import {
  addSub,
  refusingCommand,
  runCommander,
  setExit,
} from "./commands/cli-output";
import { buildComputerCommand } from "./commands/computer-command";
import { buildDesignCommand } from "./commands/design-command";
import {
  addPairedAppsSubcommands,
  buildAgentsCommand,
} from "./commands/grants-command";
import { buildImessageAutomationCommand } from "./commands/imessage-automation-command";
import { buildInstructionsCommand } from "./commands/instructions-command";
import { buildMemoryCommand, runLockedStep } from "./commands/memory-command";
import { buildSettingsCommand } from "./commands/settings-command";
import { buildSignInCommand } from "./commands/sign-in-command";
import { buildVoiceCommand, voiceCommand } from "./commands/voice-command";
import { buildWatchCommand } from "./commands/watch-command";
import { buildWebAddressCommand } from "./commands/web-address-command";
import {
  connectorOrigin,
  phonePairProblemOf,
} from "./connector/connector-http";
import { gateway } from "./gateway";
import { waitForEvents } from "./http/event-poll";
import { macLinkAddress } from "./http/mac-link";
import { pair } from "./http/oauth";
import { connect } from "./http/tailscale";
import { askLifeMainSession } from "./http/tools/agent-tools";
import { duration } from "./outputs/report";
import { hostPlatform } from "./platform/host-platform";
import {
  mintVoiceSecrets,
  pairLinkOf,
  pairTokenOf,
  prepareVoiceSecrets,
} from "./processes/voice";
import { changeSetting } from "./settings/settings-gate";
import {
  applyGoogleConnectDefaults,
  connectGoogle,
} from "./setup/connect-google";
import {
  engineChangesOf,
  init,
  initialChangesOf,
  isSetUp,
  normalizePhone,
} from "./setup/init";
import { setupLanguages } from "./setup/setup-languages";
import { appAnswer } from "./status/app-answer";
import { lifeStatus } from "./status/life";
import { isBeforeWriteBoundary } from "./updates/recovery-handshake";
import { runStartupAdmission } from "./updates/startup-admission";
import { superviseCommand } from "./windows/supervise";

class OwnerWriteRefusedError extends Error {
  constructor() {
    super("refused: Life's own agents never write as him");
  }
}

/** `change-todo-item` needs the to-do list: off, it says so and does nothing. */
const isTodoListOff = (): boolean => {
  const why = off("todoList");
  if (typeof why === "string" && why.length > 0) {
    console.error(why);
  }
  return Boolean(why);
};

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
  return Boolean(command && isOwnerWriteOf(command, verb));
}

/** Setup's answer, through the gate: his tap in setup is his "Are you sure?". */
const changeBySetup = (
  changes: SettingChange[],
  choice: (typeof ENGINE_CHOICES)[number]
) =>
  changeSetting(changes, `setup: AI ${choice}`, "setup", { by: "tap" }, choice);

const collect = (value: string, prev: string[]): string[] => [...prev, value];

function buildEventsCommand(slot: ExitSlot): Command {
  const cmd = new Command("events");
  addSub(
    cmd,
    "wait <event> [args]",
    slot,
    async (
      name: string,
      args: string | undefined,
      opts: { cursor?: string },
      sub: Command
    ) => {
      let poll: Parameters<typeof waitForEvents>[0];
      try {
        poll = PollParams.parse({
          arguments: JSON.parse(args ?? "{}"),
          cursor: opts.cursor ?? null,
          name,
        });
      } catch (error) {
        sub.outputHelp({ error: true });
        console.error((error as Error).message);
        return 2;
      }
      try {
        console.log(JSON.stringify(await waitForEvents(poll)));
        return 0;
      } catch (error) {
        if (error instanceof ProtocolError) {
          console.error(error.message);
          return 2;
        }
        throw error;
      }
    },
    { options: ["--cursor <cursor>"] }
  );
  return cmd;
}

function buildPairCommand(slot: ExitSlot): Command {
  const cmd = new Command("pair");
  addSub(
    cmd,
    "code [agent]",
    slot,
    async (agent: string | undefined, opts: { link?: boolean }) => {
      if (
        typeof agent === "string" &&
        agent.length > 0 &&
        ROLE_ASKERS.includes(agent)
      ) {
        console.error(
          `bun life pair [--link] [<agent>]: ${ROLE_ASKERS.join(", ")} are roles, not agents`
        );
        return 2;
      }
      if (typeof agent === "string" && agent.length > 0 && opts.link) {
        console.error(
          `bun life pair: --link makes a phone link, and a phone link pairs no agent (${agent}); pair the phone alone, then the agent by its code`
        );
        return 2;
      }
      if (!opts.link) {
        console.log(pair(agent));
        return 0;
      }
      const origin = connectorOrigin();
      const mac = origin
        ? await hostPlatform.pairAddress(macLinkAddress)
        : undefined;
      const problem = phonePairProblemOf(origin, {
        hasMacLink: mac !== undefined,
        windows: hostPlatform.windows,
      });
      if (typeof problem === "string" && problem.length > 0) {
        console.error(problem);
        return 2;
      }
      const phoneProof = randomBytes(32).toString("base64url");
      const code = pair(undefined, undefined, phoneProof);
      console.log(
        pairLinkOf(origin as string, code, pairTokenOf(), mac, phoneProof)
      );
      return 0;
    },
    { cmd: { hidden: true, isDefault: true }, options: ["--link"] }
  );
  return addPairedAppsSubcommands(cmd, slot);
}

/** What leads an update to its write boundary, or answers while it does. Anything else could convert data too early. */
const BEFORE_WRITE_BOUNDARY = new Set([
  "admit",
  "agent-service migrate",
  "app",
  "gateway",
  "supervise",
]);

class UpdateStartingError extends Error {
  constructor() {
    super("refused: an update is starting, try again in a minute");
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
  slot: ExitSlot = { code: 0 }
): Command {
  const program = new Command("life");
  program.hook("preAction", (_thisCommand, actionCommand) => {
    const chain: string[] = [];
    for (
      let cur: Command | null = actionCommand;
      cur?.parent;
      cur = cur.parent
    ) {
      chain.unshift(cur.name());
    }
    if (
      process.env[UNDER_AGENT_ENV] &&
      isOwnerWriteOf(chain[0] ?? "", chain[1])
    ) {
      throw new OwnerWriteRefusedError();
    }
    if (
      !BEFORE_WRITE_BOUNDARY.has(chain.join(" ")) &&
      isBeforeWriteBoundary()
    ) {
      throw new UpdateStartingError();
    }
  });

  for (const builder of [
    buildAgentsCommand,
    buildArchiveCommand,
    buildBackupCommand,
    buildBridgeCommand,
    buildCallSoundCommand,
    buildChatMarksCommand,
    buildChatSyncCommand,
    buildComputerCommand,
    buildDesignCommand,
    buildEventsCommand,
    buildImessageAutomationCommand,
    buildInstructionsCommand,
    buildMemoryCommand,
    buildPairCommand,
    buildSettingsCommand,
    buildSignInCommand,
    buildVoiceCommand,
    buildWebAddressCommand,
    ...extra,
  ]) {
    program.addCommand(builder(slot));
  }

  addSub(
    program,
    "admit",
    slot,
    () =>
      refusingCommand(async () => {
        const result = await runStartupAdmission();
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return 0;
      }),
    { cmd: { hidden: true } }
  );

  addSub(program, "ai <choice>", slot, async (arg: string) => {
    const choice = ENGINE_CHOICES.find((c) => c === arg);
    if (!choice) {
      console.error(`usage: bun life ai <${ENGINE_CHOICES.join("|")}>`);
      return 2;
    }
    await changeBySetup(engineChangesOf(choice, settings()), choice);
    console.log(`ai: ${choice}`);
    return 0;
  });

  addSub(program, "app", slot, () => {
    console.log(JSON.stringify(appAnswer()));
    return 0;
  });

  addSub(
    program,
    "ask <words...>",
    slot,
    async (parts: string[], opts: { matter?: string }) => {
      const words = parts.join(" ").trim();
      if (!words) {
        console.error("usage: bun life ask '<his words>' [--matter <id>]");
        return 2;
      }
      const answer = await askLifeMainSession(
        {
          words,
          ...(typeof opts.matter === "string" &&
            opts.matter.length > 0 && { matter: opts.matter }),
        },
        (line) => console.log(JSON.stringify(line))
      );
      console.log(JSON.stringify(answer));
      return "kind" in answer && answer.kind === "reply" ? 0 : 1;
    },
    { options: ["--matter <id>"] }
  );

  addSub(
    program,
    "asks",
    slot,
    (opts: { from?: string; to?: string }) => {
      const { from, to } = dayRange(opts.from, opts.to);
      for (const { id, via, instants, quote } of timings(from, to)) {
        const [[, spoke] = [], ...rest] = instants;
        let prev = spoke ?? "";
        const hops = rest.flatMap(([what, at]) => {
          const hop = at
            ? [`${what} +${duration(Date.parse(at) - Date.parse(prev))}`]
            : [];
          prev = at ?? prev;
          return hop;
        });
        console.log(
          [
            spoke?.replace("T", " ").slice(0, 19),
            id,
            via,
            ...hops,
            JSON.stringify(quote.slice(0, 60)),
          ].join("  ")
        );
      }
      return 0;
    },
    { options: ["--from <day>", "--to <day>"] }
  );

  addSub(
    program,
    "change-directory-entry <json>",
    slot,
    async (raw: string) => {
      let change: DirectoryEntryChange;
      try {
        change = DirectoryEntryChange.parse(JSON.parse(raw));
      } catch (error) {
        console.error(
          `usage: bun life change-directory-entry '<json>'\n${(error as Error).message}`
        );
        return 2;
      }
      try {
        console.log(await changeDirectoryEntry(change));
        return 0;
      } catch (error) {
        console.error((error as Error).message);
        return 1;
      }
    }
  );

  addSub(
    program,
    "change-todo-item [json]",
    slot,
    async (raw: string | undefined, opts: { check?: boolean }) => {
      if (isTodoListOff()) {
        return 2;
      }
      if (opts.check) {
        const problems = await checks();
        console.log(problems.join("\n") || "ready");
        return problems.length > 0 ? 1 : 0;
      }
      let asked: AskedChange;
      try {
        asked = AskedChange.parse(JSON.parse(raw ?? ""));
      } catch (error) {
        console.error(
          `usage: bun life change-todo-item '<json>' | --check\n${(error as Error).message}`
        );
        return 2;
      }
      const done = await changeAskedTodoItem(asked, "session");
      console.log(`${done.id} ${done.result}: ${entryLine(done)}`);
      return done.result === "failed" ? 1 : 0;
    },
    { options: ["--check"] }
  );

  addSub(
    program,
    "connect",
    slot,
    async (opts: { public?: boolean }) => {
      const origin = await connect(Boolean(opts.public));
      console.log(`Life: ${origin}/mcp`);
      return 0;
    },
    { options: ["--public"] }
  );

  addSub(program, "connect-google <address>", slot, async (address: string) => {
    try {
      await connectGoogle(address);
      await applyGoogleConnectDefaults(address);
      console.log(`Google: ${address} is signed in.`);
      return 0;
    } catch (error) {
      console.error((error as Error).message);
      return 1;
    }
  });

  addSub(program, "export <dir>", slot, async (dir: string) => {
    const m = await stage(dir);
    const bytes = m.files.reduce((n, f) => n + f.size, 0);
    console.log(
      `${dir}: ${m.files.length} files, ${(bytes / 1e9).toFixed(1)} GB. Not in it, give them by hand: ${[...m.leftOut.env, "Life's Keychain items"].join(", ")}`
    );
    if (m.projectFilesLeftOut.length > 0) {
      console.log(
        `Projects' files left out (not copyable): ${m.projectFilesLeftOut.join(", ")}`
      );
    }
    return 0;
  });

  addSub(program, "gateway", slot, async () => {
    await gateway((event) =>
      console.log(
        `${event.at} ${event.kind === "actions" ? `actions: ${event.state}` : "new code or sources: restarting"}`
      )
    );
    return 0;
  });

  addSub(program, "gog-keyring", slot, () => {
    const password = process.env.GOG_KEYRING_PASSWORD?.trim();
    if (!password) {
      console.log("nothing to keep (GOG_KEYRING_PASSWORD is not set)");
      return 1;
    }
    writeSecret("gogKeyring", password);
    console.log("kept");
    return 0;
  });

  addSub(
    program,
    "import <folder>",
    slot,
    async (dir: string, opts: { dry?: boolean }) => {
      if (existsSync(join(dir, "manifest.json"))) {
        if (opts.dry) {
          console.error(
            "--dry counts an assistant export; a Life export is checked as it is imported"
          );
          return 2;
        }
        const r = await restore(dir);
        console.log(
          `Life: ${r.files} files imported, checked and counted.${typeof r.kept === "string" && r.kept.length > 0 ? ` The archive at ${r.kept} was kept as it was.` : ""}${r.notRestored ? ` Never restored: ${r.notRestored.files} files of ${r.notRestored.folder} (the embedded T3 server's folder).` : ""} Give by hand: ${Object.values(r.leftOut).flat().join("; ")}`
        );
        return 0;
      }
      const source = exportSourceOf(dir);
      if (!source) {
        console.error(NOT_AN_EXPORT);
        return 2;
      }
      if (opts.dry) {
        return await dryImportFolder(dir, source);
      }
      if (!isSetUp()) {
        console.error(
          "Start Life first (or import a Life export): an export of his goes into a set-up Life"
        );
        return 2;
      }
      if (!isMemoryImport(source)) {
        return (await keepExport(dir, source)).isRefused ? 2 : 0;
      }
      return await runLockedStep(() => importData(dir, source));
    },
    { options: ["--dry"] }
  );

  program
    .command("init")
    .option("--name <name>")
    .option("--engine <engine>")
    .option("--language <language>")
    .option("--never-sleep <bool>")
    .option("--email <email>", "", collect, [])
    .option("--phone <phone>", "", collect, [])
    .action(
      setExit(
        slot,
        async (v: {
          email: string[];
          engine?: string;
          language?: string;
          name?: string;
          neverSleep?: string;
          phone: string[];
        }) => {
          const choice = ENGINE_CHOICES.find((c) => c === v.engine);
          const validNeverSleep =
            v.neverSleep === undefined ||
            v.neverSleep === "true" ||
            v.neverSleep === "false";
          if (
            !(
              typeof v.name === "string" &&
              v.name.length > 0 &&
              choice &&
              validNeverSleep
            )
          ) {
            console.error(
              `usage: bun life init --name <name> --engine ${ENGINE_CHOICES.join("|")} [--language English] [--never-sleep true|false] [--email a]… [--phone +33…]…`
            );
            return 2;
          }
          const before = settings();
          const phones = v.phone.map((raw) => {
            const normalized = normalizePhone(raw);
            if (!(typeof normalized === "string" && normalized.length > 0)) {
              throw new Error(
                `invalid phone "${raw}": use international format, like +33612345678`
              );
            }
            return normalized;
          });
          const neverSleep =
            v.neverSleep === undefined ? undefined : v.neverSleep === "true";
          await init({ email: v.email, name: v.name, phone: phones });
          await changeBySetup(
            initialChangesOf(choice, before, v.language, neverSleep, {
              capableLocalVoice:
                !hostPlatform.speech && hostPlatform.isCapableHere(),
            }),
            choice
          );
          console.log("Life: data ready");
          return 0;
        }
      )
    );

  addSub(program, "install-speech <model>", slot, (model: string) =>
    refusingCommand(async () => {
      const { speech } = hostPlatform;
      if (!speech) {
        throw new Error("This computer has no local speech model to install.");
      }
      const isRecognition = model === "recognition";
      if (settings().voice?.transcriber !== (isRecognition ? "mai" : "local")) {
        throw new Error(
          `Choose ${isRecognition ? "cloud" : "local"} transcription first.`
        );
      }
      await speech.install(model, (step) => {
        process.stdout.write(`${step}\n`);
      });
      return 0;
    })
  );
  addSub(
    program,
    "setup-languages [json] [mode]",
    slot,
    (raw = "", displayedMode = "") =>
      refusingCommand(() =>
        setupLanguages(raw, displayedMode, () => {
          if (hostPlatform.keepsVoice === "supervisor") {
            // The supervisor applies only the new choice after the write.
            mintVoiceSecrets();
            return Promise.resolve(0);
          }
          return voiceCommand(["start"]);
        })
      )
  );

  addSub(program, "status", slot, async () => {
    try {
      console.log(JSON.stringify(await lifeStatus(), null, 1));
      return 0;
    } catch (error) {
      console.error((error as Error).message);
      return 1;
    }
  });

  addSub(program, "supervise", slot, async () => {
    const result = await hostPlatform.supervise(superviseCommand);
    if (result === 2) {
      console.error(
        "supervise is the Windows supervisor's: Life.app is the Mac's"
      );
    }
    return result;
  });

  addSub(program, "validate", slot, async () => {
    const issues = integrity(await loadTruth());
    for (const issue of issues) {
      console.error(`✗ ${issue}`);
    }
    if (issues.length === 0) {
      console.log("✓ truth is consistent");
    }
    return issues.length === 0 ? 0 : 1;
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
  extra: readonly ExtraCommandBuilder[] = []
): Promise<number> {
  // Pre-parse refusal: registered agents are refused before parsing or running any owner-write command.
  if (process.env[UNDER_AGENT_ENV] && isPreParseOwnerWrite(userArgs)) {
    console.error("refused: Life's own agents never write as him");
    return 2;
  }

  try {
    return await runCommander(
      (slot) => buildProgram(extra, slot),
      [...userArgs]
    );
  } catch (error) {
    if (
      error instanceof OwnerWriteRefusedError ||
      error instanceof UpdateStartingError
    ) {
      console.error(error.message);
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
  // The keys the sign-in command made, over the environment's copies: a newer sign-in is never shadowed by an older one.
  loadSignInKeys();
  // On Windows no command is the host itself: Life.app's Swift supervisor has no Windows twin, so `life.exe` is it.
  const userArgs = hostPlatform.defaultArgs(process.argv.slice(2));

  const crashed = async (e: unknown): Promise<never> => {
    if (e instanceof OwnerWriteRefusedError) {
      console.error(e.message);
      process.exit(2);
    }
    if (e instanceof CommanderError) {
      process.exit(e.exitCode === 0 ? 0 : 2);
    }
    console.error(e);
    log("run.error", {
      command: userArgs[0],
      ...errorOf(e),
      step: "crash",
    });
    await drainReporting();
    process.exit(1);
  };
  process.on("uncaughtException", crashed).on("unhandledRejection", crashed);
  tendHeap(userArgs[0]);

  try {
    prepareVoiceSecrets();
    const code = await runCli(userArgs, extra);
    await drainReporting();
    process.exit(code);
  } catch (error) {
    await crashed(error);
  }
}
