import { Command } from "commander";
import { settings } from "../core/settings";
import {
  addSub,
  type ExitSlot,
  printJson,
  refusingCommand,
  runCommander,
} from "./cli-output";
import { openMacStep } from "./mac-steps";
import {
  changeSetting,
  readSettingsView,
  SettingsQuery,
} from "./settings-gate";

// `bun life settings`: his settings from a shell, run by his own sessions on his words (`--said`), never by a desk agent
// (`host/cli.ts` refuses `set`, `reset` and `mac-step` under `LIFE_DESK_AGENT`, and the send guard does in an agent's
// shell). Setup (Life.app's window, Windows' page) runs `set` with `--setup`. No verb prints settings.json as it stands.

/** The only settings written by Mac and Windows setup; no ordinary setting bypasses his words or confirmation. */
export const SETUP_SETTINGS = new Set([
  "backfillFrom",
  "connector.origin",
  "sources",
]);

const typedValueOf = (typed: string) => {
  try {
    return JSON.parse(typed) as unknown;
  } catch {
    return typed;
  }
};

function pairsOf(positionals: string[]) {
  if (positionals.length === 0 || positionals.length % 2) {
    return;
  }
  return Array.from({ length: positionals.length / 2 }, (_, i) => ({
    key: positionals[i * 2] as string,
    value: typedValueOf(positionals[i * 2 + 1] as string),
  }));
}

/** Builds `bun life settings` (zero options on `settings` itself). */
export function buildSettingsCommand(slot: ExitSlot): Command {
  const cmd = new Command("settings");
  addSub(
    cmd,
    "show",
    slot,
    () => refusingCommand(() => printJson(settings())),
    { cmd: { hidden: true, isDefault: true } }
  );
  addSub(cmd, "list [section]", slot, (section?: string) =>
    refusingCommand(async () =>
      printJson(await readSettingsView(SettingsQuery.parse({ section })))
    )
  );
  addSub(cmd, "get <key>", slot, (key: string) =>
    refusingCommand(async () =>
      printJson((await readSettingsView({ key })).settings[0])
    )
  );
  addSub(cmd, "mac-step <step>", slot, (step: string) =>
    refusingCommand(async () => printJson(await openMacStep(step)))
  );
  addSub(
    cmd,
    "set <pairs...>",
    slot,
    (
      pairs: string[],
      opts: { said?: string; setup?: boolean; yes?: boolean },
      sub: Command
    ) =>
      refusingCommand(async () => {
        const changes = pairsOf(pairs);
        if (!changes) {
          sub.outputHelp({ error: true });
          return 2;
        }
        if (opts.setup) {
          if (changes.some((change) => !SETUP_SETTINGS.has(change.key))) {
            throw new Error(
              "Not done: --setup may change only setup settings."
            );
          }
          return printJson(
            await changeSetting(changes, "setup", "setup", { by: "tap" })
          );
        }
        if (!opts.said) {
          sub.outputHelp({ error: true });
          return 2;
        }
        return printJson(
          await changeSetting(
            changes,
            opts.said,
            "terminal",
            opts.yes ? { by: "yes-flag" } : undefined
          )
        );
      }),
    { options: ["--said <words>", "--setup", "--yes"] }
  );
  addSub(
    cmd,
    "reset <key>",
    slot,
    (key: string, opts: { said: string; yes?: boolean }) =>
      refusingCommand(async () =>
        printJson(
          await changeSetting(
            [{ key, value: null }],
            opts.said,
            "terminal",
            opts.yes ? { by: "yes-flag" } : undefined
          )
        )
      ),
    { options: ["--yes"], required: ["--said <words>"] }
  );
  return cmd;
}

export const settingsCommand = (args: string[]) =>
  runCommander(buildSettingsCommand, args);
