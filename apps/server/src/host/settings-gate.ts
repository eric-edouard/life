import { z } from "zod";
import { off } from "../core/outputs";
import { type OwnerChangeFrom, recordOwnerChange } from "../core/owner-changes";
import {
  changeRulesOf,
  controlOf,
  SETTING_DEFINITIONS,
  SETTING_SECTIONS,
  type SettingDefinition,
  settingDefinitionOf,
  settingsWithOf,
  settingValueOf,
} from "../core/setting-definitions";
import { readSettings, rereadSettings, setSettings } from "../core/settings";
import { readLedger } from "../memory/memory-files";
import { autoAddOffOf, setAutoAdd } from "./change-todo-item";

// The gate: his one way to change a setting, from every door (the screen, Ask Life, `bun life settings`, setup and a
// card), and the one read of them all. It looks each key up on the list (`SETTING_DEFINITIONS`), checks the value and
// the setting's rules, hands it to its store's one writer, and keeps one owner change per key.

/** One change: a setting's key and its new value; `null` puts its default back. */
export const SettingChange = z
  .object({ key: z.string().min(1), value: z.unknown() })
  .strict();
export type SettingChange = z.infer<typeof SettingChange>;

/** His "Are you sure?": the screen's tap, his answer to a card, or the terminal's `--yes`. */
export const SettingConfirmed = z
  .object({ by: z.enum(["card", "tap", "yes-flag"]) })
  .strict();
export type SettingConfirmed = z.infer<typeof SettingConfirmed>;

/** The keys to name when `key` is none: its section's, by its first part, else every one. */
function keysNear(key: string) {
  const [first] = key.split(".");
  const near = SETTING_DEFINITIONS.filter((d) => d.key.split(".")[0] === first);
  return (near.length > 0 ? near : SETTING_DEFINITIONS)
    .map((d) => d.key)
    .join(", ");
}

/** `change` checked against its definition: the definition and the value as it will be kept. */
function checkedOf({ key, value }: SettingChange) {
  const def = settingDefinitionOf(key);
  if (!def) {
    throw new Error(
      `Not done: no setting \`${key}\`. Settings: ${keysNear(key)}.`
    );
  }
  if (value === null || value === undefined) {
    return { def, value: null };
  }
  const parsed = def.value.safeParse(value);
  if (!parsed.success) {
    throw new Error(
      `Not done: \`${key}\` takes ${z.prettifyError(parsed.error)}`
    );
  }
  return { def, value: parsed.data };
}

/** A value as the owner changes say it: none is "not set". */
const shownOf = (v: unknown) =>
  v === null || v === undefined ? "not set" : JSON.stringify(v);

/** Whether the auto-add permission is on now, from the ledger. */
const readIsAutoAddOn = async () => !autoAddOffOf(await readLedger());

/** A setting's value now, as he reads it. */
const valueNowOf = async (def: SettingDefinition) =>
  def.store === "ledger"
    ? readIsAutoAddOn()
    : settingValueOf(def, readSettings());

/**
 * His change to one or more settings, from `from`, allowed by `allowedBy` (his words, his tap, his answer). Refused,
 * changing nothing, when a key is not a setting, a value does not fit, a `typed` setting comes on spoken words, or a
 * change that needs his confirm comes without it, or a `phone` setting from any door but his phone's app (`isHisPhone`). Settings.json changes are written at once, in one whole write; then
 * one owner change per key. Returns each setting as it now stands, with its default.
 */
export async function changeSetting(
  changes: readonly SettingChange[],
  allowedBy: string,
  from: OwnerChangeFrom,
  confirmed?: SettingConfirmed,
  isHisPhone = false
) {
  if (changes.length === 0) {
    throw new Error("Not done: name a setting to change.");
  }
  const checked = changes.map(checkedOf);
  const before = await Promise.all(checked.map(({ def }) => valueNowOf(def)));
  checked.forEach(({ def, value }, i) => {
    const rules = changeRulesOf(def, before[i], value);
    if (rules.has("typed") && from === "spoken") {
      throw new Error(
        `Not done: \`${def.key}\` changes only on typed words or a tap; ask him to type it or change it in Settings.`
      );
    }
    if (rules.has("phone") && !isHisPhone) {
      throw new Error(
        `Not done: \`${def.key}\` changes only on his phone: Settings → Messaging.`
      );
    }
    if (rules.has("confirm") && !confirmed) {
      throw new Error(
        `Not done: \`${def.key}\` needs his "Are you sure?" first: his tap in Settings, or \`--yes\` in the terminal.`
      );
    }
    if (def.store === "ledger" && off("todoList")) {
      throw new Error(`Not done: ${off("todoList")}`);
    }
  });
  const inFile = checked.filter(({ def }) => def.store === "settings");
  if (inFile.length > 0) {
    setSettings((now) => {
      const next = inFile.reduce<Record<string, unknown>>(
        (all, { def, value }) => settingsWithOf(all, def, value),
        now
      );
      // A part gone from `next` is removed (null), not kept from `now`.
      return Object.fromEntries(
        Object.keys({ ...now, ...next }).map((k) => [k, next[k] ?? null])
      );
    });
    rereadSettings();
  }
  // One ledger setting today (`autoAdd`): its lines append in order.
  await Promise.all(
    checked
      .filter(({ def }) => def.store === "ledger")
      .map(({ def, value }) =>
        setAutoAdd(Boolean(value ?? def.default), allowedBy)
      )
  );
  const after = await Promise.all(checked.map(({ def }) => valueNowOf(def)));
  checked.forEach(({ def, value }, i) => {
    const was = shownOf(before[i]);
    recordOwnerChange({
      act: "setting",
      allowedBy,
      from,
      ref: def.key,
      what:
        value === null
          ? `${def.key} reset to default ${shownOf(def.default)} (was ${was})`
          : `${def.key} set to ${shownOf(after[i])} (was ${was})`,
    });
  });
  return checked.map(({ def }, i) => ({
    default: def.default,
    key: def.key,
    value: after[i],
  }));
}

/** What a settings read shows: a section's, or one key's; none, every setting. */
export const SettingsQuery = z
  .object({
    key: z.string().optional().describe("One setting, by its key"),
    section: z
      .enum(SETTING_SECTIONS.map((s) => s.id) as [string, ...string[]])
      .optional()
      .describe("Only this section's settings"),
  })
  .strict();

/**
 * His settings as the screen, Ask Life and the terminal read them: per setting its key, words, section, choices, how
 * it is drawn (`controlOf`), default, value now, whether it differs from the default, and its rules; the sections in
 * the screen's order.
 */
export async function readSettingsView(q: z.infer<typeof SettingsQuery> = {}) {
  const defs = SETTING_DEFINITIONS.filter(
    (d) =>
      (q.key === undefined || d.key === q.key) &&
      (q.section === undefined || d.section === q.section)
  );
  if (q.key !== undefined && defs.length === 0) {
    throw new Error(
      `Not done: no setting \`${q.key}\`. Settings: ${keysNear(q.key)}.`
    );
  }
  const settings = await Promise.all(
    defs.map(async (d) => {
      const value = await valueNowOf(d);
      return {
        caption: d.caption,
        choices: d.choices,
        control: controlOf(d),
        default: d.default,
        info: d.info,
        isChanged: JSON.stringify(value) !== JSON.stringify(d.default),
        key: d.key,
        label: d.label,
        rules: d.rules,
        section: d.section,
        unit: d.unit,
        value,
      };
    })
  );
  return {
    sections: SETTING_SECTIONS.filter((s) =>
      defs.some((d) => d.section === s.id)
    ),
    settings,
  };
}
