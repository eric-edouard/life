import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ProtocolError } from "@modelcontextprotocol/server";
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
import { archiveCommand } from "./archive";
import { timings } from "./asks";
import { backup, cloudFoldersOf, isBackupReady, startBackup } from "./backup";
import { bridgeCommand } from "./bridges";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "./change-directory-entry";
import { AskedChange, changeAskedTodoItem } from "./change-todo-item";
import { chatMarksCommand } from "./chat-marks-command";
import { chatSyncCommand } from "./chat-sync-command";
import { refusingCommand } from "./cli-output";
import { memoryCommand, step } from "./command";
import { computerCommand } from "./computer";
import { applyGoogleConnectDefaults, connectGoogle } from "./connect-google";
import { designCommand } from "./design-catalog-store";
import { waitForEvents } from "./event-poll";
import { stage } from "./export";
import { gateway } from "./gateway";
import {
  agentsCommand,
  pairedAppsCommand,
  sendGuardCommand,
} from "./grants-command";
import { connectorOrigin, phonePairProblemOf } from "./http/http";
import { macLinkAddress } from "./http/mac-link";
import { pair } from "./http/oauth";
import { connect } from "./http/tailscale";
import { askDesk } from "./http/tools/agent-tools";
import { webAddressCommand } from "./http/web-address";
import {
  ENGINE_CHOICES,
  engineChangesOf,
  init,
  initialChangesOf,
  isSetUp,
  normalizePhone,
} from "./init";
import { instructionsCommand } from "./instructions-command";
import { imessageAutomationCommand } from "./mac-access";
import { migrateSettingsFile, runReleaseMigrations } from "./migrate";
import { duration } from "./report";
import { restore } from "./restore";
import { settingsCommand } from "./settings-command";
import { changeSetting } from "./settings-gate";
import { setupLanguages } from "./setup-languages";
import { signInCommand } from "./sign-in";
import { pairLinkOf, pairTokenOf, voiceCommand } from "./voice";
import { status, watch } from "./watch";
import { superviseCommand } from "./windows/supervise";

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

/** Setup's answer, through the gate: his tap in setup is his "Are you sure?". */
const changeBySetup = (changes: SettingChange[], allowedBy: string) =>
  changeSetting(changes, allowedBy, "setup", { by: "tap" });

const commands: Record<string, () => number | Promise<number>> = {
  /** His registered agents (host/grants-command.ts): `agents list | change '<json>' --said …`. */
  agents: () => agentsCommand(process.argv.slice(3)),
  /**
   * Setup's answer to "Which AI should Life think with?" after `init`: `ai <claude|openrouter|both>` sets the engine and
   * initializes a never-configured desk by `init`'s one mapping (`engineChangesOf`), keeping existing desk choices.
   */
  async ai() {
    const [arg] = process.argv.slice(3);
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
  },
  /**
   * What the app shows, as JSON, so it reads none of Life's files: whether Life is set up, whether a phone is paired, the
   * status page the gateway serves on this Mac with the key that opens it (`localKey`), and the helper commands a host
   * keeps running with how often it runs the nightly and restarts a stopped command (`appAnswer`, host/app-answer.ts).
   * In the installed Mac app (`IS_COMPILED_HELPER`), runs this release's migrations under memory's lock first, before
   * Life.app starts any helper.
   */
  async app() {
    if (IS_COMPILED_HELPER) {
      await runReleaseMigrations();
    }
    console.log(JSON.stringify(appAnswer()));
    return 0;
  },
  /** Keeps every WhatsApp message before a delete wipes it: `archive [--once]`, `archive deleted [days]`, `archive whatsapp <folder>`. */
  archive: () => archiveCommand(process.argv.slice(3)),
  /**
   * His words to Life's main session, relayed verbatim by his session on his Mac (his yes of 8 Dec 2026), the same path as
   * his phone's Ask Life (`askDesk`): `ask '<his words>' [--matter <id>]`. Prints each line it streams, then its answer, as
   * JSON lines. One of `OWNER_WRITES`.
   */
  async ask() {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      args: process.argv.slice(3),
      options: { matter: { type: "string" } },
    });
    const words = positionals.join(" ").trim();
    if (!words) {
      console.error("usage: bun life ask '<his words>' [--matter <id>]");
      return 2;
    }
    const answer = await askDesk(
      { words, ...(values.matter && { matter: values.matter }) },
      (line) => console.log(JSON.stringify(line))
    );
    console.log(JSON.stringify(answer));
    return "kind" in answer && answer.kind === "reply" ? 0 : 1;
  },
  /**
   * Where each ask's time went: `asks [--from d] [--to d]` (local days, `--to` inclusive), one line per ask, in the order recorded, each instant as
   * the time since the one before it (apps/server/src/host/asks.ts `timings`).
   */
  asks() {
    const { values } = parseArgs({
      args: process.argv.slice(3),
      options: { from: { type: "string" }, to: { type: "string" } },
    });
    const { from, to } = dayRange(values.from, values.to);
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
        [spoke?.replace("T", " ").slice(0, 19), id, via, ...hops, words].join(
          "  "
        )
      );
    }
    return 0;
  },
  /**
   * The daily restic snapshot to the `backup` repository, and weekly its forget, prune and check (apps/server/src/host/backup.ts);
   * `backup start <folder>` sets one up after `init`, printing the key setup shows once, and `backup folders` prints the cloud
   * folders setup offers for it, as JSON, the first preselected; `backup check` prints `{"ready"}` (`isBackupReady`).
   */
  backup: () => {
    const [verb, folder] = process.argv.slice(3);
    if (verb === "start") {
      if (!folder) {
        console.error("usage: bun life backup start <folder>");
        return 2;
      }
      try {
        console.log(startBackup(folder));
        return 0;
      } catch (e) {
        console.error((e as Error).message);
        return 2;
      }
    }
    if (verb === "check") {
      return isBackupReady().then((ready) => {
        console.log(JSON.stringify({ ready }));
        return 0;
      });
    }
    if (verb !== "folders") {
      return backup();
    }
    console.log(JSON.stringify(cloudFoldersOf()));
    return 0;
  },
  /** The messaging bridges: `bridge [status] | add|link|remove <network> [flow]` (host/bridges.ts, docs/use/bridges.md). */
  bridge: () => bridgeCommand(process.argv.slice(3)),
  /**
   * Changes his directory by his words, for his own session: `change-directory-entry '<json>'` (a person, an
   * organization, a project, an area, a goal or what Life may keep, with `said`, his words), the one writer
   * (`changeDirectoryEntry`): checked as `validate` checks, then committed in his data repo. Never run by a desk agent.
   */
  async "change-directory-entry"() {
    let change: DirectoryEntryChange;
    try {
      change = DirectoryEntryChange.parse(JSON.parse(process.argv[3] ?? ""));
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
  },
  /**
   * Acts on the owner's clear request, for a Claude session: `change-todo-item '<json>'` (a change with `said`, his words, and
   * `why`); `change-todo-item --check` (read-only: can the actions backend write now?). Every action is recorded in memory/ledger.jsonl.
   */
  async "change-todo-item"() {
    const [arg] = process.argv.slice(3);
    if (isTodoListOff()) {
      return 2;
    }
    if (arg === "--check") {
      const problems = await checks();
      console.log(problems.join("\n") || "ready");
      return problems.length > 0 ? 1 : 0;
    }
    let asked: AskedChange;
    try {
      asked = AskedChange.parse(JSON.parse(arg ?? ""));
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
  /** His Life-only chat marks on his words (host/chat-marks-command.ts): `chat-marks '<change>' --said '…'`. One of `OWNER_WRITES`. */
  "chat-marks": () => chatMarksCommand(process.argv.slice(3)),
  /** `chat-sync` (host/chat-sync.ts): Messaging's live facts for his app, kept running by the app on the Mac; `join-proof` and `double-puppet` change the portal joins gate by hand. */
  "chat-sync": () => chatSyncCommand(process.argv.slice(3)),
  /** What this computer is, as JSON for setup's first step: its line and whether it can hear his voice itself (host/computer.ts). */
  computer: () => computerCommand(process.argv.slice(3)),
  /** Puts Life on this Mac's tailnet name: `connect` for his own devices, `connect --public` for ChatGPT and Claude.ai too. */
  async connect() {
    const origin = await connect(process.argv.includes("--public"));
    console.log(`Life: ${origin}/mcp`);
    return 0;
  },
  /**
   * Signs one of his Google accounts in through gog (`connectGoogle`, host/connect-google.ts): `connect-google
   * <address>` opens Google's consent in his own browser, then gog keeps the token on this Mac.
   */
  async "connect-google"() {
    const [address] = process.argv.slice(3);
    if (!address) {
      console.error("usage: bun life connect-google <address>");
      return 2;
    }
    try {
      await connectGoogle(address);
      await applyGoogleConnectDefaults(address);
      console.log(`Google: ${address} is signed in.`);
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
  },
  design: () => designCommand(process.argv.slice(3)),
  /**
   * Waits for an event as the owner, for an agent outside the desk (a T3 thread's watcher): `events wait <event>
   * ['<arguments json>'] [--cursor <cursor>]`, the arguments of `read_new_events`. Prints the poll's JSON once there is
   * news (`waitForEvents`); pass its `cursor` back to wait for the next. No cursor: from now.
   */
  async events() {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      args: process.argv.slice(3),
      options: { cursor: { type: "string" } },
    });
    const [verb, name, args = "{}"] = positionals;
    const usage =
      "usage: bun life events wait <event> ['<arguments json>'] [--cursor <cursor>]";
    let poll: Parameters<typeof waitForEvents>[0];
    try {
      poll = PollParams.parse({
        arguments: JSON.parse(args),
        cursor: values.cursor ?? null,
        name,
      });
    } catch (e) {
      console.error(`${usage}\n${(e as Error).message}`);
      return 2;
    }
    if (verb !== "wait") {
      console.error(usage);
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
  },
  /** Everything Life holds, into a new folder with its manifest (apps/server/src/host/export.ts): `export <dir>`. No secrets. */
  async export() {
    const [dir] = process.argv.slice(3);
    if (!dir) {
      console.error("usage: bun life export <dir>");
      return 2;
    }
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
  },
  /** The phone's path in: the connector, the Mac link and the status reads on loopback, on their own process so batch work never freezes them; never returns (kept running by the app). */
  gateway,
  /**
   * Keeps gog's keyring password (`core/gog.ts`) for the helper, which has no shell profile: reads it from this
   * process's own `GOG_KEYRING_PASSWORD`, never from an argument, and says only whether it kept it.
   */
  "gog-keyring"() {
    const password = process.env.GOG_KEYRING_PASSWORD?.trim();
    if (!password) {
      console.log("nothing to keep (GOG_KEYRING_PASSWORD is not set)");
      return 1;
    }
    writeSecret("gogKeyring", password);
    console.log("kept");
    return 0;
  },
  /** iMessage automation, the Mac setup step's (host/mac-access.ts): `imessage-automation` what is proven; `imessage-automation check`, his tap, runs the live test; `imessage-automation off`, his tap, turns its acts off. */
  "imessage-automation": () => imessageAutomationCommand(process.argv.slice(3)),
  /**
   * One verb for whatever is brought in (`import <folder> [--dry]`): a Life export (a manifest: `restore`, into a new
   * install, checked before and counted after), his claude.ai or ChatGPT export (a newer one lands beside the older),
   * his Instagram export (an unzipped folder: its messages go into the Instagram archive, with Life quit, since the
   * archive has one writer), or a WhatsApp chat export (a `.txt`, or the folder holding it: kept as it came, and the
   * archiver writes its messages on its next pass). `--dry` only counts.
   */
  async import() {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      args: process.argv.slice(3),
      options: { dry: { type: "boolean" } },
    });
    const [dir] = positionals;
    if (!dir) {
      console.error("usage: bun life import <folder|chat.txt> [--dry]");
      return 2;
    }
    if (existsSync(join(dir, "manifest.json"))) {
      if (values.dry) {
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
    if (values.dry) {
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
    return step(async () => {
      const result = await importFolder(dir, source);
      if (result.failed > 0 || ("unjudged" in result && result.unjudged > 0)) {
        return result;
      }
      const cutoff = daysBefore(dayNow(), DAYS);
      if (result.units?.from && daysBefore(result.units.from, 1) <= cutoff) {
        // UTC days padded on each side include every local day before historical zones are installed.
        const collection = await collectHistorical({
          from: daysBefore(result.units.from, 1),
          to: [daysBefore(result.units.to ?? cutoff, -1), cutoff].sort()[0],
        });
        return { ...result, collection, failed: collection.failed };
      }
      await reindex();
      return result;
    })({}, []);
  },
  /** A new install's data, once: `init`, its options in the usage line below. */
  async init() {
    const { values: v } = parseArgs({
      args: process.argv.slice(3),
      options: {
        email: { multiple: true, type: "string" },
        engine: { type: "string" },
        language: { type: "string" },
        name: { type: "string" },
        phone: { multiple: true, type: "string" },
      },
    });
    const choice = ENGINE_CHOICES.find((c) => c === v.engine);
    if (!(v.name && choice)) {
      console.error(
        `usage: bun life init --name <name> --engine ${ENGINE_CHOICES.join("|")} [--language English] [--email a]… [--phone +33…]…`
      );
      return 2;
    }
    const before = settings();
    const phones = (v.phone ?? []).map((raw) => {
      const normalized = normalizePhone(raw);
      if (!normalized) {
        throw new Error(
          `invalid phone "${raw}": use international format, like +33612345678`
        );
      }
      return normalized;
    });
    await init({ email: v.email ?? [], name: v.name, phone: phones });
    await changeBySetup(
      initialChangesOf(choice, before, v.language),
      `setup: AI ${choice}`
    );
    console.log("Life: data ready");
    return 0;
  },
  /** His instructions: `instructions list|add|replace|end|delete …` (host/instructions-command.ts), writes on `--said`. */
  instructions: () => instructionsCommand(process.argv.slice(3)),
  /** The memory pipeline and its read path: `memory nightly|episodes|extract|search…` (apps/server/src/host/command.ts). */
  memory: () => memoryCommand(process.argv.slice(3)),
  /**
   * A code to approve an app's connection to Life's own sign-in (`oauth.ts`), good for 5 minutes: `pair <agent>` pairs it
   * as that agent (any name but a role's, `ROLE_ASKERS`, `list` or `revoke`); `pair` alone, a plain app. `--link` prints
   * the link the phone opens instead of the code (`pairLinkOf`). `pair list` and `pair revoke` are his paired apps'.
   * All pairing verbs, including list, are owner-only (`OWNER_WRITES`); desk agents already have their door.
   */
  async pair() {
    const args = process.argv.slice(3);
    // His paired apps (host/grants-command.ts): `pair list | revoke <client> --said … --yes`.
    if (args[0] === "list" || args[0] === "revoke") {
      return pairedAppsCommand(args);
    }
    const agent = args.find((a) => !a.startsWith("--"));
    if (agent && ROLE_ASKERS.includes(agent)) {
      console.error(
        `bun life pair [--link] [<agent>]: ${ROLE_ASKERS.join(", ")} are roles, not agents`
      );
      return 2;
    }
    // A phone QR carries a separate secret; its displayed code remains usable for an ordinary app, never an agent link.
    if (agent && args.includes("--link")) {
      console.error(
        `bun life pair: --link makes a phone link, and a phone link pairs no agent (${agent}); pair the phone alone, then the agent by its code`
      );
      return 2;
    }
    if (!args.includes("--link")) {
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
  },
  /** The repos his agents may post to (host/grants-command.ts): `send-guard repos [add|remove <owner/repo> --said … --yes]`. */
  "send-guard": () => sendGuardCommand(process.argv.slice(3)),
  /** His settings (host/settings-command.ts): `settings [list [<section>] | get <key> | set <key> <value> --said … | reset <key> --said …]`. */
  settings: () => settingsCommand(process.argv.slice(3)),
  "setup-languages": () =>
    refusingCommand(() => setupLanguages(process.argv[3] ?? "")),
  /**
   * The sign-in command, a key or an account made in his own browser: `sign-in openrouter|claude [install]`. Its stdout
   * lines are the host's protocol, `open: <url>` and `installing`; `ai` picks the engine, this gets what it needs.
   */
  "sign-in": () => signInCommand(process.argv.slice(3)),
  /** What the voice watcher says about itself (derived/watch/health.json). */
  status: () => Promise.resolve(status()),
  /**
   * The Windows host: `life.exe` with no command runs this one (host/windows/supervise.ts). It keeps the commands
   * `life app` names running as its children, runs the nightly on its interval and shows the tray, until it is quit.
   */
  supervise: () => superviseCommand(),
  /** Validates truth/: schemas plus every reference between people, chats, projects and areas. */
  async validate() {
    const issues = integrity(await loadTruth());
    for (const issue of issues) {
      console.error(`✗ ${issue}`);
    }
    if (issues.length === 0) {
      console.log("✓ truth is consistent");
    }
    return issues.length === 0 ? 0 : 1;
  },
  /** Voice's processes as launchd jobs (host/voice.ts): `voice start [--refresh]|stop|status`, its keys and recordings for Life.app (`key`, `backup-password`, `sign-in-chatgpt`, `export`, `import`), or `voice run <child>`, which launchd runs. */
  voice: () => voiceCommand(process.argv.slice(3)),
  /** Follows the voice server's change feed and keeps the voice units current; never returns (kept running by the app). */
  watch,
  /** The web address (host/http/web-address.ts), for setup: `web-address status|check <name>|pick [<name>]|own-domain <domain>`, JSON out. */
  "web-address": () => webAddressCommand(process.argv.slice(3)),
};

/**
 * Runs the command `argv[2]`: host's commands, and `more` from the layer above (the desk's, `desk/life-entry.ts`, the
 * one entry: host never imports the desk).
 */
export async function main(more: typeof commands = {}) {
  // The keys the sign-in command made, over the environment's copies: a newer sign-in is never shadowed by an older one.
  loadSignInKeys();
  const all = { ...commands, ...more };
  // On Windows no command is the host itself: Life.app's Swift supervisor has no Windows twin, so `life.exe` is it.
  const name = process.argv[2] ?? (WINDOWS ? "supervise" : "");
  const command = all[name];
  if (!command) {
    console.error(`usage: bun life <${Object.keys(all).join("|")}>`);
    process.exit(2);
  }
  /** A crash of any command, thrown or a promise nobody awaited, is a run error the triage reads, not only stderr.
   * A flag the command doesn't know is a usage mistake, not a crash. */
  const crashed = (e: unknown) => {
    if (
      e instanceof Error &&
      String((e as { code?: unknown }).code).startsWith("ERR_PARSE_ARGS_")
    ) {
      console.error(String(e));
      process.exit(2);
    }
    console.error(e);
    log("run.error", {
      command: process.argv[2],
      ...errorOf(e),
      step: "crash",
    });
    process.exit(1);
  };
  process.on("uncaughtException", crashed);
  process.on("unhandledRejection", crashed);
  if (process.env.LIFE_DESK_AGENT && isOwnerWriteOf(name, process.argv[3])) {
    console.error("refused: Life's own agents never write as him");
    process.exit(2);
  }
  try {
    // Only retired settings keys (never memory migrations) before a command reads settings.json (host/migrate.ts).
    migrateSettingsFile();
    process.exit(await command());
  } catch (e) {
    crashed(e);
  }
}
