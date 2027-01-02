import type { Command } from "commander";

import { ENGINE_CHOICES } from "../../core/engine";
import { off } from "../../core/outputs";
import { writeSecret } from "../../core/secret";
import { settings, usesLocalSpeech } from "../../core/settings";
import { integrity, loadTruth } from "../../memory/identity/read-truth";
import { dayRange } from "../../memory/time/zone-store";
import { entryLine } from "../../records/ledger-entry";
import { checks } from "../../todo-list/backend";
import type { SettingChange } from "../../wire/settings/setting-definitions";
import { timings } from "../acts/asks";
import {
  changeDirectoryEntry,
  DirectoryEntryChange,
} from "../acts/change-directory-entry";
import { AskedChange, changeAskedTodoItem } from "../acts/change-todo-item";
import { stage } from "../backups/export";
import { readStorageEncryptionEligibility } from "../health/storage-encryption-gate";
import { duration } from "../outputs/report";
import {
  hostPlatform,
  runWindowsStorageEncryption,
} from "../platform/host-platform";
import { mintVoiceSecrets } from "../processes/voice";
import { changeSetting, deferInitialAI } from "../settings/settings-gate";
import {
  applyGoogleConnectDefaults,
  connectGoogle,
} from "../setup/connect-google";
import {
  engineChangesOf,
  init,
  initialChangesOf,
  normalizePhone,
} from "../setup/init";
import { setupLanguages } from "../setup/setup-languages";
import { appAnswer } from "../status/app-answer";
import { lifeStatus } from "../status/life";
import { runStartupAdmission } from "../updates/startup-admission";
import type { ExitSlot } from "./cli-output";
import { addSub, refusingCommand, setExit } from "./cli-output";
import { IMPORT_OPTIONS, importCommand } from "./import-command";
import { voiceCommand } from "./voice-command";

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** `change-todo-item` needs the to-do list: off, it says so and does nothing. */
const isTodoListOff = (): boolean => {
  const why = off("todoList");
  if (typeof why === "string" && why.length > 0) {
    process.stderr.write(`${why}\n`);
  }
  return Boolean(why);
};

/** Setup's answer, through the gate: his tap in setup is his "Are you sure?". */
const changeBySetup = (
  changes: SettingChange[],
  choice: (typeof ENGINE_CHOICES)[number]
) =>
  changeSetting(changes, `setup: AI ${choice}`, "setup", { by: "tap" }, choice);

const collect = (value: string, prev: string[]): string[] => [...prev, value];

/** Registers the inline single-verb root commands onto `program`. */
export function addRootCommands(program: Command, slot: ExitSlot): void {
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
      process.stderr.write(
        `usage: bun life ai <${ENGINE_CHOICES.join("|")}>\n`
      );
      return 2;
    }
    await changeBySetup(engineChangesOf(choice, settings()), choice);
    process.stdout.write(`ai: ${choice}\n`);
    return 0;
  });

  addSub(program, "app", slot, () => {
    process.stdout.write(`${JSON.stringify(appAnswer())}\n`);
    return 0;
  });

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
          const hop =
            typeof at === "string" && at.length > 0
              ? [`${what} +${duration(Date.parse(at) - Date.parse(prev))}`]
              : [];
          prev = at ?? prev;
          return hop;
        });
        process.stdout.write(
          `${[
            spoke?.replace("T", " ").slice(0, 19) ?? "",
            id,
            typeof via === "string" ? via : JSON.stringify(via),
            ...hops,
            JSON.stringify(quote.slice(0, 60)),
          ].join("  ")}\n`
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
        process.stderr.write(
          `usage: bun life change-directory-entry '<json>'\n${errorText(error)}\n`
        );
        return 2;
      }
      try {
        process.stdout.write(`${await changeDirectoryEntry(change)}\n`);
        return 0;
      } catch (error) {
        process.stderr.write(`${errorText(error)}\n`);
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
      if (opts.check === true) {
        const problems = await checks();
        process.stdout.write(`${problems.join("\n") || "ready"}\n`);
        return problems.length > 0 ? 1 : 0;
      }
      let asked: AskedChange;
      try {
        asked = AskedChange.parse(JSON.parse(raw ?? ""));
      } catch (error) {
        process.stderr.write(
          `usage: bun life change-todo-item '<json>' | --check\n${errorText(error)}\n`
        );
        return 2;
      }
      const done = await changeAskedTodoItem(asked, "session");
      process.stdout.write(`${done.id} ${done.result}: ${entryLine(done)}\n`);
      return done.result === "failed" ? 1 : 0;
    },
    { options: ["--check"] }
  );

  addSub(program, "connect-google <address>", slot, async (address: string) => {
    try {
      await connectGoogle(address);
      await applyGoogleConnectDefaults(address);
      process.stdout.write(`Google: ${address} is signed in.\n`);
      return 0;
    } catch (error) {
      process.stderr.write(`${errorText(error)}\n`);
      return 1;
    }
  });

  addSub(program, "export <dir>", slot, async (dir: string) => {
    const m = await stage(dir);
    const bytes = m.files.reduce((n, f) => n + f.size, 0);
    process.stdout.write(
      `${dir}: ${m.files.length} files, ${(bytes / 1e9).toFixed(1)} GB. Not in it, give them by hand: ${[...m.leftOut.env, "Life's Keychain items"].join(", ")}\n`
    );
    if (m.projectFilesLeftOut.length > 0) {
      process.stdout.write(
        `Projects' files left out (not copyable): ${m.projectFilesLeftOut.join(", ")}\n`
      );
    }
    return 0;
  });

  addSub(program, "gog-keyring", slot, () => {
    const password = process.env.GOG_KEYRING_PASSWORD?.trim();
    if (password === undefined || password.length === 0) {
      process.stdout.write(
        "nothing to keep (GOG_KEYRING_PASSWORD is not set)\n"
      );
      return 1;
    }
    writeSecret("gogKeyring", password);
    process.stdout.write("kept\n");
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
    .option("--draft-replies <bool>")
    .option("--agent-access <mode>")
    .option("--email <email>", "", collect, [])
    .option("--phone <phone>", "", collect, [])
    .action(
      setExit(
        slot,
        async (v: {
          agentAccess?: string;
          draftReplies?: string;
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
          const validAgentAccess =
            v.agentAccess === undefined ||
            v.agentAccess === "full" ||
            v.agentAccess === "ask";
          if (
            !(
              typeof v.name === "string" &&
              v.name.length > 0 &&
              choice &&
              validNeverSleep &&
              validAgentAccess &&
              (v.draftReplies === undefined ||
                v.draftReplies === "true" ||
                v.draftReplies === "false")
            )
          ) {
            process.stderr.write(
              `usage: bun life init --name <name> --engine ${ENGINE_CHOICES.join("|")}|later [--language English] [--never-sleep true|false] [--draft-replies true|false] [--agent-access full|ask] [--email a]… [--phone +33…]…\n`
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
          const agentAccess =
            v.agentAccess === "full" || v.agentAccess === "ask"
              ? v.agentAccess
              : undefined;
          const initial = initialChangesOf(
            choice,
            before,
            v.language,
            neverSleep,
            {
              agentAccess,
              draftReplies: v.draftReplies !== "false",
              capableLocalVoice:
                !hostPlatform.speech && hostPlatform.isCapableHere(),
            }
          );
          await (choice === "later"
            ? changeSetting(initial, "setup: AI later", "setup", { by: "tap" })
            : changeBySetup(initial, choice));
          process.stdout.write(
            `Life: data ready${leftover === undefined ? "" : `; ${leftover}`}\n`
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
    (raw: string = "", displayedMode: string = "") =>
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
      process.stdout.write(`${JSON.stringify(await lifeStatus(), null, 1)}\n`);
      return 0;
    } catch (error) {
      process.stderr.write(`${errorText(error)}\n`);
      return 1;
    }
  });

  addSub(program, "encrypt-storage", slot, () => {
    runWindowsStorageEncryption({
      eligibility: readStorageEncryptionEligibility(),
    });
    return 0;
  });

  addSub(program, "validate", slot, async () => {
    const issues = integrity(await loadTruth());
    for (const issue of issues) {
      process.stderr.write(`✗ ${issue}\n`);
    }
    if (issues.length === 0) {
      process.stdout.write("✓ truth is consistent\n");
    }
    return issues.length === 0 ? 0 : 1;
  });
}
