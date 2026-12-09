import { parseArgs } from "node:util";
import { readSettings, setSettings } from "../core/settings";
import {
  changeSetting,
  readSettingsView,
  SettingsQuery,
} from "./settings-gate";

// `bun life settings`: his settings from a shell, run by his own sessions on his words (`--said`), never by a desk agent
// (`host/cli.ts` refuses `set` and `reset` under `LIFE_DESK_AGENT`, and the send guard does in an agent's shell). The
// same list and writer as the screen and Ask Life (`readSettingsView`, `changeSetting`); `--yes` is his "Are you sure?".
// With no verb it prints settings.json as it stands, for setup.

const USAGE = `usage: bun life settings [list [<section>] | get <key> | set <key> <value> --said '…' [--yes] | reset <key> --said '…' [--yes]]
  <value> is JSON (5, true, "text", ["a","b"]), or plain text`;

/** A value as typed: JSON when it parses, else the text itself. */
const typedValueOf = (typed: string) => {
  try {
    return JSON.parse(typed) as unknown;
  } catch {
    return typed;
  }
};

const print = (v: unknown) => {
  console.log(JSON.stringify(v, null, 2));
  return 0;
};

/** Runs `bun life settings <verb> …`; a usage mistake prints the usage, a refusal its reason. */
export async function settingsCommand(args: string[]) {
  try {
    return await run(args);
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

async function run(args: string[]) {
  // The verb first, always: the desk's refusal and the send guard read it there (`OWNER_WRITES`, `host/cli.ts`).
  const [verb, ...rest] = args;
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: rest,
    options: { said: { type: "string" }, yes: { type: "boolean" } },
  });
  const [key, typed] = positionals;
  if (verb === undefined) {
    return print(readSettings());
  }
  // Setup's whole-part write (`settings set '<json>'`), until setup calls the verbs.
  if (verb === "set" && key?.startsWith("{")) {
    setSettings(JSON.parse(key));
    return print(readSettings());
  }
  if (verb === "list") {
    return print(await readSettingsView(SettingsQuery.parse({ section: key })));
  }
  if (verb === "get" && key) {
    return print((await readSettingsView({ key })).settings[0]);
  }
  const set =
    verb === "set" && typed !== undefined ? typedValueOf(typed) : undefined;
  const value = verb === "reset" ? null : set;
  if (!(key && values.said && value !== undefined)) {
    console.error(USAGE);
    return 2;
  }
  return print(
    await changeSetting(
      [{ key, value }],
      values.said,
      "terminal",
      values.yes ? { by: "yes-flag" } : undefined
    )
  );
}
