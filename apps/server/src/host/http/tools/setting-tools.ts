import { z } from "zod";
import { notDone } from "../../../core/refused";
import { SettingChange } from "../../../wire/settings/setting-definitions";
import {
  changeSetting,
  readSettingsView,
  SettingsQuery,
} from "../../settings/settings-gate";
import { openMacStep } from "../../setup/mac-steps";
import { connectorTool } from "../mcp-tool";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// His settings (`wire/settings/setting-definitions.ts`): read whole or by section (`read_settings`, the connector's and the main
// session's), and changed through the gate's one writer (`change_setting`: his token, his tap on the screen included,
// or the main session on his words).

export const READ_SETTINGS = connectorTool({
  access: "read",
  input: SettingsQuery,
  name: "read_settings",
  run: async (q, caller) => {
    const view = await readSettingsView(q);
    if (!caller.isBudgeted || q.key !== undefined) {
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
      "`macStep` (`{id, status}`): the Mac step that sets it up. Also `macSteps` (each `{id, section, label, caption, status, canOpen}`, status `done`, `needed`, `waiting` or `broken`; open one with `open_mac_setup_step`; completed setup-page steps stay reopenable when `canOpen`) with `macStepWords`, the words their rows share,",
      "`agentPostRepos` (with Agents, read-only; changed via `bun life send-guard repos`), `profile` (with Profile: `{called, about, mayKeep, goals: [{number, text, projects}], languages}` from `truth/`; on the reads surface only when `section` is `profile`), and `pairedApps` (each `{client, name, agent, isPhone}`; `revoke_paired_app`). `section` or `key` narrows it. Change one with `change_setting`.",
    ].join(" "),
  ],
  surfaces: ["connector", "reads"],
  versioned: true,
});

/**
 * His settings changed through the gate (`changeSetting`): his tap in his app (no `said`; `confirmed` after its "Are you
 * sure?") or his words, the connector's and the main session's on his words of this ask. A change of his phone's own
 * (`phone.*`) is a `setting` act too: his phone reads them again and carries it out.
 */
export const CHANGE_SETTING = sharedWrite({
  access: "reversible",
  agentTool: {
    fields: { said: z.string().min(1).max(2000) },
    omit: ["confirmed"],
  },
  allowedAgentRoles: ["main"],
  input: z.object({
    changes: z
      .array(SettingChange)
      .max(20)
      .default([])
      .describe("Each `{key, value}`; `value` null puts its default back"),
    confirmed: z
      .boolean()
      .optional()
      .describe('Verified phone only: his tap on "Are you sure?" in his app'),
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; required except for a verified phone tap"
      ),
  }),
  isHisOnly: true,
  name: "change_setting",
  run: async ({ changes, confirmed, said }, caller) => {
    const authorization = writeAuthorizationOf(caller, said, confirmed);
    if (changes.length === 0) {
      throw notDone("name a setting in `changes`.");
    }
    const now = await changeSetting(
      changes,
      authorization.words,
      authorization.from,
      authorization.confirmed,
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
        'His phone\'s own settings (`phone.*`) change the same way; his phone carries one out when the answer reaches it. His mode (`prepare`, `tell`, `out`) or how loud every push is (`quiet`, `interrupt`) is `apply_owner_instruction` with `scope: "all"`, never this.',
        "The send guard, a send only as the exact draft he tapped, what leaves the Mac and his keys are never settings. Returns each setting changed as it now stands, with its default.",
      ].join(" "),
  ],
});

export const SETTING_TOOLS = [READ_SETTINGS];

// A Mac step opened on his Mac (`openMacStep`), his token only: Mac setup is one of his settings. It never takes a key or a
// sign-in: those are Mac steps, taken on the Mac.
/** His ask to open a Mac step on his Mac: changes nothing itself. */
export const OPEN_MAC_STEP = sharedWrite({
  access: "reversible",
  agentTool: { fields: { said: z.string().min(1).max(2000) } },
  allowedAgentRoles: ["main"],
  input: z.object({
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; required except for a verified phone tap"
      ),
    step: z
      .string()
      .min(1)
      .max(100)
      .describe("A Mac step's `id`, as `read_settings`' `macSteps` give it"),
  }),
  isHisOnly: true,
  name: "open_mac_setup_step",
  run: async ({ said, step }, caller) => {
    writeAuthorizationOf(caller, said);
    const opened = await openMacStep(step);
    caller.acted({ kind: "done" });
    return opened;
  },
  says: [
    "Open a Mac step on his Mac.",
    "Open one Mac step on his Mac: `step`, a step's `id` as `read_settings`' `macSteps` give it (with its status: `done`, `needed`, `waiting`, `broken`). Its pane opens there (Life's setup window, or System Settings for a permission) with a notification, in case his Mac is locked; the step then reads `waiting` until its status changes. It changes nothing itself: he takes the key or sign-in on his Mac. Never take a key, a password or a sign-in in words: say it is a Mac step and open it. Returns `{id, status}`.",
  ],
});
