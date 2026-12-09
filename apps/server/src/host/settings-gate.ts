import { z } from "zod";
import { MAC_STEP_WORDS } from "../core/mac-step-catalog";
import { off } from "../core/outputs";
import { type OwnerChangeFrom, recordOwnerChange } from "../core/owner-changes";
import {
  changeRulesOf,
  controlOf,
  SETTING_DEFINITIONS,
  type SettingChange,
  type SettingDefinition,
  settingDefinitionOf,
  settingsWithOf,
  settingValueOf,
} from "../core/setting-definitions";
import { SETTING_SECTIONS } from "../core/setting-sections";
import { readSettings, rereadSettings, setSettings } from "../core/settings";
import { readLedger } from "../memory/memory-files";
import { dayNow } from "../memory/zones";
import {
  call,
  voiceServerMissing,
  writeVoiceServer,
} from "../sources/voice-server/voice-server-call";
import { autoAddOffOf, setAutoAdd } from "./change-todo-item";
import { readPairedApps } from "./http/oauth";
import { macStepsOf, readMacStepStatuses } from "./mac-steps";

// The gate: his one way to change a setting, from every door (the screen, Ask Life, `bun life settings`, setup and a
// card), and the one read of them all. It looks each key up on the list (`SETTING_DEFINITIONS`), checks the value and
// the setting's rules, hands it to its store's one writer, and keeps one owner change per key.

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

/** The voice server's switch a voice setting is: its key's last part. */
const switchOf = (key: string) => key.split(".").at(-1) as string;

/** The voice server's settings now, by key; none when it doesn't answer. */
async function readVoiceSettings(): Promise<
  Record<string, unknown> | undefined
> {
  try {
    const [switches, vocabulary] = await Promise.all([
      call("/switches", { timeoutS: 10 }) as Promise<Record<string, unknown>>,
      call("/vocabulary", { timeoutS: 10 }) as Promise<{ terms: string[] }>,
    ]);
    return { ...switches, vocabulary: vocabulary.terms };
  } catch {
    return undefined;
  }
}

/** `defs`' values now, as he reads them; a voice setting's is `null` while the voice server doesn't answer. */
async function valuesNowOf(defs: readonly SettingDefinition[]) {
  const voice = defs.some((d) => d.store === "voice")
    ? await readVoiceSettings()
    : undefined;
  const settings = readSettings();
  return Promise.all(
    defs.map((def) => {
      if (def.store === "ledger") {
        return readIsAutoAddOn();
      }
      if (def.store === "voice") {
        return voice?.[switchOf(def.key)] ?? null;
      }
      return settingValueOf(def, settings);
    })
  );
}

/** Voice's engines: `engine` is written there too when it is one of them and voice is set up (setup's AI comes first). */
const VOICE_ENGINES: unknown[] = ["claude", "codex"];

/**
 * What the voice server is told for `checked`: its own settings, the transcriber pin, and `engine` when voice runs it.
 * Written before settings.json, so a voice server that refuses changes nothing.
 */
async function writeVoice(
  checked: { def: SettingDefinition; value: unknown }[]
) {
  const switches: Record<string, unknown> = {};
  let terms: unknown;
  for (const { def, value } of checked) {
    const v = value ?? def.default;
    if (def.key === "vocabulary") {
      terms = v;
    } else if (def.store === "voice") {
      switches[switchOf(def.key)] = v;
    } else if (def.key === "voice.transcriber" && v !== null) {
      switches.transcriber = v;
    } else if (
      def.key === "engine" &&
      VOICE_ENGINES.includes(v) &&
      !voiceServerMissing()
    ) {
      switches.engine = v;
    }
  }
  try {
    if (Object.keys(switches).length > 0) {
      await writeVoiceServer({
        body: switches,
        method: "PUT",
        path: "/switches",
        timeoutS: 10,
      });
    }
    if (terms !== undefined) {
      await writeVoiceServer({
        body: { terms },
        method: "PUT",
        path: "/vocabulary",
        timeoutS: 10,
      });
    }
  } catch (e) {
    throw new Error(
      `Not done: the voice server didn't take it (${(e as Error).message}).`,
      { cause: e }
    );
  }
}

/**
 * `changes`, with the day Photos' describing starts (`describePhotos.from`, his today) when they add the Photos source
 * and none is set: a source's default lives here, never in a setup screen (#2566).
 */
function withPhotosStartOf(changes: readonly SettingChange[]) {
  const sources = changes.find((c) => c.key === "sources")?.value;
  const now = readSettings();
  const isAdded =
    Array.isArray(sources) &&
    sources.includes("photos") &&
    !now.sources.includes("photos");
  return isAdded &&
    !now.describePhotos &&
    !changes.some((c) => c.key === "describePhotos.from")
    ? [
        ...changes,
        {
          key: "describePhotos.from",
          value: dayNow(),
        },
      ]
    : changes;
}

/**
 * His change to one or more settings, from `from`, allowed by `allowedBy` (his words, his tap, his answer). Refused,
 * changing nothing, when a key is not a setting, a value does not fit, a `typed` setting comes on spoken words, or a
 * change that needs his confirm comes without it, a `phone` setting from any door but his phone's app (`isHisPhone`),
 * or the voice server refuses its part. The voice server is written first (`writeVoice`), then settings.json's changes at
 * once, in one whole write; then one owner change per key. Returns each setting as it now stands, with its default.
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
  const checked = withPhotosStartOf(changes).map(checkedOf);
  const before = await valuesNowOf(checked.map(({ def }) => def));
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
  await writeVoice(checked);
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
  const after = await valuesNowOf(checked.map(({ def }) => def));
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
 * it is drawn (`controlOf`), default, value now, whether it differs from the default, its rules, and the Mac step that
 * sets it up with its status (`macStep`); the sections in the screen's order; the Mac steps of those sections, each with
 * its words and status, and the words every step's row shares; and, with Devices and pairing, his paired apps.
 */
export async function readSettingsView(
  q: z.infer<typeof SettingsQuery> = {},
  readStatuses = readMacStepStatuses
) {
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
  const steps = macStepsOf().filter(
    (m) =>
      (q.key === undefined && (q.section ?? m.section) === m.section) ||
      defs.some((d) => d.macStep === m.id)
  );
  const [values, statuses] = await Promise.all([
    valuesNowOf(defs),
    steps.length > 0 ? readStatuses(steps) : new Map(),
  ]);
  const settings = defs.map((d, i) => {
    const value = values[i];
    const stepStatus = d.macStep ? statuses.get(d.macStep) : undefined;
    return {
      caption: d.caption,
      choices: d.choices,
      control: controlOf(d),
      default: d.default,
      // A reset of a set one asks "Are you sure?" (`changeRulesOf`): the phone asks before it sends.
      ...(d.hasLiveDefault ? { hasLiveDefault: true } : {}),
      info: d.info,
      // A voice setting the voice server didn't answer is unknown, not changed.
      isChanged:
        !(d.store === "voice" && value === null) &&
        JSON.stringify(value) !== JSON.stringify(d.default),
      key: d.key,
      label: d.label,
      ...(d.macStep &&
        stepStatus !== undefined && {
          macStep: { id: d.macStep, status: stepStatus },
        }),
      rules: d.rules,
      section: d.section,
      unit: d.unit,
      value,
    };
  });
  const hasPairing =
    q.key === undefined &&
    (q.section ?? "devicesAndPairing") === "devicesAndPairing";
  return {
    ...(steps.length > 0 && {
      macSteps: steps.map(({ page: _, permission: __, ...m }) => ({
        ...m,
        status: statuses.get(m.id),
      })),
      macStepWords: MAC_STEP_WORDS,
    }),
    ...(hasPairing && { pairedApps: readPairedApps() }),
    sections: SETTING_SECTIONS.filter(
      (s) =>
        defs.some((d) => d.section === s.id) ||
        steps.some((m) => m.section === s.id)
    ),
    settings,
  };
}
