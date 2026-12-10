import { Command } from "commander";
import { settings } from "../core/settings";
import {
  type ExitSlot,
  printJson,
  refusingCommand,
  runCommander,
  setExit,
} from "./cli-output";
import { openMacStep } from "./mac-steps";
import {
  changeSetting,
  readSettingsView,
  SettingsQuery,
} from "./settings-gate";

// `bun life settings`: his settings from a shell, run by his own sessions on his words (`--said`), never by a desk agent
// (`host/cli.ts` refuses `set`, `reset` and `mac-step` under `LIFE_DESK_AGENT`, and the send guard does in an agent's
// shell). The same list and writer as the screen and Ask Life (`readSettingsView`, `changeSetting`); `--yes` is his
// "Are you sure?". Setup (Life.app's window, Windows' page) runs `set` with `--setup`. With no verb it prints
// settings.json as it stands, for setup.

/** The only settings written by Mac and Windows setup; no ordinary setting bypasses his words or confirmation. */
export const SETUP_SETTINGS = new Set([
  "backfillFrom",
  "connector.origin",
  "sources",
]);

/** A value as typed: JSON when it parses, else the text itself. */
const typedValueOf = (typed: string) => {
  try {
    return JSON.parse(typed) as unknown;
  } catch {
    return typed;
  }
};

/** `set`'s key and value pairs, written together (mail's two addresses); undefined when malformed. */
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
  const cmd = new Command("settings").description("Read or change settings");

  cmd
    .command("show", { hidden: true, isDefault: true })
    .description("Print settings.json as it stands")
    .action(setExit(slot, () => refusingCommand(() => printJson(settings()))));

  cmd
    .command("list")
    .description("List settings, optionally filtered by section")
    .argument("[section]", "section name")
    .action(
      setExit(slot, (section?: string) =>
        refusingCommand(async () =>
          printJson(await readSettingsView(SettingsQuery.parse({ section })))
        )
      )
    );

  cmd
    .command("get")
    .description("Read one setting definition and value")
    .argument("<key>", "setting key")
    .action(
      setExit(slot, (key: string) =>
        refusingCommand(async () =>
          printJson((await readSettingsView({ key })).settings[0])
        )
      )
    );

  cmd
    .command("mac-step")
    .description("Open a Mac setup or permissions step")
    .argument("<step>", "Mac step name")
    .action(
      setExit(slot, (step: string) =>
        refusingCommand(async () => printJson(await openMacStep(step)))
      )
    );

  cmd
    .command("set")
    .description("Set one or more <key> <value> pairs together")
    .argument("<pairs...>", "<key> <value> pairs")
    .option("--said <words>", "his words")
    .option("--setup", "setup tap for SETUP_SETTINGS only")
    .option("--yes", 'confirm "Are you sure?"')
    .action(
      setExit(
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
          })
      )
    );

  cmd
    .command("reset")
    .description("Reset one setting key on his words")
    .argument("<key>", "setting key")
    .requiredOption("--said <words>", "his words")
    .option("--yes", 'confirm "Are you sure?"')
    .action(
      setExit(slot, (key: string, opts: { said: string; yes?: boolean }) =>
        refusingCommand(async () =>
          printJson(
            await changeSetting(
              [{ key, value: null }],
              opts.said,
              "terminal",
              opts.yes ? { by: "yes-flag" } : undefined
            )
          )
        )
      )
    );

  return cmd;
}

export const settingsCommand = (args: string[]) =>
  runCommander(buildSettingsCommand, args);
