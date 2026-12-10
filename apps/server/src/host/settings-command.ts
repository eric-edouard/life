import { parseArgs } from "node:util";
import { settings } from "../core/settings";
import { printJson, refusingCommand } from "./cli-output";
import { openMacStep } from "./mac-steps";
import {
  changeSetting,
  readSettingsView,
  SettingsQuery,
} from "./settings-gate";

// `bun life settings`: his settings from a shell, run by his own sessions on his words (`--said`), never by a desk agent
// (`host/cli.ts` refuses `set` and `reset` under `LIFE_DESK_AGENT`, and the send guard does in an agent's shell). The
// same list and writer as the screen and Ask Life (`readSettingsView`, `changeSetting`); `--yes` is his "Are you sure?".
// Setup (Life.app's window, Windows' page) runs `set` with `--setup`: his answer there is his words and his tap. With no
// verb it prints settings.json as it stands, for setup.

/** The only settings written by Mac and Windows setup; no ordinary setting bypasses his words or confirmation. */
export const SETUP_SETTINGS = new Set([
  "backfillFrom",
  "connector.origin",
  "sources",
]);

const USAGE = `usage: bun life settings [list [<section>] | get <key> | set <key> <value> [<key> <value>]… (--said '…' [--yes] | --setup) | reset <key> --said '…' [--yes] | mac-step <step>]
  <value> is JSON (5, true, "text", ["a","b"]), or plain text; several pairs are written together`;

/** A value as typed: JSON when it parses, else the text itself. */
const typedValueOf = (typed: string) => {
  try {
    return JSON.parse(typed) as unknown;
  } catch {
    return typed;
  }
};

/** `set`'s key and value pairs, written together (mail's two addresses), or `reset`'s one key; none when malformed. */
function changesOf(verb: string, positionals: string[]) {
  if (verb === "reset" && positionals.length === 1) {
    return [{ key: positionals[0] as string, value: null }];
  }
  if (verb !== "set" || positionals.length === 0 || positionals.length % 2) {
    return;
  }
  return Array.from({ length: positionals.length / 2 }, (_, i) => ({
    key: positionals[i * 2] as string,
    value: typedValueOf(positionals[i * 2 + 1] as string),
  }));
}

/** Runs `bun life settings <verb> …`; a usage mistake prints the usage, a refusal its reason. */
export const settingsCommand = (args: string[]) =>
  refusingCommand(() => run(args));

async function run(args: string[]) {
  // The verb first, always: the desk's refusal and the send guard read it there (`OWNER_WRITES`, `host/cli.ts`).
  const [verb, ...rest] = args;
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: rest,
    options: {
      said: { type: "string" },
      setup: { type: "boolean" },
      yes: { type: "boolean" },
    },
  });
  const [key] = positionals;
  if (verb === undefined) {
    return printJson(settings());
  }
  if (verb === "list") {
    return printJson(
      await readSettingsView(SettingsQuery.parse({ section: key }))
    );
  }
  // A Mac step's pane, opened on his Mac as his phone's button does (`openMacStep`).
  if (verb === "mac-step" && key) {
    return printJson(await openMacStep(key));
  }
  if (verb === "get" && key) {
    return printJson((await readSettingsView({ key })).settings[0]);
  }
  const changes = changesOf(verb, positionals);
  if (values.setup && verb === "set" && changes) {
    if (changes.some((change) => !SETUP_SETTINGS.has(change.key))) {
      throw new Error("Not done: --setup may change only setup settings.");
    }
    return printJson(
      await changeSetting(changes, "setup", "setup", { by: "tap" })
    );
  }
  if (!(changes && values.said)) {
    console.error(USAGE);
    return 2;
  }
  return printJson(
    await changeSetting(
      changes,
      values.said,
      "terminal",
      values.yes ? { by: "yes-flag" } : undefined
    )
  );
}
