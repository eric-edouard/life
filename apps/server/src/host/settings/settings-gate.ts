import { z } from "zod";

import { clock } from "../../core/clock";
import type { EngineChoice } from "../../core/engine";
import { isObject } from "../../core/json";
import { FLASH_MODEL } from "../../core/model-selection";
import { isAgentServiceEnabled, off } from "../../core/outputs";
import { notDone, Refused } from "../../core/refused";
import { readOpenRouterKey } from "../../core/secret";
import {
  RecordingChoice,
  Settings as SettingsSchema,
  setSettings,
  selectedPiModels,
  settings,
  VoiceTranscriber,
} from "../../core/settings";
import { PROVIDERS } from "../../models/llm";
import { preparePluginSettingChange } from "../../plugins/plugin-settings";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { readRecordingChoice } from "../../voice-server/recording-choice";
import {
  VoiceServerConfigError,
  writeVoiceServer,
} from "../../voice-server/voice-server-call";
import type { AutomationUndo } from "../../wire/settings/automation-level";
import {
  agentServiceRestoredOf,
  AUTOMATION_LEVEL,
  AUTOMATION_LEVELS,
  automationLevelOf,
  AutomationLevelValue,
  automationUndoOf,
  DEFAULT_AUTOMATION_LEVEL,
  levelChangesOf,
  undoChangesOf,
} from "../../wire/settings/automation-level";
import type {
  SettingChange,
  SettingDefinition,
} from "../../wire/settings/setting-definitions";
import {
  changeRulesOf,
  RECORDING_CHOICE_KEYS,
  settingsWithOf,
} from "../../wire/settings/setting-definitions";
import { setAutoAdd } from "../acts/change-todo-item";
import { recordOwnerChange } from "../health/owner-changes";
import {
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../health/update-checks-policy";
import { effectiveVoiceTranscriberOf } from "../platform/computer";
import { clearDisplayProbes } from "./display-probes";
import type { IsolatedPreflightSnapshot } from "./isolated-access-preflight";
import {
  assertIsolatedPreflightCurrent,
  preflightIsolatedAccess,
} from "./isolated-access-preflight";
import { automationPartsNow, readValuesNow, switchOf } from "./setting-values";
import type { ChangedSetting, SettingConfirmed } from "./settings-gate-helpers";
import {
  assertNightlyReportAccount,
  assertVoiceTranscriberChange,
  checkedSettingOf as checkedOf,
  isValueFrom,
  oneAiFor,
  putLedgerBack,
  refusalOfZod,
  reportingUnanswered,
  reportSettingToggle,
  settingShownOf as shownOf,
  settingsParsed,
  syncVoiceAfterSettings,
  valueIn,
  withPhotosStartOf,
} from "./settings-gate-helpers";

export {
  isValueFrom,
  reportingPeriodsOf,
  reportingUnanswered,
  reportSettingToggle,
  resetSettingToggleWindow,
} from "./settings-gate-helpers";

// The gate: his one way to change a setting, from every door (the screen, Ask Life, `bun life settings`, setup and a
// card), and the only writer; they are read in `setup/settings-view.ts`. It looks each key up on the list
// (`SETTING_DEFINITIONS`), checks the value and the setting's rules, hands it to its store's one writer, and keeps one
// owner change per key.

type Confirmation = SettingConfirmed & {
  onSetupStarted?: (id: string) => void;
};

const alreadyAnswered = new Error("reporting answered");

/**
 * What he keeps of what the pendant hears, changed in the parts he picked: the whole choice goes to the voice server, newer
 * than any it or Life holds, then Life keeps its copy (`voice.recordingChoice`). A crash between the two leaves the voice
 * server the newer one, which it stays.
 */
async function writeRecordingChoice(
  picked: Partial<Pick<RecordingChoice, "audio" | "voices">>
) {
  const { choice, myConversationsNeeds } = await readRecordingChoice();
  if (
    picked.voices === "my_conversations" &&
    myConversationsNeeds !== "nothing"
  ) {
    throw notDone(
      myConversationsNeeds === "local_speech"
        ? "your computer can’t tell voices apart, so only Everyone works here."
        : "teach Life your voice first."
    );
  }
  const mine = settings().voice?.recordingChoice;
  const kept = RecordingChoice.nullable().parse(
    z.object({ choice: z.unknown() }).parse(
      await writeVoiceServer({
        body: {
          at: clock().toISOString(),
          audio: picked.audio ?? choice?.audio ?? "audio_and_words",
          revision: Math.max(choice?.revision ?? 0, mine?.revision ?? 0) + 1,
          voices: picked.voices ?? choice?.voices ?? "everyone",
        },
        method: "PUT",
        path: "/recording-choice",
        timeoutS: 10,
      })
    ).choice
  );
  if (kept) {
    setSettings((now) => ({ voice: { ...now.voice, recordingChoice: kept } }));
  }
}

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
  const picked: Record<string, unknown> = {};
  let terms: unknown;
  for (const { def, value } of checked) {
    const v = value ?? def.default;
    const part = RECORDING_CHOICE_KEYS[def.key];
    if (part !== undefined) {
      picked[part] = v;
    } else if (def.key === "vocabulary") {
      terms = v;
    } else if (def.store === "voice") {
      switches[switchOf(def.key)] = v;
    } else if (def.key === "voice.heyLifeCheck") {
      switches.heyLifeCheck = v;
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
    if (Object.keys(picked).length > 0) {
      await writeRecordingChoice(
        RecordingChoice.pick({ audio: true, voices: true })
          .partial()
          .parse(picked)
      );
    }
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
    if (error instanceof Refused) {
      throw error;
    }
    if (error instanceof VoiceServerConfigError) {
      throw notDone(error.message, { cause: error });
    }
    throw new Error(
      `Not done: the voice server didn't take it (${error instanceof Error ? error.message : String(error)}).`,
      { cause: error }
    );
  }
}

/**
 * His change to one or more settings, from `from`, allowed by `allowedBy` (his words, his tap, his answer). Refused,
 * changing nothing, when a key is not a setting, a value does not fit, a `typed` setting comes on spoken words or through an agent, or a
 * change that needs his confirm comes without it, or the voice server refuses its part. The voice server is written
 * first (`writeVoice`), then the ledger, then settings.json's changes at once, in one whole write (which, failing, puts
 * the ledger back); then one owner change per key. `automationLevel` alone stands for its four settings
 * (`wire/settings/automation-level.ts`).
 * Returns each setting as it now stands, with its default.
 */
export async function changeSetting(...a: Parameters<typeof changeSettingOf>) {
  return (await changeSettingOf(...a)).map(({ changed: _, ...now }) => now);
}

/** The automation level's change: the parts that differ, through the same gate, and what puts them back. */
async function changeAutomationLevel(
  value: unknown,
  allowedBy: string,
  from: OwnerChangeFrom,
  confirmed?: SettingConfirmed
): Promise<ChangedSetting[]> {
  const parsed = AutomationLevelValue.safeParse(
    value ?? DEFAULT_AUTOMATION_LEVEL
  );
  if (!parsed.success) {
    throw notDone(
      `\`${AUTOMATION_LEVEL}\` takes ${AUTOMATION_LEVELS.map((l) => l.id).join(", ")}, or the \`undo\` a change of it returned.`
    );
  }
  const current = settings();
  const now = automationPartsNow(current);
  const hasTodoApp = off("todoList") === undefined;
  const undone = typeof parsed.data === "string" ? undefined : parsed.data.undo;
  if (undone !== undefined && from !== "tap") {
    throw notDone("only his tap on Undo puts a level back.");
  }
  // A stale Undo would switch back on what he turned off since.
  if (
    undone !== undefined &&
    levelChangesOf(undone.level, now, hasTodoApp).length > 0
  ) {
    throw notDone("your settings changed since.");
  }
  const changes =
    typeof parsed.data === "string"
      ? levelChangesOf(parsed.data, now, hasTodoApp)
      : undoChangesOf(parsed.data.undo, now, hasTodoApp);
  const changed =
    changes.length === 0
      ? []
      : await changePartsOf(
          changes,
          allowedBy,
          from,
          // His tap on Undo only puts back what he had: no second "Are you sure?".
          undone === undefined ? confirmed : { by: "tap" },
          undefined,
          undone?.agentService
        );
  const saved = settings();
  return [
    {
      // Its parts say what moved.
      changed: false,
      default: DEFAULT_AUTOMATION_LEVEL,
      key: AUTOMATION_LEVEL,
      ...(changes.length > 0 &&
        typeof parsed.data === "string" && {
          undo: automationUndoOf(parsed.data, changes, current, now.autoAdd),
        }),
      ...(undone?.autoAdd === true &&
        !hasTodoApp && {
          note: "Adding to-dos by itself stays off: connect a to-do app to turn it back on.",
        }),
      value: automationLevelOf(automationPartsNow(saved), hasTodoApp),
    },
    ...changed,
  ];
}

/** The one writer of a setting (see `changeSetting`), also saying of each whether its value moved. */
export async function changeSettingOf(
  changes: readonly SettingChange[],
  allowedBy: string,
  from: OwnerChangeFrom,
  confirmed?: Confirmation,
  setupChoice?: EngineChoice,
  acceptsRetention?: string,
  /** His tap on his paired phone, proved by its own token: what he keeps of recordings changes no other way. */
  isPhoneTap = false,
  /** True when the change came from a connected assistant (directly or via `ask_life`). */
  isFromConnectedAssistant = false,
  /** True only when a verified paired phone or Mac app sent a direct UI tap via `change_setting`. */
  isPairedOwnerTap = false
): Promise<ChangedSetting[]> {
  const agentAccessChanges = changes.filter((c) => c.key === "agentAccess");
  if (agentAccessChanges.length > 0) {
    const onlyOne =
      agentAccessChanges.length === 1 ? agentAccessChanges[0] : undefined;
    const isSetupChoice =
      from === "setup" &&
      !isFromConnectedAssistant &&
      onlyOne !== undefined &&
      (onlyOne.value === "full" || onlyOne.value === "ask");
    if (!isSetupChoice) {
      if (!isPairedOwnerTap || from !== "tap") {
        throw notDone(
          "Only your tap in Life Settings on your phone or Mac can change Access for new agent work."
        );
      }
      if (changes.length !== 1) {
        throw notDone("Change Access for new agent work on its own.");
      }
    }
    if (acceptsRetention !== undefined) {
      throw notDone(
        "Change Access for new agent work without model retention edits."
      );
    }
  }
  if (
    confirmed?.initialReporting &&
    (confirmed.by !== "tap" ||
      from !== "tap" ||
      acceptsRetention !== undefined ||
      changes.length !== 2 ||
      !["reporting.analytics", "reporting.diagnostics"].every((key) =>
        changes.some(
          (change) => change.key === key && typeof change.value === "boolean"
        )
      ))
  )
    throw notDone("Choose both reporting settings in Life.");
  if (!isPhoneTap && changes.some((c) => c.key in RECORDING_CHOICE_KEYS)) {
    throw notDone("only he changes this, in Life on his phone.");
  }
  if (
    acceptsRetention !== undefined &&
    (from !== "tap" ||
      changes.some(
        (c) =>
          ![
            "openrouter.model",
            "agentService.defaultSelection",
            "agentService.roleSelections",
            "agentService.scopes",
            "agentService.instanceDefaults",
          ].includes(c.key)
      ))
  )
    throw notDone("Choose this model in Settings.");
  const level = changes.find((c) => c.key === AUTOMATION_LEVEL);
  if (level === undefined) {
    return await changePartsOf(
      changes,
      allowedBy,
      from,
      confirmed,
      setupChoice,
      undefined,
      acceptsRetention,
      undefined,
      isFromConnectedAssistant
    );
  }
  if (changes.length > 1) {
    throw notDone(
      `\`${AUTOMATION_LEVEL}\` sets several settings, so change it alone.`
    );
  }
  return await changeAutomationLevel(level.value, allowedBy, from, confirmed);
}

/** One Mac tap saves both the power switch and its scope under the same settings lock. */
export async function changeMacSleep(
  mode: "plugged-in" | "closed-lid" | "off"
) {
  await changePartsOf(
    [{ key: "host.neverSleep", value: mode !== "off" }],
    mode,
    "setup",
    { by: "tap" },
    undefined,
    undefined,
    undefined,
    mode !== "closed-lid"
  );
}

/** `restored`: `agentService` as an automation level's Undo puts it back, in place of its switches' own setters. */
async function changePartsOf(
  changes: readonly SettingChange[],
  allowedBy: string,
  from: OwnerChangeFrom,
  confirmed?: Confirmation,
  setupChoice?: EngineChoice,
  restored?: AutomationUndo["agentService"],
  acceptsRetention?: string,
  pluggedInOnly?: boolean,
  isFromConnectedAssistant = false
): Promise<ChangedSetting[]> {
  if (changes.length === 0 && acceptsRetention === undefined) {
    throw new Error("Not done: name a setting to change.");
  }
  const pluginChanges = changes.filter((c) => c.key.startsWith("plugin."));
  const builtInChanges = changes.filter((c) => !c.key.startsWith("plugin."));
  if (pluginChanges.length > 0 && (from === "spoken" || from === "agent")) {
    throw new Error(
      `Not done: \`${pluginChanges[0]?.key}\` changes only on typed words or a tap; ask him to type it or change it in Settings.`
    );
  }
  // Validate every plugin setting up front before any built-in or plugin write commits (all-or-nothing).
  const preparedPluginChanges = pluginChanges.map((change) => ({
    change,
    prepared: preparePluginSettingChange(
      change.key,
      change.value,
      undefined,
      undefined,
      { confirmed: Boolean(confirmed), isFromConnectedAssistant }
    ),
  }));
  const applyPluginChanges = async (): Promise<ChangedSetting[]> => {
    const results: ChangedSetting[] = [];
    for (const { change, prepared } of preparedPluginChanges) {
      const updated = await prepared.commit();
      recordOwnerChange({
        act: "setting",
        allowedBy,
        from,
        ref: change.key,
        what:
          change.value === null
            ? `${change.key} reset to default ${shownOf(updated.default)} (was ${shownOf(updated.before)})`
            : `${change.key} set to ${shownOf(updated.after)} (was ${shownOf(updated.before)})`,
      });
      results.push({
        changed: shownOf(updated.before) !== shownOf(updated.after),
        default: updated.default,
        key: change.key,
        value: updated.after,
      });
    }
    return results;
  };
  if (builtInChanges.length === 0 && acceptsRetention === undefined) {
    const results = await applyPluginChanges();
    clearDisplayProbes();
    return results;
  }
  const current = settings();
  // Worked out first, so every check below sees the value itself; again under the writer's lock (`nextOf`).
  const checked = withPhotosStartOf(
    builtInChanges.map((c) => valueIn(c, current)),
    current
  ).map(checkedOf);
  const again = new Map(
    builtInChanges.filter((c) => isValueFrom(c.value)).map((c) => [c.key, c])
  );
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
    if (rules.has("confirm") && !confirmed && acceptsRetention === undefined) {
      throw new Error(
        `Not done: \`${def.key}\` needs his "Are you sure?" first: his tap in Settings, or \`--yes\` in the terminal.`
      );
    }
    // Turning auto-add off only takes authority away: it needs no app.
    if (
      def.store === "ledger" &&
      Boolean(value ?? def.default) &&
      off("todoList") !== undefined
    ) {
      throw new Error(`Not done: ${off("todoList")}`);
    }
  }
  for (const { def, value } of checked) {
    if (def.key === "nightlyReportAccount" && typeof value === "string") {
      await assertNightlyReportAccount(value, from);
    }
    if (def.key === "voice.transcriber") {
      assertVoiceTranscriberChange(value, from);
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
  let isolatedPreflight: IsolatedPreflightSnapshot | undefined;
  if (
    checked.some(
      ({ def, value }) => def.key === "agentAccess" && value === "isolated"
    )
  ) {
    isolatedPreflight = await preflightIsolatedAccess(current);
  }
  const inFile = checked.filter(({ def }) => def.store === "settings");
  const isAiSetup =
    from === "setup" && confirmed?.by === "tap" && setupChoice !== undefined;
  const skippedDefaults = new Set<string>();
  const nextOf = (now: Record<string, unknown>) => {
    const isRestored = (key: string) =>
      restored !== undefined && key.split(".")[0] === "agentService";
    const next = inFile
      .filter(
        ({ def }) => !isRestored(def.key) && !skippedDefaults.has(def.key)
      )
      .reduce<Record<string, unknown>>((all, { def, value }) => {
        const from = again.get(def.key);
        return settingsWithOf(
          all,
          def,
          from ? checkedOf(valueIn(from, now)).value : value
        );
      }, now);
    const isNewAi =
      inFile.some(({ def }) => def.key === "agentService.defaultSelection") &&
      !inFile.some(
        ({ def }) =>
          def.key === "agentService.roleSelections" ||
          def.key === "agentService.scopes"
      );
    return restored === undefined
      ? isNewAi
        ? oneAiFor(
            isObject(now.agentService) ? now.agentService : undefined,
            next
          )
        : next
      : {
          ...next,
          agentService: agentServiceRestoredOf(next.agentService, restored),
        };
  };
  const inLedger = checked.flatMap(({ def, value }, i) =>
    def.store === "ledger"
      ? [
          {
            key: def.key,
            on: Boolean(value ?? def.default),
            was: before[i] === true,
          },
        ]
      : []
  );
  if (inLedger.length > 0 && inFile.length > 0) {
    // The two stores share no transaction: what settings.json would refuse is refused before the ledger's line.
    settingsParsed(nextOf(current));
  }
  await writeVoice(checked, from);
  // The ledger goes first: its line can be put back by another, a settings write only by guessing.
  for (const { on } of inLedger) {
    await setAutoAdd(on, allowedBy);
  }
  let saved = current;
  let startedSetup: string | undefined;
  if (inFile.length > 0 || acceptsRetention !== undefined) {
    try {
      setSettings((now) => {
        // The first device to finish owns both answers, including two explicit refusals.
        if (confirmed?.initialReporting && !reportingUnanswered(now))
          throw alreadyAnswered;
        if (isolatedPreflight !== undefined) {
          assertIsolatedPreflightCurrent(isolatedPreflight, now);
        }
        // Setup proposed defaults before the lock. Keep any choices saved since then.
        if (isAiSetup) {
          if (
            now.agentService !== undefined &&
            inFile.some(
              ({ def, value }) => def.key === "agentService" && value === true
            )
          ) {
            skippedDefaults.add("agentService");
            skippedDefaults.add("messaging.agentReplies");
          }
          if (now.budget !== undefined)
            skippedDefaults.add("budget.monthlyUsd");
        }
        const next = nextOf(now);
        // Only the writer that created this consent can announce Start.
        if (
          from === "setup" &&
          !Array.isArray(now.reporting?.setup) &&
          isObject(next.reporting) &&
          Array.isArray(next.reporting.setup) &&
          typeof next.reporting.setup[0] === "string"
        ) {
          startedSetup = next.reporting.setup[0];
        }
        if (
          typeof next.engine === "string" &&
          inFile.some(({ def }) => def.key === "engine")
        )
          delete next.aiDeferred;
        if (pluggedInOnly !== undefined && isObject(next.host)) {
          next.host = { ...next.host, pluggedInOnly };
        }
        if (acceptsRetention !== undefined) {
          const selected = SettingsSchema.parse(next);
          if (
            (selected.openrouter?.model ?? FLASH_MODEL) !== acceptsRetention &&
            !selectedPiModels(selected).has(acceptsRetention)
          )
            throw notDone("Choose this model first.");
          next.openrouter = {
            ...selected.openrouter,
            mayKeepCopy: [
              ...new Set([
                ...(now.openrouter?.mayKeepCopy ?? []),
                acceptsRetention,
              ]),
            ],
          };
        }
        // The setup command precedes sign-in. Record only intent, never credentials or a guessed model.
        // Check the latest settings under the writer lock so a concurrent manual choice wins.
        if (
          isAiSetup &&
          isObject(next.agentService) &&
          (now.agentService === undefined || isAgentServiceEnabled(now)) &&
          (!skippedDefaults.has("agentService") ||
            now.agentService?.setupProvider === undefined) &&
          now.agentService?.defaultSelection === undefined
        ) {
          next.agentService = {
            ...next.agentService,
            setupProvider:
              setupChoice === "both"
                ? (PROVIDERS.claude.setupInstanceId ?? "none")
                : (PROVIDERS[setupChoice].setupInstanceId ?? "none"),
          };
        }
        // A part gone from `next` is removed (null), not kept from `now`.
        return Object.fromEntries(
          Object.keys({ ...now, ...next }).map((k) => [k, next[k] ?? null])
        );
      });
    } catch (error) {
      if (error === alreadyAnswered) return [];
      await putLedgerBack(inLedger, error);
      throw refusalOfZod(error);
    }
    if (startedSetup !== undefined) confirmed?.onSetupStarted?.(startedSetup);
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
  // Saved by now: his change is recorded even when the voice server fails to follow it, which is said after.
  let failed: { error: unknown } | undefined;
  try {
    await syncVoiceAfterSettings(checked, from, saved);
  } catch (error) {
    failed = { error };
  }
  const after = await readValuesNow(
    checked.map(({ def }) => def),
    saved
  );
  const written: ChangedSetting[] = [];
  for (const [i, { def, value }] of checked.entries()) {
    if (skippedDefaults.has(def.key)) continue;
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
    reportSettingToggle(def.key, before[i], after[i]);
    written.push({
      changed: was !== shownOf(after[i]),
      default: def.default,
      key: def.key,
      value: after[i],
    });
  }
  const pluginResults = await applyPluginChanges();
  clearDisplayProbes();
  if (failed) {
    throw failed.error;
  }
  return [...written, ...pluginResults];
}

/** Install the opt-out under the settings lock before the new owner folder becomes visible. */
export function deferInitialAI() {
  setSettings((now) => {
    if (now.engine !== undefined || now.agentService !== undefined) {
      throw new Error("An AI account is already configured.");
    }
    return { aiDeferred: true };
  });
}
