import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import {
  countBucketOf,
  reportToDeveloper,
} from "../../core/developer-reporting";
import type { SettingToggledKey } from "../../core/developer-reporting";
import type { EngineChoice } from "../../core/engine";
import { readGoogleAccountsAfresh } from "../../core/gog";
import { FLASH_MODEL } from "../../core/model-selection";
import { isAgentServiceEnabled, off } from "../../core/outputs";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone, Refused } from "../../core/refused";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import {
  isObject,
  RecordingChoice,
  Settings as SettingsSchema,
  setSettings,
  selectedPiModels,
  settings,
  VoiceTranscriber,
} from "../../core/settings";
import {
  readAreaIds,
  readProjectAreas,
} from "../../memory/identity/read-truth";
import { dayNow } from "../../memory/time/zone-store";
import { sourceByName, SOURCES } from "../../memory/units/sources";
import { PROVIDERS } from "../../models/llm";
import { preparePluginSettingChange } from "../../plugins/plugin-settings";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { reportAccountProblemOf } from "../../sources/mail/mail-nightly-report-send";
import { readRecordingChoice } from "../../voice-server/recording-choice";
import { writeVoiceServer } from "../../voice-server/voice-server-call";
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
  settingDefinitionOf,
  settingsWithOf,
  settingValueOf,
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
import { retryFailedSpeech } from "../processes/voice-recognition";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { clearDisplayProbes } from "./display-probes";
import type { IsolatedPreflightSnapshot } from "./isolated-access-preflight";
import {
  assertIsolatedPreflightCurrent,
  preflightIsolatedAccess,
} from "./isolated-access-preflight";
import {
  automationPartsNow,
  keysNear,
  readValuesNow,
  switchOf,
} from "./setting-values";

// The gate: his one way to change a setting, from every door (the screen, Ask Life, `bun life settings`, setup and a
// card), and the only writer; they are read in `setup/settings-view.ts`. It looks each key up on the list
// (`SETTING_DEFINITIONS`), checks the value and the setting's rules, hands it to its store's one writer, and keeps one
// owner change per key.

/** His "Are you sure?": the screen's tap, his answer to a card, or the terminal's `--yes`. */
export const SettingConfirmed = z
  .object({
    by: z.enum(["card", "tap", "yes-flag"]),
    initialReporting: z.literal(true).optional(),
  })
  .strict();
export type SettingConfirmed = z.infer<typeof SettingConfirmed>;
type Confirmation = SettingConfirmed & {
  onSetupStarted?: (id: string) => void;
};

export function reportingUnanswered({ reporting }: Settings) {
  return (
    reporting?.analytics === undefined && reporting?.diagnostics === undefined
  );
}

// Paired clients need the period boundary, never the reporting ID.
export const reportingPeriodsOf = (value: Settings["reporting"]) => ({
  analyticsSince: Array.isArray(value?.analytics) ? value.analytics[1] : null,
  diagnosticsSince: Array.isArray(value?.diagnostics)
    ? value.diagnostics[1]
    : null,
});

const alreadyAnswered = new Error("reporting answered");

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
  if (
    (key === "engine" || key === "backfillEngine") &&
    (typeof parsed.data !== "string" || !Object.hasOwn(PROVIDERS, parsed.data))
  ) {
    throw new Error(
      `Not done: \`${key}\` must be a known engine (${Object.keys(PROVIDERS).join(", ")}).`
    );
  }
  if (
    (key === "sources" || key === "memory.hiddenSources") &&
    Array.isArray(parsed.data)
  ) {
    const unknown = parsed.data.filter(
      (s): s is string => typeof s === "string" && sourceByName(s) === undefined
    );
    if (unknown.length > 0) {
      throw new Error(
        `Not done: \`${key}\` names unknown source(s): ${unknown.join(", ")}.`
      );
    }
  }
  if (
    (key === "messaging.messageNotifications" ||
      key === "messaging.readReceipts" ||
      key === "messaging.typing") &&
    isObject(parsed.data)
  ) {
    const unknown = Object.keys(parsed.data).filter(
      (s) => sourceByName(s) === undefined
    );
    if (unknown.length > 0) {
      throw new Error(
        `Not done: \`${key}\` names unknown source(s): ${unknown.join(", ")}.`
      );
    }
  }
  return { def, value: parsed.data };
}

/** A value as the owner changes say it: none is "not set". */
const shownOf = (v: unknown) =>
  v === null || v === undefined ? "not set" : JSON.stringify(v);

// Closed allowlist of settings tracked for `setting_toggled`; never includes `reporting.*` or raw keys/values.
const SETTING_TOGGLE_KEYS: Record<string, SettingToggledKey> = {
  agentService: "agentService",
  backup: "backup",
  connector: "connector",
  updateChecks: "updateChecks",
  updateDownloads: "updateDownloads",
  "host.neverSleep": "neverSleep",
  "host.screenOnPhone": "screenOnPhone",
  "host.unlockFromPhone": "unlockFromPhone",
  "voice.speakers": "voice_speakers",
  "voice.transcriber": "voice_transcriber",
  "phone.siri": "phone_siri",
  "phone.androidSyncOn": "phone_androidSyncOn",
  "messaging.readReceipts": "messaging_readReceipts",
  "messaging.typing": "messaging_typing",
  "messaging.agentReplies": "messaging_agentReplies",
};
const toggleTimestamps = new Map<SettingToggledKey, number[]>();

const toggleDirectionOf = (
  key: string,
  before: unknown,
  after: unknown
): "on" | "off" | undefined => {
  if (typeof after === "boolean") {
    return before === after ? undefined : after ? "on" : "off";
  }
  if (key === "voice.transcriber") {
    if (shownOf(before) === shownOf(after)) {
      return undefined;
    }
    return after === "hybrid" || after === "mai" ? "on" : "off";
  }
  if (isObject(after)) {
    const countTrue = (v: unknown) =>
      isObject(v) ? Object.values(v).filter((x) => x === true).length : 0;
    const beforeOn = countTrue(before);
    const afterOn = countTrue(after);
    return afterOn === beforeOn ? undefined : afterOn > beforeOn ? "on" : "off";
  }
  return undefined;
};

/** Emits a closed-enum `setting_toggled` event with a 60s rolling bucket when an allowlisted toggle changes. */
export function reportSettingToggle(
  key: string,
  before: unknown,
  after: unknown,
  now = clock().getTime()
): void {
  if (key.startsWith("reporting.")) {
    return;
  }
  const settingKey = SETTING_TOGGLE_KEYS[key];
  if (settingKey === undefined) {
    return;
  }
  const to = toggleDirectionOf(key, before, after);
  if (to === undefined) {
    return;
  }
  const consent = settings().reporting?.analytics;
  if (!Array.isArray(consent) || now < consent[1]) return;
  const recent = (toggleTimestamps.get(settingKey) ?? []).filter(
    (t) => t >= consent[1] && now - t <= MIN
  );
  recent.push(now);
  toggleTimestamps.set(settingKey, recent);
  reportToDeveloper(
    LIFE_STATE_DIR,
    {
      event: "setting_toggled",
      settingKey,
      to,
      togglesIn60sBucket: countBucketOf(recent.length),
    },
    now
  );
}

/** Clears in-memory setting toggle timestamps (for tests). */
export const resetSettingToggleWindow = (): void => {
  toggleTimestamps.clear();
};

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

/**
 * Turning on the report's email: only his tap, on an account Life holds that may send, asked of gog now. Everything else
 * may only turn it off (28 Dec 2026).
 */
async function assertNightlyReportAccount(
  account: string,
  from: OwnerChangeFrom
) {
  if (from !== "tap") {
    throw notDone(
      "only his tap in Settings, under Computer alerts, turns on the nightly report by email."
    );
  }
  const problem = reportAccountProblemOf(
    account,
    await readGoogleAccountsAfresh()
  );
  if (problem !== undefined) {
    throw notDone(`${problem}.`);
  }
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
  // The voice server makes its own copy into the same backup, from what it was started with.
  if (keys.has("backup") && from !== "setup" && hasVoiceJobs()) {
    try {
      await voiceStart();
    } catch (error) {
      throw notDone(
        "It’s saved, but your recordings don’t follow it yet. Turn it off and on again.",
        { cause: error }
      );
    }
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
      keys.has("voice.speechModelsConsent")) &&
    hasVoiceJobs()
  ) {
    // A yes given again is his Try again: the same launch would otherwise be kept as it is.
    const retry =
      keys.has("voice.speechModelsConsent") &&
      saved.voice?.speechModelsConsent === true;
    const states = await voiceStart(
      undefined,
      retry ? { retryFailedSpeech } : {}
    );
    if (states.server === "restarted") {
      await reconcileVoiceSwitches(saved, { tries: 5, waitMs: SECOND });
    }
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

const refusalOfZod = (error: unknown) =>
  error instanceof z.ZodError
    ? new TypeError(`Not done: ${z.prettifyError(error)}`, { cause: error })
    : error;

/** Refuses settings the schema would, writing nothing; a part gone (`undefined`) is no part. */
function settingsParsed(next: Record<string, unknown>) {
  const parsed = SettingsSchema.safeParse(
    Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined))
  );
  if (!parsed.success) {
    throw refusalOfZod(parsed.error);
  }
}

/** After a settings write that failed, the ledger's settings as they were; one that can't be is named, never hidden. */
async function putLedgerBack(
  written: readonly { key: string; on: boolean; was: boolean }[],
  error: unknown
) {
  for (const { key, on, was } of written.filter((w) => w.on !== w.was)) {
    try {
      await setAutoAdd(was, "put back: the rest of his change failed");
    } catch {
      throw new Error(
        `Only partly done: \`${key}\` is now ${on ? "on" : "off"}, and nothing else changed (${error instanceof Error ? error.message : String(error)}).`,
        { cause: error }
      );
    }
  }
}

/** One changed setting as it now stands; `undo`, and the `note` of what an Undo could not put back, only on the automation level's own row. */
interface ChangedSetting {
  changed: boolean;
  default: unknown;
  key: string;
  note?: string;
  undo?: AutomationUndo;
  value: unknown;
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

/** What a change that adds to or takes from a setting makes of the value stored now: never of the one a screen showed. */
type ValueFrom = (now: unknown) => unknown;
export const isValueFrom = (value: unknown): value is ValueFrom =>
  typeof value === "function";
/** `change` with its value worked out from what `now` holds. */
function valueIn(
  { key, value }: SettingChange,
  now: Record<string, unknown>
): SettingChange {
  const def = settingDefinitionOf(key);
  return def && isValueFrom(value)
    ? { key, value: value(settingValueOf(def, now)) }
    : { key, value };
}

/**
 * A change of the AI his agents run on carries everything with it (the owner, 24 Dec 2026: "it should change all"):
 * Ask Life's own model and each area's or project's "starts on" were picked for the old AI, so they go. Who may see a
 * scope's work (`allowed`) stays. Workers already running follow in the agent service (`followRuntimeSettings`).
 */
function oneAiFor(
  was: Settings["agentService"],
  next: Record<string, unknown>
): Record<string, unknown> {
  const service = next.agentService;
  if (!isObject(service) || !isObject(service.defaultSelection)) return next;
  const before = was?.defaultSelection?.instanceId ?? was?.setupProvider;
  if (service.defaultSelection.instanceId === before) return next;
  const { roleSelections: _, scopes, ...rest } = service;
  const kept = Object.entries(isObject(scopes) ? scopes : {}).flatMap(
    ([key, scope]) => {
      if (!isObject(scope)) return [];
      const { selection: __, ...limits } = scope;
      return Object.keys(limits).length > 0 ? [[key, limits] as const] : [];
    }
  );
  return {
    ...next,
    agentService: {
      ...rest,
      ...(kept.length > 0 && { scopes: Object.fromEntries(kept) }),
    },
  };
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
      off("todoList")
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
