import { z } from "zod";
import { SettingChange } from "../../../core/setting-definitions";
import {
  changeSetting,
  readSettingsView,
  SettingsQuery,
} from "../../settings-gate";
import { connectorTool } from "../mcp-tool";
import { connectorWriteOf, sharedWrite } from "./shared-write";

// His settings (`core/setting-definitions.ts`): read whole or by section (`read_settings`, the connector's and the main
// session's), and changed through the gate's one writer (`change_setting`: his token, his tap on the screen included,
// or the main session on his words).

export const READ_SETTINGS = connectorTool({
  access: "read",
  input: SettingsQuery,
  name: "read_settings",
  run: async (q, caller) => {
    const view = await readSettingsView(q);
    if (caller.server.mode !== "reads" || q.key !== undefined) {
      return view;
    }
    const { profile, ...rest } = view;
    return {
      ...rest,
      ...(q.section === "profile" && profile ? { profile } : {}),
      settings: view.settings.map(({ info: _, ...s }) => s),
    };
  },
  says: [
    "His settings as they stand, by section (JSON): each one's key, words, value, default and rules.",
    [
      "His settings as they stand now (JSON): `sections`, in the screen's order (`id`, `title`); `settings`, each with `key`, `label`, `caption`, `section`, `choices` (each `{label, value}`), `control` (how his screen draws it: `kind` pills, switch, stepper or number with `min` and `max`, text, date, list, multi with `options`, or page with an `editor` tree (object fields, map, list, union or scalar choices)),",
      "`unit` (a number's word, `word`, shown before it when `isBefore`), `default`, `value`, `isChanged` (it differs from its default), `isUnavailable` (the voice server did not answer; do not draw Off or Reset),",
      '`rules` (`typed`: never on spoken words; `confirm`: only after his "Are you sure?"; `disable`: confirmed when turning off; `leaves`: typed, and confirmed when it widens what leaves the Mac; `phone`: only from the app on his phone; `developer`) and `info` (`title`, `what`, `effect`, `default`, `note`: what to tell him about it; omitted on the reads surface unless `key` is given).',
      "`macStep` (`{id, status}`): the Mac step that sets it up. Also `macSteps` (each `{id, section, label, caption, status, canOpen}`, status `done`, `needed`, `waiting` or `broken`; open one with `open_mac_step`; completed setup-page steps stay reopenable when `canOpen`) with `macStepWords`, the words their rows share,",
      "`agentPostRepos` (with Agents, read-only; changed via `bun life send-guard repos`), `profile` (with Profile: `{called, about, mayKeep, goals: [{number, text, projects}], languages}` from `truth/`; on the reads surface only when `section` is `profile`), and `pairedApps` (each `{client, name, agent, isPhone}`; `revoke_paired_app`). `section` or `key` narrows it. Change one with `change_setting`.",
    ].join(" "),
  ],
  surfaces: ["connector", "reads"],
});

/**
 * His settings changed through the gate (`changeSetting`): his tap in his app (no `said`; `confirmed` after its "Are you
 * sure?") or his words, the connector's and the main session's on his words of this ask. A change of his phone's own
 * (`phone.*`) is a `setting` act too: his phone reads them again and carries it out.
 */
export const CHANGE_SETTING = sharedWrite({
  access: "reversible",
  door: {
    fields: { said: z.string().min(1).max(2000) },
    omit: ["confirmed"],
  },
  doorRoles: ["main"],
  input: z.object({
    changes: z
      .array(SettingChange)
      .max(20)
      .default([])
      .describe("Each `{key, value}`; `value` null puts its default back"),
    confirmed: z
      .boolean()
      .optional()
      .describe('His tap on "Are you sure?" in his app'),
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; left out: his tap in his app"
      ),
  }),
  isHisOnly: true,
  name: "change_setting",
  run: async ({ changes, confirmed, said }, caller) => {
    if (said !== undefined) {
      caller.hisWords(said);
    }
    if (changes.length === 0) {
      throw new Error("Not done: name a setting in `changes`.");
    }
    const words = caller.isSpoken(said ?? "") ? "spoken" : "typed";
    const from = said === undefined ? "tap" : words;
    const now = await changeSetting(
      changes,
      said ?? "his tap in his app",
      from,
      confirmed && said === undefined ? { by: "tap" } : undefined,
      caller.isHisPhone
    );
    caller.acted({ kind: "done" });
    if (changes.some((c) => c.key.startsWith("phone."))) {
      caller.acted({ kind: "setting" });
    }
    return now;
  },
  says: [
    "On his word or his tap: change his settings, each `{key, value}` (`null`: its default). Keys, values and rules: `read_settings`.",
    () =>
      [
        'Change his settings: `changes`, each `{key, value}` of a setting `read_settings` lists, `value` as its `value` reads there (`null` puts its default back; say the new value and its default). A key not listed or a value that does not fit is refused, changing nothing. `typed` settings never change on spoken words; `confirm` ones (and a `leaves` one widening what leaves the Mac or a path Life runs) only after his "Are you sure?": his tap in his app (`confirmed`) or `--yes` in the terminal.',
        'His phone\'s own settings (`phone.*`) change the same way; his phone carries one out when the answer reaches it. His mode (`prepare`, `tell`, `out`) or how loud every push is (`quiet`, `interrupt`) is `record_instruction` with `scope: "all"`, never this.',
        "The send guard, a send only as the exact draft he tapped, what leaves the Mac and his keys are never settings. Returns each setting changed as it now stands, with its default.",
      ].join(" "),
  ],
});

export const SETTING_TOOLS = [READ_SETTINGS, connectorWriteOf(CHANGE_SETTING)];
