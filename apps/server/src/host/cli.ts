import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@modelcontextprotocol/server";
import { Command, CommanderError } from "commander";
import { daysBefore } from "../core/clock";
import { ROLE_ASKERS } from "../core/life-names";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { off } from "../core/outputs";
import { WINDOWS } from "../core/platform";
import { loadSignInKeys, writeSecret } from "../core/secret";
import { settings } from "../core/settings";
import { OWNER_WRITES } from "../core/write-allowlists";
import { PollParams } from "../events/events";
import { collectHistorical } from "../memory/historical-collection";
import { integrity, loadTruth } from "../memory/identity/read-truth";
import {
  dryImportFolder,
  exportSourceOf,
  importFolder,
  isMemoryImport,
  keepExport,
  NOT_AN_EXPORT,
} from "../memory/intake/imports";
import { reindex } from "../memory/search/index-writer";
import { dayNow, dayRange } from "../memory/time/zone-store";
import { DAYS } from "../memory/units/gather";
import { entryLine } from "../records/ledger-entry";
import { checks } from "../todo-list/backend";
import type { SettingChange } from "../wire/settings/setting-definitions";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./acts/change-directory-entry";
import { AskedChange, changeAskedTodoItem } from "./acts/change-todo-item";
import {
  backup,
  cloudFoldersOf,
  isBackupReady,
  startBackup,
} from "./backups/backup";
import { stage } from "./backups/export";
import { restore } from "./backups/restore";
import { timings } from "./cards/asks";
import { buildChatMarksCommand } from "./commands/chat-marks-command";
import { buildChatSyncCommand } from "./commands/chat-sync-command";
import type { ExitSlot } from "./commands/cli-output";
import {
  addSub,
  applyExitOverride,
  refusingCommand,
  setExit,
} from "./commands/cli-output";
import {
  addPairedAppsSubcommands,
  buildAgentsCommand,
  buildSendGuardCommand,
} from "./commands/grants-command";
import { buildInstructionsCommand } from "./commands/instructions-command";
import { buildMemoryCommand, runLockedStep } from "./commands/memory-command";
import { buildSettingsCommand } from "./commands/settings-command";
import {
  connectorOrigin,
  phonePairProblemOf,
} from "./connector/connector-http";
import { waitForEvents } from "./connector/event-poll";
import { buildDesignCommand } from "./design/design-catalog-store";
import { gateway } from "./gateway";
import { macLinkAddress } from "./http/mac-link";
import { pair } from "./http/oauth";
import { connect } from "./http/tailscale";
import { askDesk } from "./http/tools/agent-tools";
import { buildWebAddressCommand } from "./http/web-address";
import { buildBridgeCommand } from "./messaging/bridges";
import { buildSignInCommand } from "./messaging/sign-in";
import { duration } from "./outputs/report";
import { spendGuard } from "./outputs/spending";
import { buildArchiveCommand } from "./processes/archive";
import { buildVoiceCommand, pairLinkOf, pairTokenOf } from "./processes/voice";
import { changeSetting } from "./settings/settings-gate";
import { buildComputerCommand } from "./setup/computer";
import {
  applyGoogleConnectDefaults,
  connectGoogle,
} from "./setup/connect-google";
import {
  ENGINE_CHOICES,
  engineChangesOf,
  init,
  initialChangesOf,
  isSetUp,
  normalizePhone,
} from "./setup/init";
import { buildImessageAutomationCommand } from "./setup/mac-access";
import { setupLanguages } from "./setup/setup-languages";
import { appAnswer } from "./status/app-answer";
import { lifeStatus } from "./status/life";
import { watch, watcherStatus } from "./watcher/watch";
import { superviseCommand } from "./windows/supervise";

class OwnerWriteRefusedError extends Error {
  constructor() {
    super("refused: Life's own agents never write as him");
  }
}

/** `change-todo-item` needs the to-do list: off, it says so and does nothing. */
const isTodoListOff = () => {
  const why = off("todoList");
  if (why) {
    console.error(why);
  }
  return Boolean(why);
};

/** Whether `bun life <command> <verb>` writes as him (`OWNER_WRITES`). Pure. */
export const isOwnerWriteOf = (command: string, verb?: string) => {
  const writes = OWNER_WRITES[command];
  return writes === true || Boolean(verb && writes?.includes(verb));
};

/**
 * Pre-parse owner-write check over raw user args: checks the first two non-dash tokens so desk agents are refused
 * before argument parsing or validation (even with `--` or flags before the command/verb). Pure.
 */
export function isPreParseOwnerWrite(args: readonly string[]) {
  const [command, verb] = args.filter((a) => !a.startsWith("-"));
  return Boolean(command && isOwnerWriteOf(command, verb));
}

/** Setup's answer, through the gate: his tap in setup is his "Are you sure?". */
const changeBySetup = (changes: SettingChange[], allowedBy: string) =>
  changeSetting(changes, allowedBy, "setup", { by: "tap" });

const collect = (value: string, prev: string[]) => [...prev, value];

function buildBackupCommand(slot: ExitSlot): Command {
  const cmd = new Command("backup");
  addSub(cmd, "run", slot, () => backup(), {
    cmd: { hidden: true, isDefault: true },
  });
  addSub(cmd, "start <folder>", slot, (folder: string) =>
    refusingCommand(() => {
      console.log(startBackup(folder));
      return 0;
    })
  );
  addSub(cmd, "folders", slot, () => {
    console.log(JSON.stringify(cloudFoldersOf()));
    return 0;
  });
  addSub(cmd, "check", slot, async () => {
    console.log(JSON.stringify({ ready: await isBackupReady() }));
    return 0;
  });
  return cmd;
}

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
      } catch (e) {
        sub.outputHelp({ error: true });
        console.error((e as Error).message);
        return 2;
      }
      try {
        console.log(JSON.stringify(await waitForEvents(poll)));
        return 0;
      } catch (e) {
        if (e instanceof ProtocolError) {
          console.error(e.message);
          return 2;
        }
        throw e;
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
      if (agent && ROLE_ASKERS.includes(agent)) {
        console.error(
          `bun life pair [--link] [<agent>]: ${ROLE_ASKERS.join(", ")} are roles, not agents`
        );
        return 2;
      }
      if (agent && opts.link) {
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
      const mac = WINDOWS ? undefined : await macLinkAddress();
      const problem = phonePairProblemOf(origin, {
        hasMacLink: mac !== undefined,
        windows: WINDOWS,
      });
      if (problem) {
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

/** Command builders mounted onto the root `life` CLI from a higher layer (the desk: `desk/life-entry.ts`). */
export type ExtraCommandBuilder = (slot: ExitSlot) => Command;

/**
 * Builds the root `life` Commander tree: zero options on the root or any command with subcommands, `exitOverride()` on
 * every command, and an authoritative `preAction` hook enforcing `OWNER_WRITES` under `LIFE_DESK_AGENT`.
 */
export function buildProgram(
  extra: readonly ExtraCommandBuilder[] = [],
  slot: ExitSlot = { code: 0 }
): Command {
  const program = new Command("life");
  program.hook("preAction", (_thisCommand, actionCommand) => {
    if (!process.env.LIFE_DESK_AGENT) {
      return;
    }
    const chain: string[] = [];
    for (
      let cur: Command | null = actionCommand;
      cur?.parent;
      cur = cur.parent
    ) {
      chain.unshift(cur.name());
    }
    if (isOwnerWriteOf(chain[0] ?? "", chain[1])) {
      throw new OwnerWriteRefusedError();
    }
  });

  for (const builder of [
    buildAgentsCommand,
    buildArchiveCommand,
    buildBackupCommand,
    buildBridgeCommand,
    buildChatMarksCommand,
    buildChatSyncCommand,
    buildComputerCommand,
    buildDesignCommand,
    buildEventsCommand,
    buildImessageAutomationCommand,
    buildInstructionsCommand,
    buildMemoryCommand,
    buildPairCommand,
    buildSendGuardCommand,
    buildSettingsCommand,
    buildSignInCommand,
    buildVoiceCommand,
    buildWebAddressCommand,
    ...extra,
  ]) {
    program.addCommand(builder(slot));
  }

  addSub(program, "ai <choice>", slot, async (arg: string) => {
    const choice = ENGINE_CHOICES.find((c) => c === arg);
    if (!choice) {
      console.error(`usage: bun life ai <${ENGINE_CHOICES.join("|")}>`);
      return 2;
    }
    await changeBySetup(
      engineChangesOf(choice, settings()),
      `setup: AI ${choice}`
    );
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
      const answer = await askDesk(
        { words, ...(opts.matter && { matter: opts.matter }) },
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
      } catch (e) {
        console.error(
          `usage: bun life change-directory-entry '<json>'\n${(e as Error).message}`
        );
        return 2;
      }
      try {
        console.log(await changeDirectoryEntry(change));
        return 0;
      } catch (e) {
        console.error((e as Error).message);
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
      } catch (e) {
        console.error(
          `usage: bun life change-todo-item '<json>' | --check\n${(e as Error).message}`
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
    } catch (e) {
      console.error((e as Error).message);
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

  addSub(program, "gateway", slot, () => gateway());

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
          `Life: ${r.files} files imported, checked and counted.${r.kept ? ` The archive at ${r.kept} was kept as it was.` : ""} Give by hand: ${Object.values(r.leftOut).flat().join("; ")}`
        );
        return 0;
      }
      const source = exportSourceOf(dir);
      if (!source) {
        console.error(NOT_AN_EXPORT);
        return 2;
      }
      if (opts.dry) {
        return dryImportFolder(dir, source);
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
      return runLockedStep(async () => {
        const result = await importFolder(dir, source, spendGuard);
        if (
          result.failed > 0 ||
          ("unjudged" in result && result.unjudged > 0)
        ) {
          return result;
        }
        const cutoff = daysBefore(dayNow(), DAYS);
        if (result.units?.from && daysBefore(result.units.from, 1) <= cutoff) {
          const collection = await collectHistorical({
            from: daysBefore(result.units.from, 1),
            to: [daysBefore(result.units.to ?? cutoff, -1), cutoff].sort()[0],
          });
          return { ...result, collection, failed: collection.failed };
        }
        await reindex();
        return result;
      });
    },
    { options: ["--dry"] }
  );

  program
    .command("init")
    .option("--name <name>")
    .option("--engine <engine>")
    .option("--language <language>")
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
          phone: string[];
        }) => {
          const choice = ENGINE_CHOICES.find((c) => c === v.engine);
          if (!(v.name && choice)) {
            console.error(
              `usage: bun life init --name <name> --engine ${ENGINE_CHOICES.join("|")} [--language English] [--email a]… [--phone +33…]…`
            );
            return 2;
          }
          const before = settings();
          const phones = v.phone.map((raw) => {
            const normalized = normalizePhone(raw);
            if (!normalized) {
              throw new Error(
                `invalid phone "${raw}": use international format, like +33612345678`
              );
            }
            return normalized;
          });
          await init({ email: v.email, name: v.name, phone: phones });
          await changeBySetup(
            initialChangesOf(choice, before, v.language),
            `setup: AI ${choice}`
          );
          console.log("Life: data ready");
          return 0;
        }
      )
    );

  addSub(program, "setup-languages [json]", slot, (raw = "") =>
    refusingCommand(() => setupLanguages(raw))
  );

  addSub(program, "status", slot, async () => {
    try {
      console.log(JSON.stringify(await lifeStatus(), null, 1));
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
  });

  addSub(program, "supervise", slot, () => superviseCommand());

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

  const watchCmd = program.command("watch");
  addSub(watchCmd, "run", slot, () => watch(), {
    cmd: { hidden: true, isDefault: true },
  });
  addSub(watchCmd, "status", slot, () => watcherStatus());

  return applyExitOverride(program);
}

/**
 * Runs the `life` CLI against user `args` (excluding `node`/`script`), enforcing `OWNER_WRITES` pre-parse and via
 * `preAction`, and returning the process exit code without calling `process.exit`.
 */
export async function runCli(
  userArgs: readonly string[],
  extra: readonly ExtraCommandBuilder[] = []
): Promise<number> {
  // Pre-parse refusal: desk agents are refused before parsing or running any owner-write command.
  if (process.env.LIFE_DESK_AGENT && isPreParseOwnerWrite(userArgs)) {
    console.error("refused: Life's own agents never write as him");
    return 2;
  }

  const slot: ExitSlot = { code: 0 };
  const program = buildProgram(extra, slot);

  try {
    await program.parseAsync([...userArgs], { from: "user" });
    return slot.code;
  } catch (e) {
    if (e instanceof OwnerWriteRefusedError) {
      console.error(e.message);
      return 2;
    }
    if (e instanceof CommanderError) {
      if (e.exitCode === 0) {
        return 0;
      }
      if (e.code === "commander.unknownCommand") {
        program.outputHelp({ error: true });
      }
      return 2;
    }
    throw e;
  }
}

/**
 * Runs the `life` CLI: host's commands and `extra` from the layer above (the desk's, `desk/life-entry.ts`, the one
 * entry: host never imports the desk).
 */
export async function main(extra: readonly ExtraCommandBuilder[] = []) {
  // The keys the sign-in command made, over the environment's copies: a newer sign-in is never shadowed by an older one.
  loadSignInKeys();
  const rawArgs = process.argv.slice(2);
  // On Windows no command is the host itself: Life.app's Swift supervisor has no Windows twin, so `life.exe` is it.
  const userArgs = rawArgs.length === 0 && WINDOWS ? ["supervise"] : rawArgs;

  const crashed = (e: unknown) => {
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
    process.exit(1);
  };
  process.on("uncaughtException", crashed);
  process.on("unhandledRejection", crashed);

  try {
    process.exit(await runCli(userArgs, extra));
  } catch (e) {
    crashed(e);
  }
}
