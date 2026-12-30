import { ProtocolError } from "@modelcontextprotocol/server";
import { Command, CommanderError } from "commander";

import { sliceWellFormedOf } from "../core/clip-words";
import { clock, HOUR } from "../core/clock";
import { drainReporting } from "../core/developer-reporting";
import { ENGINE_CHOICES } from "../core/engine";
import { ROLE_ASKERS } from "../core/life-names";
import { log, setLogDir, tendHeap } from "../core/log";
import { errorOf, setLogProcess } from "../core/log-line";
import { off } from "../core/outputs";
import { loadSignInKeys, writeSecret } from "../core/secret";
import { settings, usesLocalSpeech } from "../core/settings";
import { OWNER_WRITES, UNDER_AGENT_ENV } from "../core/write-allowlists";
import { PollParams } from "../events/events";
import { isSourceHidden } from "../memory/corrections/hidden-sources";
import { integrity, loadTruth } from "../memory/identity/read-truth";
import { readObservationsForDays } from "../memory/index/memory-reads";
import { readOpenMatters } from "../memory/matters/matter-index-reads";
import { submitOwnerRequest } from "../memory/needs-owner/submit-owner-request";
import { peopleReadsOf } from "../memory/people/people-reads";
import {
  nameable,
  readPeople,
  readPlacesVisited,
} from "../memory/people/read-people";
import { readObservation } from "../memory/reads/changes";
import { day as readDay } from "../memory/reads/memory-holdings";
import { dayNow, dayRange } from "../memory/time/zone-store";
import type {
  PluginCardSubmission,
  PluginCardSubmitter,
  PluginHostReadContext,
  PluginHostReader,
  PluginMemoryScope,
} from "../plugins/contract";
import {
  registerPluginCardSubmitter,
  registerPluginHostReader,
} from "../plugins/host-rpc";
import { closePlugins, loadPlugins } from "../plugins/loader";
import { submitPluginAction } from "../plugins/plugin-actions";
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
import { buildArchiveCommand } from "./commands/archive-command";
import { buildBackupCommand } from "./commands/backup-command";
import { buildBridgeCommand } from "./commands/bridge-command";
import { buildBrowserCommand } from "./commands/browser-command";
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
import { buildComputerScreenCommand } from "./commands/computer-screen-command";
import { buildDesignCommand } from "./commands/design-command";
import {
  addPairedAppsSubcommands,
  buildAgentsCommand,
} from "./commands/grants-command";
import { buildImessageAutomationCommand } from "./commands/imessage-automation-command";
import { IMPORT_OPTIONS, importCommand } from "./commands/import-command";
import { buildInstructionsCommand } from "./commands/instructions-command";
import { buildMemoryCommand } from "./commands/memory-command";
import { buildMoveCommand } from "./commands/move-command";
import { buildPeerCommand } from "./commands/peer-command";
import { buildPluginCommand } from "./commands/plugin-command";
import { runSatelliteCli } from "./commands/satellite-command";
import { buildSettingsCommand } from "./commands/settings-command";
import { buildSignInCommand } from "./commands/sign-in-command";
import { buildVisualCommand } from "./commands/visual-command";
import { buildVoiceCommand, voiceCommand } from "./commands/voice-command";
import { buildWatchCommand } from "./commands/watch-command";
import { buildWebAddressCommand } from "./commands/web-address-command";
import {
  connectorOrigin,
  phonePairProblemOf,
} from "./connector/connector-http";
import { macLinkAddress } from "./connector/mac-link";
import { pair, pairPhone } from "./connector/oauth-store";
import { gateway } from "./gateway";
import { waitForEvents } from "./http/event-poll";
import { askLifeMainSession } from "./http/tools/agent-tools";
import { createPluginMessagingReader } from "./messaging/plugin-messaging-read";
import { duration } from "./outputs/report";
import { hostPlatform } from "./platform/host-platform";
import type { NonHostRole } from "./platform/host-role";
import { nonHostRole } from "./platform/host-role";
import {
  mintVoiceSecrets,
  pairLinkOf,
  prepareVoiceSecrets,
} from "./processes/voice";
import { changeSetting, deferInitialAI } from "./settings/settings-gate";
import {
  applyGoogleConnectDefaults,
  connectGoogle,
} from "./setup/connect-google";
import {
  engineChangesOf,
  init,
  initialChangesOf,
  normalizePhone,
} from "./setup/init";
import { setupLanguages } from "./setup/setup-languages";
import { appAnswer } from "./status/app-answer";
import { lifeStatus } from "./status/life";
import { isBeforeWriteBoundary } from "./updates/recovery-handshake";
import { runStartupAdmission } from "./updates/startup-admission";
import { SATELLITE_ROOT, satellitePaths } from "./watcher/satellite-store";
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
    async (
      agent: string | undefined,
      opts: { link?: boolean; satellite?: boolean }
    ) => {
      if (
        typeof agent === "string" &&
        agent.length > 0 &&
        ROLE_ASKERS.includes(agent)
      ) {
        console.error(
          `bun life pair [--link|--satellite] [<agent>]: ${ROLE_ASKERS.join(", ")} are roles, not agents`
        );
        return 2;
      }
      if (opts.link === true && opts.satellite === true) {
        process.stderr.write(
          "bun life pair: --link and --satellite are mutually exclusive\n"
        );
        return 2;
      }
      if (
        typeof agent === "string" &&
        agent.length > 0 &&
        (opts.link === true || opts.satellite === true)
      ) {
        console.error(
          `bun life pair: --link/--satellite cannot pair an agent (${agent})`
        );
        return 2;
      }
      if (opts.satellite === true) {
        process.stderr.write(
          "Printing satellite pairing secrets on the command line is disabled. Open Life's window -> Add a computer -> Copy a link.\n"
        );
        return 2;
      }
      if (opts.link !== true) {
        console.log(pair(agent));
        return 0;
      }
      const origin = connectorOrigin() ?? "";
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
      const direct = hostPlatform.windows && !mac;
      const life = direct ? origin.replace(/\/+$/, "") : origin;
      const { code, phoneProof, activityProof } = pairPhone(
        direct ? life : undefined
      );
      console.log(pairLinkOf(life, code, mac, phoneProof, activityProof));
      return 0;
    },
    {
      cmd: { hidden: true, isDefault: true },
      options: ["--link", "--satellite"],
    }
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

  addSub(program, "import [path]", slot, importCommand, {
    options: IMPORT_OPTIONS,
  });

  program
    .command("init")
    .option("--name <name>")
    .option("--engine <engine>", "AI provider or later", collect, [])
    .option("--language <language>")
    .option("--never-sleep <bool>")
    .option("--email <email>", "", collect, [])
    .option("--phone <phone>", "", collect, [])
    .action(
      setExit(
        slot,
        async (v: {
          email: string[];
          engine: string[];
          language?: string;
          name?: string;
          neverSleep?: string;
          phone: string[];
        }) => {
          const selected = v.engine.length === 1 ? v.engine[0] : undefined;
          const choice =
            selected === "later"
              ? selected
              : ENGINE_CHOICES.find((c) => c === selected);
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
              `usage: bun life init --name <name> --engine ${ENGINE_CHOICES.join("|")}|later [--language English] [--never-sleep true|false] [--email a]… [--phone +33…]…`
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
          const leftover = await init(
            {
              email: v.email,
              name: v.name,
              phone: phones,
            },
            undefined,
            undefined,
            choice === "later" ? deferInitialAI : undefined
          );
          const initial = initialChangesOf(
            choice,
            before,
            v.language,
            neverSleep,
            {
              capableLocalVoice:
                !hostPlatform.speech && hostPlatform.isCapableHere(),
            }
          );
          await (choice === "later"
            ? changeSetting(initial, "setup: AI later", "setup", { by: "tap" })
            : changeBySetup(initial, choice));
          console.log(
            `Life: data ready${leftover === undefined ? "" : `; ${leftover}`}`
          );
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
      const transcriber = settings().voice?.transcriber;
      if (
        !(isRecognition ? transcriber === "mai" : usesLocalSpeech(transcriber))
      ) {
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
  extra: readonly ExtraCommandBuilder[] = [],
  machineDir?: string
): Promise<number> {
  const command = userArgs.find((a) => !a.startsWith("-"));
  setLogProcess(command);
  // Pre-parse refusal: registered agents are refused before parsing or running any owner-write command.
  if (process.env[UNDER_AGENT_ENV] && isPreParseOwnerWrite(userArgs)) {
    console.error("refused: Life's own agents never write as him");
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
      console.error(error.message);
      return 2;
    }
    throw error;
  }
}

const DAY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PLUGIN_CARD_DEADLINE_MS = 24 * HOUR;

const clampLimit = (value: unknown, fallback: number, max: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(1, Math.floor(value)), max)
    : fallback;

function clipOneLine(text: string, max: number): string {
  const flat = text.replaceAll(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${sliceWellFormedOf(flat, max - 1)}…`;
}

/** Builds the fixed-invariant `Ask` payload for a proactive plugin approval card (`host.submitCard`). */
export function pluginProactiveCardAskOf(
  card: PluginCardSubmission,
  now: Date
) {
  const title = clipOneLine(card.title, 80);
  const rawQuestion = clipOneLine(card.title, 119);
  const question = rawQuestion.endsWith("?") ? rawQuestion : `${rawQuestion}?`;
  const rawContext =
    card.body ?? `Plugin "${card.pluginId}" requested action "${card.action}".`;
  const context =
    rawContext.length <= 1200
      ? rawContext
      : `${sliceWellFormedOf(rawContext, 1199)}…`;
  return {
    ask: title,
    context,
    deadline: new Date(now.getTime() + PLUGIN_CARD_DEADLINE_MS).toISOString(),
    onSilence: null,
    options: [
      { id: "allow", label: card.approveLabel ?? "Allow" },
      {
        icon: "drop" as const,
        id: "dismiss",
        label: card.dismissLabel ?? "Dismiss",
      },
    ],
    push: "good_moment" as const,
    question,
    recommended: "allow",
    title,
  };
}

export const pluginCardSubmitter: PluginCardSubmitter = {
  async submit(card: PluginCardSubmission): Promise<{ id: string }> {
    const now = clock();
    const submitted = await submitPluginAction(
      {
        actionName: card.action,
        installId: card.installId,
        payload: card.params,
        pluginId: card.pluginId,
        requestedAt: now.toISOString(),
      },
      (requestId) =>
        submitOwnerRequest(
          `plugin:${card.pluginId}`,
          pluginProactiveCardAskOf(card, now),
          now,
          undefined,
          { requestId }
        )
    );
    return { id: submitted.id };
  },
};

const pluginMessagingReader = createPluginMessagingReader();

const pluginHostReader: PluginHostReader = {
  async read(
    scope: PluginMemoryScope,
    query: Record<string, unknown>,
    ctx?: PluginHostReadContext
  ): Promise<unknown> {
    switch (scope) {
      case "chat": {
        return await pluginMessagingReader.readChat(query, ctx);
      }
      case "day": {
        const date =
          typeof query.date === "string" && DAY_DATE_RE.test(query.date)
            ? query.date
            : dayNow();
        return await readDay(date, {
          view: query.view === "full" ? "full" : "summary",
        });
      }
      case "matters": {
        const limit = clampLimit(query.limit, 20, 50);
        return readOpenMatters()
          .slice(0, limit)
          .map((m) => ({
            goal: m.goal,
            id: m.id,
            lastEventAt: m.lastEventAt,
            lifecycle: m.lifecycle,
            ...(m.nextStep === undefined ? {} : { nextStep: m.nextStep.kind }),
            ...(m.openedAt === undefined ? {} : { openedAt: m.openedAt }),
            ...(m.title === undefined ? {} : { title: m.title }),
          }));
      }
      case "messages": {
        return await pluginMessagingReader.readMessages(query, ctx);
      }
      case "observations": {
        if (typeof query.id === "string") {
          return await readObservation(query.id);
        }
        const date =
          typeof query.date === "string" && DAY_DATE_RE.test(query.date)
            ? query.date
            : dayNow();
        const limit = clampLimit(query.limit, 20, 50);
        const people = await readPeople();
        const { observations } = await readObservationsForDays(
          peopleReadsOf(people),
          { dates: [date] }
        );
        return observations
          .filter((o) => !isSourceHidden(o.source.channel))
          .slice(0, limit)
          .map((o) => ({
            date: o.date,
            id: o.id,
            text: o.text,
            type: o.type,
            ...(o.when === null ? {} : { when: o.when }),
          }));
      }
      case "people": {
        const limit = clampLimit(query.limit, 50, 200);
        const filter =
          typeof query.name === "string" && query.name.trim().length > 0
            ? query.name.trim().toLowerCase()
            : null;
        const people = await readPeople();
        return nameable(people)
          .filter(
            (p) => filter === null || p.name.toLowerCase().includes(filter)
          )
          .slice(0, limit)
          .map((p) => {
            const relation = people.relationOf(`person:${p.id}`);
            return {
              id: p.id,
              name: p.name,
              ...(relation === null ? {} : { relation }),
            };
          });
      }
      case "places": {
        const q: Parameters<typeof readPlacesVisited>[0] = {
          ...(typeof query.at === "string" ? { at: query.at } : {}),
          ...(typeof query.from === "string" ? { from: query.from } : {}),
          ...(typeof query.latitude === "number"
            ? { latitude: query.latitude }
            : {}),
          ...(typeof query.longitude === "number"
            ? { longitude: query.longitude }
            : {}),
          ...(typeof query.place === "string" ? { place: query.place } : {}),
          ...(typeof query.radiusM === "number"
            ? { radiusM: query.radiusM }
            : {}),
          ...(typeof query.to === "string" ? { to: query.to } : {}),
        };
        const hasFilter =
          q.at !== undefined ||
          q.place !== undefined ||
          (q.latitude !== undefined && q.longitude !== undefined);
        return (
          (await readPlacesVisited(hasFilter ? q : { ...q, at: dayNow() })) ??
          ""
        );
      }
      default: {
        return null;
      }
    }
  },
};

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
  // Owner-installed local plugins (`$LIFE_STATE_DIR/plugins/`): errors are logged and skipped, never fatal.
  if (rawArgs[0] !== "plugin") await loadPlugins();
  // On Windows no command is the host itself: Life.app's Swift supervisor has no Windows twin, so `life.exe` is it.
  const userArgs = hostPlatform.defaultArgs(rawArgs);

  const crashed = async (e: unknown): Promise<never> => {
    if (e instanceof OwnerWriteRefusedError) {
      console.error(e.message);
      closePlugins();
      process.exit(2);
    }
    if (e instanceof CommanderError) {
      closePlugins();
      process.exit(e.exitCode === 0 ? 0 : 2);
    }
    console.error(e);
    log("run.error", {
      command: userArgs[0],
      ...errorOf(e),
      step: "crash",
    });
    await drainReporting();
    closePlugins();
    process.exit(1);
  };
  process.on("uncaughtException", crashed).on("unhandledRejection", crashed);
  tendHeap(userArgs[0]);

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
