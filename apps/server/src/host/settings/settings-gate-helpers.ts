import { z } from "zod";

import { clock, MIN, SECOND } from "../../core/clock";
import type { SettingToggledKey } from "../../core/developer-reporting";
import {
  countBucketOf,
  reportToDeveloper,
} from "../../core/developer-reporting";
import { readGoogleAccountsAfresh } from "../../core/gog";
import { isObject } from "../../core/json";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import { Settings as SettingsSchema, settings } from "../../core/settings";
import {
  readAreaIds,
  readProjectAreas,
} from "../../memory/identity/read-truth";
import { dayNow } from "../../memory/time/zone-store";
import { sourceByName, SOURCES } from "../../memory/units/sources";
import { PROVIDERS } from "../../models/llm";
import type { OwnerChangeFrom } from "../../records/owner-change";
import { reportAccountProblemOf } from "../../sources/mail/mail-nightly-report-send";
import type { AutomationUndo } from "../../wire/settings/automation-level";
import type {
  SettingChange,
  SettingDefinition,
} from "../../wire/settings/setting-definitions";
import {
  settingDefinitionOf,
  settingValueOf,
} from "../../wire/settings/setting-definitions";
import { setAutoAdd } from "../acts/change-todo-item";
import { hostPlatform } from "../platform/host-platform";
import {
  cancelEmbedderModelDownload,
  retryEmbedderModelDownload,
} from "../processes/embedder-model";
import { hasVoiceJobs, voiceStart } from "../processes/voice";
import { retryFailedSpeech } from "../processes/voice-recognition";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { keysNear } from "./setting-values";

/** His "Are you sure?": the screen's tap, his answer to a card, or the terminal's `--yes`. */
export const SettingConfirmed = z
  .object({
    by: z.enum(["card", "tap", "yes-flag"]),
    initialReporting: z.literal(true).optional(),
  })
  .strict();
export type SettingConfirmed = z.infer<typeof SettingConfirmed>;

/** One changed setting as it now stands; `undo`, and the `note` of what an Undo could not put back, only on the automation level's own row. */
export interface ChangedSetting {
  changed: boolean;
  default: unknown;
  key: string;
  note?: string;
  undo?: AutomationUndo;
  value: unknown;
}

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
export function checkedSettingOf({ key, value }: SettingChange) {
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
export const settingShownOf = (v: unknown) =>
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
    if (settingShownOf(before) === settingShownOf(after)) {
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
 * `changes`, with the day Photos' describing starts (`describePhotos.from`, his today) when they add the Photos source
 * and none is set: a source's default lives here, never in a setup screen (#2566).
 */
export function withPhotosStartOf(
  changes: readonly SettingChange[],
  now: Settings
) {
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
export async function assertNightlyReportAccount(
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
export function assertVoiceTranscriberChange(
  value: unknown,
  from: OwnerChangeFrom
) {
  if (value === "hybrid" && from !== "setup" && !hostPlatform.isCapableHere()) {
    throw new Error(
      "Not done: `hybrid` needs a computer that supports local speech; use `mai` for cloud-only transcription."
    );
  }
  if (
    (value === "hybrid" || value === "mai") &&
    (readOpenRouterKey() ?? "") === ""
  ) {
    throw new Error(
      "Not done: connect OpenRouter on your Mac before turning on cloud transcription."
    );
  }
}

/** Syncs voice switches and (on speech or recognition changes outside setup) restarts voice so credentials/scope activate or revoke promptly. */
export async function syncVoiceAfterSettings(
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

export const refusalOfZod = (error: unknown) =>
  error instanceof z.ZodError
    ? new TypeError(`Not done: ${z.prettifyError(error)}`, { cause: error })
    : error;

/** Refuses settings the schema would, writing nothing; a part gone (`undefined`) is no part. */
export function settingsParsed(next: Record<string, unknown>) {
  const parsed = SettingsSchema.safeParse(
    Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined))
  );
  if (!parsed.success) {
    throw refusalOfZod(parsed.error);
  }
}

/** After a settings write that failed, the ledger's settings as they were; one that can't be is named, never hidden. */
export async function putLedgerBack(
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

/** What a change that adds to or takes from a setting makes of the value stored now: never of the one a screen showed. */
type ValueFrom = (now: unknown) => unknown;
export const isValueFrom = (value: unknown): value is ValueFrom =>
  typeof value === "function";

/** `change` with its value worked out from what `now` holds. */
export function valueIn(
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
export function oneAiFor(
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
