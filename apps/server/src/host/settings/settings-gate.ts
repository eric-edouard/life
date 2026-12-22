import { z } from "zod";

import { SECOND } from "../../core/clock";
import type { EngineChoice } from "../../core/engine";
import { isOn, off } from "../../core/outputs";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import {
  isObject,
  setSettings,
  settings,
  VoiceTranscriber,
} from "../../core/settings";
import {
  readAreaIds,
  readProjectAreas,
} from "../../memory/identity/read-truth";
import { dayNow } from "../../memory/time/zone-store";
import { SOURCES } from "../../memory/units/sources";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { writeVoiceServer } from "../../sources/voice-server/voice-server-call";
import type {
  SettingChange,
  SettingDefinition,
} from "../../wire/settings/setting-definitions";
import {
  changeRulesOf,
  settingDefinitionOf,
  settingsWithOf,
} from "../../wire/settings/setting-definitions";
import { setAutoAdd } from "../acts/change-todo-item";
import { recordOwnerChange } from "../health/owner-changes";
import {
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../health/update-checks-policy";
import { effectiveVoiceTranscriberOf } from "../platform/computer";
import { hostPlatform } from "../platform/host-platform";
import {
  cancelEmbedderModelDownload,
  retryEmbedderModelDownload,
} from "../processes/embedder-model";
import { hasVoiceJobs, voiceStart } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { clearDisplayProbes } from "./display-probes";
import { keysNear, readValuesNow, switchOf } from "./setting-values";

// The gate: his one way to change a setting, from every door (the screen, Ask Life, `bun life settings`, setup and a
// card), and the only writer; they are read in `setup/settings-view.ts`. It looks each key up on the list
// (`SETTING_DEFINITIONS`), checks the value and the setting's rules, hands it to its store's one writer, and keeps one
// owner change per key.

/** His "Are you sure?": the screen's tap, his answer to a card, or the terminal's `--yes`. */
export const SettingConfirmed = z
  .object({ by: z.enum(["card", "tap", "yes-flag"]) })
  .strict();
export type SettingConfirmed = z.infer<typeof SettingConfirmed>;

/** Refuses a scope naming none of his areas or projects of `truth/`: a typo would limit nothing. */
function unknownScopesRefused(scopes: readonly string[]) {
  const known = new Set([
    ...readAreaIds().map((a) => `area:${a}`),
    ...[...readProjectAreas().keys()].map((p) => `project:${p}`),
  ]);
  const unknown = scopes.filter((k) => !known.has(k));
  if (unknown.length > 0) {
    throw new Error(
      `Not done: ${unknown.join(", ")} is none of his areas or projects (\`read_area_page_by_area_or_project\` lists them).`
    );
  }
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
  if (key === "agentService.scopes" && isObject(parsed.data)) {
    unknownScopesRefused(Object.keys(parsed.data));
  }
  return { def, value: parsed.data };
}

/** A value as the owner changes say it: none is "not set". */
const shownOf = (v: unknown) =>
  v === null || v === undefined ? "not set" : JSON.stringify(v);

/**
 * What the voice server is told for `checked`: its own settings and `voice.transcriber` (explicit choice, or reset
 * back to `local` — never automatic cloud). Written before settings.json, so a voice server that refuses changes
 * nothing. During setup (`from === "setup"`), `setupLanguages` starts/restarts voice and reconciles switches after
 * persisting `settings.json`. `engine` is reconciled best-effort after settings.json (`reconcileVoiceSwitches`), so
 * changing it never blocks when voice is set up but stopped.
 */
async function writeVoice(
  checked: { def: SettingDefinition; value: unknown }[],
  from: OwnerChangeFrom
) {
  const switches: Record<string, unknown> = {};
  let terms: unknown;
  for (const { def, value } of checked) {
    const v = value ?? def.default;
    if (def.key === "vocabulary") {
      terms = v;
    } else if (def.store === "voice") {
      switches[switchOf(def.key)] = v;
    } else if (def.key === "voice.heyLifeTranscriber") {
      switches.heyLifeTranscriber = v;
    } else if (def.key === "voice.transcriber" && from !== "setup") {
      const transcriber = VoiceTranscriber.nullable().safeParse(v);
      switches.transcriber = effectiveVoiceTranscriberOf(
        transcriber.success ? (transcriber.data ?? undefined) : undefined
      );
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
  } catch (error) {
    throw new Error(
      `Not done: the voice server didn't take it (${error instanceof Error ? error.message : String(error)}).`,
      { cause: error }
    );
  }
}

/**
 * `changes`, with the day Photos' describing starts (`describePhotos.from`, his today) when they add the Photos source
 * and none is set: a source's default lives here, never in a setup screen (#2566).
 */
function withPhotosStartOf(changes: readonly SettingChange[], now: Settings) {
  const sources = changes.find((c) => c.key === "sources")?.value;
  const photosNames = SOURCES.filter((s) => s.photos).map((s) => s.name);
  const isAdded =
    Array.isArray(sources) &&
    photosNames.some((n) => sources.includes(n) && !now.sources.includes(n));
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

/** Enforces host capability and OpenRouter key prerequisites when changing `voice.transcriber`. */
function assertVoiceTranscriberChange(value: unknown, from: OwnerChangeFrom) {
  if (value === "hybrid" && from !== "setup" && !hostPlatform.isCapableHere()) {
    throw new Error(
      "Not done: `hybrid` needs a computer that supports local speech; use `mai` for cloud-only transcription."
    );
  }
  if ((value === "hybrid" || value === "mai") && !readOpenRouterKey()) {
    throw new Error(
      "Not done: connect OpenRouter on your Mac before turning on cloud transcription."
    );
  }
}

/** Syncs voice switches and (on speech or recognition changes outside setup) restarts voice so credentials/scope activate or revoke promptly. */
async function syncVoiceAfterSettings(
  checked: readonly { def: SettingDefinition }[],
  from: OwnerChangeFrom,
  saved: Settings
) {
  const keys = new Set(checked.map(({ def }) => def.key));
  if (keys.has("engine")) {
    await reconcileVoiceSwitches(saved, { tries: 1 });
  }
  if (keys.has("search.semanticModel")) {
    if (saved.search?.semanticModel === false) {
      cancelEmbedderModelDownload();
    } else {
      retryEmbedderModelDownload();
    }
    if (from !== "setup" && hasVoiceJobs()) {
      await voiceStart();
    }
  }
  if (
    from !== "setup" &&
    (keys.has("voice.transcriber") ||
      keys.has("voice.speakers") ||
      keys.has("voice.heyLifeTranscriber") ||
      keys.has("phone.dictation")) &&
    hasVoiceJobs()
  ) {
    const states = await voiceStart();
    if (states.server === "restarted") {
      await reconcileVoiceSwitches(saved, { tries: 5, waitMs: SECOND });
    }
  }
}

/**
 * His change to one or more settings, from `from`, allowed by `allowedBy` (his words, his tap, his answer). Refused,
 * changing nothing, when a key is not a setting, a value does not fit, a `typed` setting comes on spoken words or through an agent, or a
 * change that needs his confirm comes without it, or the voice server refuses its part. The voice server is written
 * first (`writeVoice`), then settings.json's changes at once, in one whole write; then one owner change per key.
 * Returns each setting as it now stands, with its default.
 */
export async function changeSetting(...a: Parameters<typeof changeSettingOf>) {
  return (await changeSettingOf(...a)).map(({ changed: _, ...now }) => now);
}

/** The one writer of a setting (see `changeSetting`), also saying of each whether its value moved. */
export async function changeSettingOf(
  changes: readonly SettingChange[],
  allowedBy: string,
  from: OwnerChangeFrom,
  confirmed?: SettingConfirmed,
  setupChoice?: EngineChoice
) {
  if (changes.length === 0) {
    throw new Error("Not done: name a setting to change.");
  }
  const current = settings();
  const checked = withPhotosStartOf(changes, current).map(checkedOf);
  const before = await readValuesNow(
    checked.map(({ def }) => def),
    current
  );
  for (const [i, { def, value }] of checked.entries()) {
    const rules = changeRulesOf(def, before[i], value);
    // An agent's words come from its assignment, which keeps no record of whether he typed or said them.
    if (rules.has("typed") && (from === "spoken" || from === "agent")) {
      throw new Error(
        `Not done: \`${def.key}\` changes only on typed words or a tap; ask him to type it or change it in Settings.`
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
  }
  for (const { def, value } of checked) {
    if (def.key === "voice.transcriber") {
      assertVoiceTranscriberChange(value, from);
    }
    if (
      def.key === "phone.dictation" &&
      value === "remote" &&
      readOpenRouterKey() === undefined
    ) {
      throw new Error(
        "Not done: connect OpenRouter on your Mac before turning on remote dictation."
      );
    }
    if (
      def.key === "voice.heyLifeTranscriber" &&
      value === "mai" &&
      readOpenRouterKey() === undefined
    ) {
      throw new Error(
        "Not done: connect OpenRouter on your Mac before choosing MAI for Hey Life."
      );
    }
  }
  await writeVoice(checked, from);
  const inFile = checked.filter(({ def }) => def.store === "settings");
  let saved = current;
  if (inFile.length > 0) {
    try {
      setSettings((now) => {
        const next = inFile.reduce<Record<string, unknown>>(
          (all, { def, value }) => settingsWithOf(all, def, value),
          now
        );
        // The setup command precedes sign-in. Record only intent, never credentials or a guessed model.
        // Check the latest settings under the writer lock so a concurrent manual choice wins.
        if (
          from === "setup" &&
          confirmed?.by === "tap" &&
          setupChoice !== undefined &&
          isObject(next.agentService) &&
          (now.agentService === undefined || isOn("agentService")) &&
          now.agentService?.defaultSelection === undefined
        ) {
          next.agentService = {
            ...next.agentService,
            setupProvider:
              setupChoice === "openrouter"
                ? "none"
                : setupChoice === "codex"
                  ? "codex"
                  : "claudeAgent",
          };
        }
        // A part gone from `next` is removed (null), not kept from `now`.
        return Object.fromEntries(
          Object.keys({ ...now, ...next }).map((k) => [k, next[k] ?? null])
        );
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        throw new TypeError(`Not done: ${z.prettifyError(error)}`, {
          cause: error,
        });
      }
      throw error;
    }
    saved = settings();
    if (inFile.some(({ def }) => def.key === "updateChecks")) {
      writeUpdateChecksPolicy(saved.updateChecks !== false);
    }
    if (
      inFile.some(
        ({ def }) => def.key === "connector" || def.key.startsWith("connector.")
      )
    ) {
      writeConnectorOriginPolicy(
        saved.connector?.off === true
          ? { off: true }
          : { off: false, origin: saved.connector?.origin }
      );
    }
  }
  await syncVoiceAfterSettings(checked, from, saved);
  // One ledger setting today (`autoAdd`): its lines append in order.
  await Promise.all(
    checked
      .filter(({ def }) => def.store === "ledger")
      .map(({ def, value }) =>
        setAutoAdd(Boolean(value ?? def.default), allowedBy)
      )
  );
  const after = await readValuesNow(
    checked.map(({ def }) => def),
    saved
  );
  for (const [i, { def, value }] of checked.entries()) {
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
  }
  clearDisplayProbes();
  return checked.map(({ def }, i) => ({
    // Whether its value moved: a write receipt names only these.
    changed: shownOf(before[i]) !== shownOf(after[i]),
    default: def.default,
    key: def.key,
    value: after[i],
  }));
}
