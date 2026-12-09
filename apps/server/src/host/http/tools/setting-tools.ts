import { z } from "zod";
import { recordOwnerChange } from "../../../core/owner-changes";
import {
  SETTING_DEFINITIONS,
  SETTING_SECTIONS,
} from "../../../core/setting-definitions";
import {
  PHONE_SETTINGS_LINE,
  PhoneSetting,
} from "../../../records/main-session-wire";
import {
  changeSetting,
  readSettingsView,
  SettingChange,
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
  run: (q) => readSettingsView(q),
  says: [
    'His settings as they stand, by section (JSON): each one\'s key, words, value, default and rules. Fields: `fetch("ask/read_settings")`.',
    [
      "His settings as they stand now (JSON): `sections`, in the screen's order (`id`, `title`); `settings`, each with `key`, `label`, `caption`, `section`, `choices` (each `{label, value}`), `control` (how his screen draws it: `kind` pills, switch, stepper or number with `min` and `max`, text, date, list, multi with `options`, or page), `unit` (a number's word, `word`, shown before it when `isBefore`), `default`, `value`, `isChanged` (it differs from its default),",
      '`rules` (`typed`: never on spoken words; `confirm`: only after his "Are you sure?"; `leaves`: typed, and confirmed when it widens what leaves the Mac; `phone`: only from the app on his phone; `developer`) and `info` (`title`, `what`, `effect`, `default`, `note`: what to tell him about it). `section` or `key` narrows it. Change one with `change_setting`.',
    ].join(" "),
  ],
  surfaces: ["connector", "reads"],
});

/** The settings' keys by section, for `change_setting`'s page; their words, values and defaults are `read_settings`'. */
const settingsLineOf = () =>
  SETTING_SECTIONS.flatMap(({ id, title }) => {
    const keys = SETTING_DEFINITIONS.filter((d) => d.section === id).map(
      (d) => `\`${d.key}\``
    );
    return keys.length === 0 ? [] : [`${title}: ${keys.join(", ")}.`];
  }).join(" ");

/**
 * His settings changed through the gate (`changeSetting`): his tap in his app (no `said`; `confirmed` after its "Are you
 * sure?") or his words, the connector's; the main session's on his words of this ask, plus one setting of his phone
 * (`phone`), which his phone applies once the answer reaches it, never on spoken words.
 */
export const CHANGE_SETTING = sharedWrite({
  access: "reversible",
  connector: { omit: ["phone"] },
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
    phone: PhoneSetting.optional(),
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
  run: async ({ changes, confirmed, phone, said }, caller) => {
    if (said !== undefined) {
      caller.hisWords(said);
    }
    const isSpoken = caller.isSpoken(said ?? "");
    if (phone && isSpoken) {
      throw new Error(
        "Not done: his phone sets a setting only from an answer in Ask Life; tell him to ask there."
      );
    }
    if (changes.length === 0 && !phone) {
      throw new Error("Not done: name a setting in `changes`.");
    }
    const words = isSpoken ? "spoken" : "typed";
    const from = said === undefined ? "tap" : words;
    const now =
      changes.length > 0
        ? await changeSetting(
            changes,
            said ?? "his tap in his app",
            from,
            confirmed && said === undefined ? { by: "tap" } : undefined,
            caller.isHisPhone
          )
        : [];
    if (changes.length > 0) {
      caller.acted({ kind: "done" });
    }
    if (!phone) {
      return now;
    }
    caller.acted({ kind: "setting", ...phone });
    recordOwnerChange({
      act: "setting",
      allowedBy: said ?? "",
      from,
      ref: `phone.${phone.key}`,
      what: `his phone's ${phone.key} set to ${JSON.stringify(phone.value)}, applied by his phone`,
    });
    return {
      phone: "Goes to his phone with your answer, which applies it.",
      settings: now,
    };
  },
  says: [
    'His token only, on his word or his tap: change his settings, each `{key, value}` (`null`: its default). Keys, values and rules: `read_settings`; each field: `fetch("ask/change_setting")`.',
    () =>
      [
        'Change his settings: `changes`, each `{key, value}` of a setting `read_settings` lists, `value` as its `value` reads there (`null` puts its default back; say the new value and its default). A key not listed or a value that does not fit is refused, changing nothing. `typed` settings never change on spoken words; `confirm` ones (and a `leaves` one widening what leaves the Mac or a path Life runs) only after his "Are you sure?": his tap in his app (`confirmed`) or `--yes` in the terminal.',
        `His settings (each one's words, value, default and rules: \`read_settings\`): ${settingsLineOf()}`,
        `Ask Life only: one setting of his phone (\`phone\`, \`{key, value}\`: ${PHONE_SETTINGS_LINE}), which his phone applies when the answer reaches it; never on words spoken to Life. His mode (\`prepare\`, \`tell\`, \`out\`) or how loud every push is (\`quiet\`, \`interrupt\`) is \`record_instruction\` with \`scope: "all"\`, never this.`,
        "The send guard, a send only as the exact draft he tapped, what leaves the Mac and his keys are never settings. Returns each setting changed as it now stands, with its default; with `phone`, what his phone does.",
      ].join(" "),
  ],
});

export const SETTING_TOOLS = [READ_SETTINGS, connectorWriteOf(CHANGE_SETTING)];
