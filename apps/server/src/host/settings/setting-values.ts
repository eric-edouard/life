import { z } from "zod";

import { off } from "../../core/outputs";
import type { Settings } from "../../core/settings";
import { RecordingChoice, settings } from "../../core/settings";
import { readLedger } from "../../memory/ledger/read-ledger";
import { call } from "../../voice-server/voice-server-call";
import type { AutomationParts } from "../../wire/settings/automation-level";
import {
  AUTOMATION_LEVELS,
  automationLevelOf,
  levelChangesOf,
} from "../../wire/settings/automation-level";
import type { SettingDefinition } from "../../wire/settings/setting-definitions";
import {
  changeRulesOf,
  RECORDING_CHOICE_KEYS,
  SETTING_DEFINITIONS,
  settingDefinitionOf,
  settingValueOf,
} from "../../wire/settings/setting-definitions";
import { autoAddOffOf } from "../acts/change-todo-item";

// What his settings are now, whatever stores them: settings.json, the ledger or the voice server. The writer
// (`settings-gate.ts`) and the screen's read (`setup/settings-view.ts`) both read them here.

/** The keys to name when `key` is none: its section's, by its first part, else every one. */
export function keysNear(key: string) {
  const [first] = key.split(".");
  const near = SETTING_DEFINITIONS.filter((d) => d.key.split(".")[0] === first);
  return (near.length > 0 ? near : SETTING_DEFINITIONS)
    .map((d) => d.key)
    .join(", ");
}

export const autoAddReason = (defs: readonly SettingDefinition[]) =>
  defs.some((d) => d.store === "ledger")
    ? autoAddOffOf(readLedger())
    : undefined;

/** The four settings an automation level is, as they read now. */
export const automationPartsNow = (current: Settings): AutomationParts => {
  const isOnNow = (key: string) => {
    const def = settingDefinitionOf(key);
    return def !== undefined && settingValueOf(def, current) === true;
  };
  return {
    agentService: isOnNow("agentService"),
    "agentService.requestedWorkSince": isOnNow(
      "agentService.requestedWorkSince"
    ),
    autoAdd: autoAddReason(SETTING_DEFINITIONS) === undefined,
    "messaging.agentReplies": isOnNow("messaging.agentReplies"),
  };
};

/** The automation level as his screen reads it: which one stands, and what each sets. */
export function readAutomation(current: Settings) {
  const now = automationPartsNow(current);
  const hasTodoApp = off("todoList") === undefined;
  return {
    level: automationLevelOf(now, hasTodoApp),
    levels: AUTOMATION_LEVELS.map(({ id, label, parts }) => ({
      id,
      label,
      // Whether choosing it asks "Are you sure?" first, by its parts' own rules.
      needsConfirm: levelChangesOf(id, now, hasTodoApp).some(
        ({ key, value }) => {
          const def = settingDefinitionOf(key);
          return (
            def !== undefined &&
            changeRulesOf(def, !(value === true), value).has("confirm")
          );
        }
      ),
      parts,
    })),
    needsTodoApp: !hasTodoApp,
  };
}

/** The voice server's switch a voice setting is: its key's last part. */
export const switchOf = (key: string) => {
  const last = key.split(".").at(-1);
  if (last === undefined) {
    throw new Error(`Not done: no voice switch in \`${key}\`.`);
  }
  return last;
};

/** The voice server's settings now, by key; none when it doesn't answer. */
async function readVoiceSettings(): Promise<
  Record<string, unknown> | undefined
> {
  const switchesSchema = z.record(z.string(), z.unknown());
  const vocabularySchema = z.object({ terms: z.array(z.string()) });
  try {
    const [switches, vocabulary] = await Promise.all([
      call("/switches", { timeoutS: 10 }),
      call("/vocabulary", { timeoutS: 10 }),
    ]);
    return {
      ...switchesSchema.parse(switches),
      vocabulary: vocabularySchema.parse(vocabulary).terms,
    };
  } catch {
    return undefined;
  }
}

/**
 * What he keeps of what the pendant hears, as the voice server holds it (`choice` null: he never chose, and everything is
 * kept), and what this computer lacks to keep only his conversations.
 */
export const RecordingChoiceNow = z.object({
  choice: RecordingChoice.nullable(),
  myConversationsNeeds: z.enum(["nothing", "local_speech", "owner_voice"]),
});
export const readRecordingChoice = async () =>
  RecordingChoiceNow.parse(await call("/recording-choice", { timeoutS: 10 }));

/** `defs`' values now, as he reads them; a voice setting's is `null` while the voice server doesn't answer. */
export async function readValuesNow(
  defs: readonly SettingDefinition[],
  current: Settings = settings(),
  reason = autoAddReason(defs) ?? null
) {
  const isChoice = (d: SettingDefinition) => d.key in RECORDING_CHOICE_KEYS;
  const [voice, recording] = await Promise.all([
    defs.some((d) => d.store === "voice" && !isChoice(d))
      ? readVoiceSettings()
      : undefined,
    defs.some(isChoice)
      ? readRecordingChoice().catch(() => undefined)
      : undefined,
  ]);
  return defs.map((def) => {
    if (def.store === "ledger") {
      return reason === null;
    }
    const part = RECORDING_CHOICE_KEYS[def.key];
    if (part !== undefined) {
      return recording ? (recording.choice?.[part] ?? def.default) : null;
    }
    if (def.store === "voice") {
      return voice?.[switchOf(def.key)] ?? null;
    }
    return settingValueOf(def, current);
  });
}
