import { Command } from "commander";

import { clock } from "../../core/clock";
import {
  MacUsageEvent,
  reportToDeveloper,
  UiFailureEvent,
} from "../../core/developer-reporting";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { settings } from "../../core/settings";
import { hostPlatform } from "../platform/host-platform";
import { liftNeverSleep, readHostPower } from "../platform/never-sleep";
import { withKeptSounds } from "../settings/kept-sounds";
import { changeMacSleep, changeSetting } from "../settings/settings-gate";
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
  if (positionals.length === 0 || positionals.length % 2 !== 0) {
    return undefined;
  }
  const pairs: { key: string; value: unknown }[] = [];
  for (let i = 0; i + 1 < positionals.length; i += 2) {
    const key = positionals[i];
    const value = positionals[i + 1];
    if (key !== undefined && value !== undefined) {
      pairs.push({ key, value: typedValueOf(value) });
    }
  }
  return pairs;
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
  // Post-setup UI failure/retry report from Life.app (`reporting.diagnostics`). Refused under agents (`OWNER_WRITES`).
  addSub(cmd, "report-failure <fields...>", slot, (fields: string[]) =>
    refusingCommand(() => {
      const [start, surface, action, attemptRaw, prevSurface] = fields;
      const at = Number(start);
      if (
        fields.length < 4 ||
        fields.length > 5 ||
        !Number.isSafeInteger(at) ||
        at < 0 ||
        at > clock().getTime()
      ) {
        return printJson("invalid");
      }
      const attempt = Number(attemptRaw);
      const parsed = UiFailureEvent.safeParse({
        event: "ui_failure",
        surface,
        action,
        attempt,
        ...(prevSurface !== undefined && prevSurface !== ""
          ? { prevSurface }
          : {}),
        platform: hostPlatform.resticPlatform === "win32" ? "windows" : "macos",
      });
      if (!parsed.success) {
        return printJson("invalid");
      }
      reportToDeveloper(LIFE_STATE_DIR, parsed.data, at);
      return printJson("ok");
    })
  );
  // Post-setup usage telemetry from Life.app (`reporting.analytics`). Refused under agents (`OWNER_WRITES`).
  addSub(
    cmd,
    "report-usage <json> [start]",
    slot,
    (raw: string, start?: string) =>
      refusingCommand(() => {
        const at = Number(start);
        if (!Number.isSafeInteger(at) || at < 0 || at > clock().getTime())
          return printJson("invalid");
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          return printJson("invalid");
        }
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          return printJson("invalid");
        }
        const hostOs =
          hostPlatform.resticPlatform === "win32" ? "windows" : "macos";
        const parsed = MacUsageEvent.safeParse(
          "platform" in body ? body : { ...body, platform: hostOs }
        );
        if (!parsed.success || parsed.data.platform !== hostOs) {
          return printJson("invalid");
        }
        reportToDeveloper(LIFE_STATE_DIR, parsed.data, at);
        return printJson("ok");
      })
  );
  addSub(cmd, "mac-step <step>", slot, (step: string) =>
    refusingCommand(async () => printJson(await openMacSetupStep(step)))
  );
  // Only the closed-lid choice may request administrator approval. `revoke` lifts never
  // sleep and removes the rule. Never under an agent (`OWNER_WRITES`).
  addSub(
    cmd,
    "never-sleep <status|plugged-in|closed-lid|off|lift|revoke>",
    slot,
    (act: string) =>
      refusingCommand(async () => {
        if (act === "status") {
          return printJson(await readHostPower());
        }
        if (act === "plugged-in" || act === "closed-lid" || act === "off") {
          if (act === "closed-lid") {
            const now = await hostPlatform.power.read();
            if (
              now.hasBattery !== true ||
              (!now.isGranted && !(await hostPlatform.power.grant()))
            ) {
              return printJson({ granted: false });
            }
          }
          await changeMacSleep(act);
          return printJson({ granted: true });
        }
        if (act === "lift") {
          // His Quit: Life's own hold goes before the watcher that guards it stops.
          return printJson({ lifted: await liftNeverSleep() });
        }
        if (act === "revoke") {
          await hostPlatform.power.revoke();
          return printJson({ revoked: true });
        }
        throw notDone(
          "never-sleep takes status, plugged-in, closed-lid, off, lift or revoke."
        );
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
        if (opts.setup === true) {
          if (changes.some((change) => !SETUP_SETTINGS.has(change.key))) {
            throw new Error(
              "Not done: --setup may change only setup settings."
            );
          }
          const result = await changeSetting(changes, "setup", "setup", {
            by: "tap",
            onSetupStarted: (id) => createSetupReporter().started(id),
          });
          return printJson(result);
        }
        if (opts.said === undefined || opts.said === "") {
          sub.outputHelp({ error: true });
          return 2;
        }
        return printJson(
          await changeSetting(
            await withKeptSounds(changes, { canReadFiles: true }),
            opts.said,
            "terminal",
            opts.yes === true ? { by: "yes-flag" } : undefined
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
            opts.yes === true ? { by: "yes-flag" } : undefined
          )
        )
      ),
    { options: ["--yes"], required: ["--said <words>"] }
  );
  return cmd;
}
