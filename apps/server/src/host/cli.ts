import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProtocolError } from "@modelcontextprotocol/server";
import { Command, CommanderError } from "commander";
import { daysBefore } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { OWNER_WRITES, ROLE_ASKERS } from "../core/names";
import { off } from "../core/outputs";
import { IS_COMPILED_HELPER } from "../core/paths";
import { WINDOWS } from "../core/platform";
import { loadSignInKeys, writeSecret } from "../core/secret";
import type { SettingChange } from "../core/setting-definitions";
import { settings } from "../core/settings";
import { PollParams } from "../events/events";
import { DAYS } from "../memory/gather";
import { collectHistorical } from "../memory/historical-collection";
import {
  dryImportFolder,
  exportSourceOf,
  importFolder,
  isMemoryImport,
  keepExport,
  NOT_AN_EXPORT,
} from "../memory/imports";
import { reindex } from "../memory/index-writer";
import { integrity, loadTruth } from "../memory/read-truth";
import { dayNow, dayRange } from "../memory/zones";
import { entryLine } from "../records/ledger-entry";
import { checks } from "../todo-list/backend";
import { appAnswer } from "./app-answer";
import { buildArchiveCommand } from "./archive";
import { timings } from "./asks";
import { backup, cloudFoldersOf, startBackup } from "./backup";
import { buildBridgeCommand } from "./bridges";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./change-directory-entry";
import { AskedChange, changeAskedTodoItem } from "./change-todo-item";
import { buildChatMarksCommand } from "./chat-marks-command";
import { buildChatSyncCommand } from "./chat-sync-command";
import {
  applyExitOverride,
  type ExitSlot,
  refusingCommand,
  setExit,
} from "./cli-output";
import { buildComputerCommand } from "./computer";
import { applyGoogleConnectDefaults, connectGoogle } from "./connect-google";
import { connectorOrigin, phonePairProblemOf } from "./connector-http";
import { buildDesignCommand } from "./design-catalog-store";
import { waitForEvents } from "./event-poll";
import { stage } from "./export";
import { gateway } from "./gateway";
import {
  addPairedAppsSubcommands,
  buildAgentsCommand,
  buildSendGuardCommand,
} from "./grants-command";
import { macLinkAddress } from "./http/mac-link";
import { pair } from "./http/oauth";
import { connect } from "./http/tailscale";
import { askDesk } from "./http/tools/agent-tools";
import { buildWebAddressCommand } from "./http/web-address";
import {
  ENGINE_CHOICES,
  engineChangesOf,
  init,
  initialChangesOf,
  isSetUp,
  normalizePhone,
} from "./init";
import { buildInstructionsCommand } from "./instructions-command";
import { buildImessageAutomationCommand } from "./mac-access";
import { buildMemoryCommand, runLockedStep } from "./memory-command";
import { migrateSettingsFile, runReleaseMigrations } from "./migrate";
import { duration } from "./report";
import { restore } from "./restore";
import { buildSettingsCommand } from "./settings-command";
import { changeSetting } from "./settings-gate";
import { setupLanguages } from "./setup-languages";
import { buildSignInCommand } from "./sign-in";
import { lifeStatus } from "./status/life";
import { buildVoiceCommand, pairLinkOf, pairTokenOf } from "./voice";
import { watch, watcherStatus } from "./watch";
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
  const cmd = new Command("backup").description(
    "Run, start, or list cloud folders for restic backups"
  );
  cmd
    .command("run", { hidden: true, isDefault: true })
    .description("Run the daily backup")
    .action(setExit(slot, () => backup()));
  cmd
    .command("start")
    .description("Initialize a backup repository in <folder>")
    .argument("<folder>", "backup folder path")
    .action(
      setExit(slot, (folder: string) =>
        refusingCommand(() => {
          console.log(startBackup(folder));
          return 0;
        })
      )
    );
  cmd
    .command("folders")
    .description("Print offered cloud folders as JSON")
    .action(
      setExit(slot, () => {
        console.log(JSON.stringify(cloudFoldersOf()));
        return 0;
      })
    );
  return cmd;
}

function buildEventsCommand(slot: ExitSlot): Command {
  const cmd = new Command("events").description("Wait for events as the owner");
  cmd
    .command("wait")
    .description("Wait for the next matching event")
    .argument("<event>", "event name")
    .argument("[args]", "event filter JSON", "{}")
    .option("--cursor <cursor>", "resume cursor")
    .action(
      setExit(
        slot,
        async (
          name: string,
          args: string,
          opts: { cursor?: string },
          sub: Command
        ) => {
          let poll: Parameters<typeof waitForEvents>[0];
          try {
            poll = PollParams.parse({
              arguments: JSON.parse(args),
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
            // A refused filter or event is an answer, not a crash.
            if (e instanceof ProtocolError) {
              console.error(e.message);
              return 2;
            }
            throw e;
          }
        }
      )
    );
  return cmd;
}

function buildPairCommand(slot: ExitSlot): Command {
  const cmd = new Command("pair").description(
    "Approve an app or phone pairing, or list/revoke paired apps"
  );
  cmd
    .command("code", { hidden: true, isDefault: true })
    .description("Issue a 5-minute pairing code or phone link")
    .argument("[agent]", "optional agent name")
    .option("--link", "print a phone pairing link")
    .action(
      setExit(
        slot,
        async (agent: string | undefined, opts: { link?: boolean }) => {
          if (agent && ROLE_ASKERS.includes(agent)) {
            console.error(
              `bun life pair [--link] [<agent>]: ${ROLE_ASKERS.join(", ")} are roles, not agents`
            );
            return 2;
          }
          // A phone QR carries a separate secret; its displayed code remains usable for an ordinary app, never an agent link.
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
          // The Mac link's address is the Mac's alone: Windows' phone reaches the server through its connector.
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
        }
      )
    );
  addPairedAppsSubcommands(cmd, slot);
  return cmd;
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
  const program = new Command("life").description("Life command line");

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

  program.addCommand(buildAgentsCommand(slot));

  program
    .command("ai")
    .description("Pick the AI engine for setup")
    .argument("<choice>", ENGINE_CHOICES.join("|"))
    .action(
      setExit(slot, async (arg: string) => {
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
      })
    );

  program
    .command("app")
    .description("Print app startup answer JSON")
    .action(
      setExit(slot, async () => {
        if (IS_COMPILED_HELPER) {
          await runReleaseMigrations();
        }
        console.log(JSON.stringify(appAnswer()));
        return 0;
      })
    );

  program.addCommand(buildArchiveCommand(slot));

  program
    .command("ask")
    .description("Relay his words verbatim to Life's main session")
    .argument("<words...>", "his words")
    .option("--matter <id>", "matter id")
    .action(
      setExit(slot, async (parts: string[], opts: { matter?: string }) => {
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
      })
    );

  program
    .command("asks")
    .description("Print ask timings across local days")
    .option("--from <day>", "start local day (YYYY-MM-DD)")
    .option("--to <day>", "end local day (YYYY-MM-DD, inclusive)")
    .action(
      setExit(slot, (opts: { from?: string; to?: string }) => {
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
          const words = JSON.stringify(quote.slice(0, 60));
          console.log(
            [
              spoke?.replace("T", " ").slice(0, 19),
              id,
              via,
              ...hops,
              words,
            ].join("  ")
          );
        }
        return 0;
      })
    );

  program.addCommand(buildBackupCommand(slot));
  program.addCommand(buildBridgeCommand(slot));

  program
    .command("change-directory-entry")
    .description("Change a directory entry on his words")
    .argument("<json>", "DirectoryEntryChange JSON")
    .action(
      setExit(slot, async (raw: string) => {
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
          // A refusal ("Not done: …") is an answer, not a crash.
          console.error((e as Error).message);
          return 1;
        }
      })
    );

  program
    .command("change-todo-item")
    .description("Change a to-do item on his words, or check backend readiness")
    .argument("[json]", "AskedChange JSON")
    .option("--check", "read-only check of the to-do backend")
    .action(
      setExit(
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
        }
      )
    );

  program.addCommand(buildChatMarksCommand(slot));
  program.addCommand(buildChatSyncCommand(slot));
  program.addCommand(buildComputerCommand(slot));

  program
    .command("connect")
    .description("Put Life on this Mac's tailnet name")
    .option("--public", "expose for ChatGPT and Claude.ai too")
    .action(
      setExit(slot, async (opts: { public?: boolean }) => {
        const origin = await connect(Boolean(opts.public));
        console.log(`Life: ${origin}/mcp`);
        return 0;
      })
    );

  program
    .command("connect-google")
    .description("Sign a Google account in through gog")
    .argument("<address>", "Google account email address")
    .action(
      setExit(slot, async (address: string) => {
        try {
          await connectGoogle(address);
          await applyGoogleConnectDefaults(address);
          console.log(`Google: ${address} is signed in.`);
          return 0;
        } catch (e) {
          console.error((e as Error).message);
          return 1;
        }
      })
    );

  program.addCommand(buildDesignCommand(slot));
  program.addCommand(buildEventsCommand(slot));

  program
    .command("export")
    .description("Export everything Life holds with a manifest (no secrets)")
    .argument("<dir>", "output folder")
    .action(
      setExit(slot, async (dir: string) => {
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
      })
    );

  program
    .command("gateway")
    .description("Run the connector, Mac link, and status reads server")
    .action(setExit(slot, () => gateway()));

  program
    .command("gog-keyring")
    .description("Store GOG_KEYRING_PASSWORD from the environment")
    .action(
      setExit(slot, () => {
        const password = process.env.GOG_KEYRING_PASSWORD?.trim();
        if (!password) {
          console.log("nothing to keep (GOG_KEYRING_PASSWORD is not set)");
          return 1;
        }
        writeSecret("gogKeyring", password);
        console.log("kept");
        return 0;
      })
    );

  program.addCommand(buildImessageAutomationCommand(slot));

  program
    .command("import")
    .description("Import a Life, assistant, Instagram, or WhatsApp export")
    .argument("<folder>", "export folder or chat.txt")
    .option("--dry", "count an assistant export without importing")
    .action(
      setExit(slot, async (dir: string, opts: { dry?: boolean }) => {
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
        // Its copy goes into his data: a new install starts first (`init`), or brings a Life export.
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
          const result = await importFolder(dir, source);
          if (
            result.failed > 0 ||
            ("unjudged" in result && result.unjudged > 0)
          ) {
            return result;
          }
          const cutoff = daysBefore(dayNow(), DAYS);
          if (
            result.units?.from &&
            daysBefore(result.units.from, 1) <= cutoff
          ) {
            // UTC days padded on each side include every local day before historical zones are installed.
            const collection = await collectHistorical({
              from: daysBefore(result.units.from, 1),
              to: [daysBefore(result.units.to ?? cutoff, -1), cutoff].sort()[0],
            });
            return { ...result, collection, failed: collection.failed };
          }
          await reindex();
          return result;
        });
      })
    );

  program
    .command("init")
    .description("Initialize a new Life install's data")
    .option("--name <name>", "owner name")
    .option("--engine <engine>", ENGINE_CHOICES.join("|"))
    .option("--language <language>", "memory language")
    .option("--email <email>", "owner email (repeatable)", collect, [])
    .option("--phone <phone>", "owner phone (repeatable)", collect, [])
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

  program.addCommand(buildInstructionsCommand(slot));
  program.addCommand(buildMemoryCommand(slot));
  program.addCommand(buildPairCommand(slot));
  program.addCommand(buildSendGuardCommand(slot));
  program.addCommand(buildSettingsCommand(slot));

  program
    .command("setup-languages")
    .description("Configure setup languages")
    .argument("[json]", "JSON array of language names", "")
    .action(
      setExit(slot, (raw: string) => refusingCommand(() => setupLanguages(raw)))
    );

  program.addCommand(buildSignInCommand(slot));

  program
    .command("status")
    .description(
      "Show Life status JSON (capture, watcher, nightly, processing)"
    )
    .action(
      setExit(slot, async () => {
        try {
          console.log(JSON.stringify(await lifeStatus(), null, 1));
          return 0;
        } catch (e) {
          console.error((e as Error).message);
          return 1;
        }
      })
    );

  program
    .command("supervise")
    .description("Run the Windows host supervisor")
    .action(setExit(slot, () => superviseCommand()));

  program
    .command("validate")
    .description("Validate truth/ schemas and references")
    .action(
      setExit(slot, async () => {
        const issues = integrity(await loadTruth());
        for (const issue of issues) {
          console.error(`✗ ${issue}`);
        }
        if (issues.length === 0) {
          console.log("✓ truth is consistent");
        }
        return issues.length === 0 ? 0 : 1;
      })
    );

  program.addCommand(buildVoiceCommand(slot));

  const watchCmd = program
    .command("watch")
    .description("Follow the voice change feed and keep today's units current");
  watchCmd
    .command("run", { hidden: true, isDefault: true })
    .description("Run the watcher loop")
    .action(setExit(slot, () => watch()));
  watchCmd
    .command("status")
    .description("Print watcher health summary")
    .action(setExit(slot, () => watcherStatus()));

  program.addCommand(buildWebAddressCommand(slot));

  for (const builder of extra) {
    program.addCommand(builder(slot));
  }

  return applyExitOverride(program);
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

  // Pre-parse refusal: desk agents are refused before parsing or running any owner-write command.
  if (process.env.LIFE_DESK_AGENT && isPreParseOwnerWrite(userArgs)) {
    console.error("refused: Life's own agents never write as him");
    process.exit(2);
  }

  const slot: ExitSlot = { code: 0 };
  const program = buildProgram(extra, slot);

  try {
    // Only retired settings keys (never memory migrations) before a command reads settings.json (host/migrate.ts).
    migrateSettingsFile();
    await program.parseAsync(userArgs, { from: "user" });
    process.exit(slot.code);
  } catch (e) {
    if (e instanceof CommanderError) {
      if (e.exitCode === 0) {
        process.exit(0);
      }
      if (e.code === "commander.unknownCommand") {
        program.outputHelp({ error: true });
      }
      process.exit(2);
    }
    crashed(e);
  }
}
