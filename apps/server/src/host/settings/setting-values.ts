import { z } from "zod";

import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { readLedger } from "../../memory/ledger/read-ledger";
import { call } from "../../sources/voice-server/voice-server-call";
import type { SettingDefinition } from "../../wire/settings/setting-definitions";
import {
  SETTING_DEFINITIONS,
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

/** `defs`' values now, as he reads them; a voice setting's is `null` while the voice server doesn't answer. */
export async function readValuesNow(
  defs: readonly SettingDefinition[],
  current: Settings = settings(),
  reason = autoAddReason(defs) ?? null
) {
  const voice = defs.some((d) => d.store === "voice")
    ? await readVoiceSettings()
    : undefined;
  return defs.map((def) => {
    if (def.store === "ledger") {
      return reason === null;
    }
    if (def.store === "voice") {
      return voice?.[switchOf(def.key)] ?? null;
    }
    return settingValueOf(def, current);
  });
}
