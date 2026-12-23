import { Command } from "commander";

import { notDone } from "../../core/refused";
import { settings } from "../../core/settings";
import { hostPlatform } from "../platform/host-platform";
import { liftNeverSleep } from "../platform/never-sleep";
import { installUnlock, removeUnlock } from "../platform/unlock-mac";
import { changeSetting } from "../settings/settings-gate";
import { SETUP_SETTINGS } from "../settings/setup-settings";
import { openMacSetupStep } from "../setup/mac-steps";
import { readSettingsView, SettingsQuery } from "../setup/settings-view";
import { createSetupReporter } from "../setup/setup-reporting";
import { chooseOnOverview } from "../status/overview-controls";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

// `bun life settings`: his settings from a shell, run by his own sessions on his words (`--said`), never by a registered agent
// (`host/cli.ts` refuses `set`, `reset`, `mac-step` and `setup-report` under the agents' mark (`UNDER_AGENT_ENV`), and the send guard does in an agent's
// shell). Setup (Life.app's window, Windows' page) runs `set` with `--setup`. No verb prints settings.json as it stands.

/** The only settings written by Mac and Windows setup; no ordinary setting bypasses his words or confirmation. */

const typedValueOf = (typed: string): unknown => {
  try {
    return JSON.parse(typed);
  } catch {
    return typed;
  }
};

function pairsOf(positionals: string[]) {
  return positionals.length === 0 || positionals.length % 2
    ? undefined
    : Array.from({ length: positionals.length / 2 }, (_, i) => ({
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
  addSub(cmd, "setup-report <fields...>", slot, (fields: string[]) =>
    refusingCommand(() => printJson(createSetupReporter().mac(fields)))
  );
  addSub(cmd, "mac-step <step>", slot, (step: string) =>
    refusingCommand(async () => printJson(await openMacSetupStep(step)))
  );
  // Setup's never sleep step: `grant` asks for his password once on the Mac (macOS' sudoers rule); `revoke` lifts never
  // sleep and removes the rule. Never under an agent (`OWNER_WRITES`).
  addSub(cmd, "never-sleep <grant|lift|revoke>", slot, (act: string) =>
    refusingCommand(async () => {
      if (act === "grant") {
        return printJson({ granted: await hostPlatform.power.grant() });
      }
      if (act === "lift") {
        // His Quit: Life's own hold goes before the watcher that guards it stops.
        return printJson({ lifted: await liftNeverSleep() });
      }
      if (act === "revoke") {
        await hostPlatform.power.revoke();
        return printJson({ revoked: true });
      }
      throw notDone("never-sleep takes grant, lift or revoke.");
    })
  );
  addSub(cmd, "unlock <install|remove>", slot, (act: string) =>
    refusingCommand(async () => {
      // His Mac step: macOS' own admin prompt, on the Mac (`host/platform/unlock-mac.ts`).
      if (act === "install") {
        const o = await installUnlock();
        return printJson({ declined: o.isDeclined, installed: o.done });
      }
      if (act === "remove") {
        const o = await removeUnlock();
        return printJson({ declined: o.isDeclined, removed: o.done });
      }
      throw notDone("unlock takes install or remove.");
    })
  );
  // One choice of a panel's control in Life's window, by the ids its answer gave; `--confirmed` once he said yes there.
  addSub(
    cmd,
    "choose <control> <choice>",
    slot,
    (control: string, choice: string, opts: { confirmed?: boolean }) =>
      refusingCommand(async () =>
        printJson(
          await chooseOnOverview(control, choice, opts.confirmed === true)
        )
      ),
    { options: ["--confirmed"] }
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
