import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, copyFileSync, constants } from "node:fs";
import { dirname, join, sep } from "node:path";

import { z } from "zod";

import { clock } from "./clock";
import type { Engine } from "./engine";
import { writeWhole } from "./files";
import { isObject } from "./json";
import { withSyncLock } from "./lock";
import {
  FLASH_MODEL,
  PI_FLASH,
  RETIRED_RUNTIME_INSTANCES,
} from "./model-selection";
import { LIFE_STATE_DIR } from "./paths";
import { HOME, isAppState, isPathInAppState } from "./platform";
import type { Preferences } from "./preferences";
import { PREFERENCE_DEFAULTS } from "./preferences";
import { isServiceOn, SERVICE_DEFAULTS, Settings } from "./settings-schema";

export {
  Currency,
  OPENROUTER_MODEL_PATTERN,
  OpenRouterSpeed,
  PayerRef,
  PayWith,
  Settings,
  usesLocalSpeech,
  RecordingChoice,
  VoiceTranscriber,
} from "./settings-schema";

// What makes one install differ from another, in one file: who it serves, where its parts are, what is turned on.
// Secrets are not here: they stay in the environment (`.env` for a checkout, the app passes them to the helper). A
// part left out is off. A test run reads its own (apps/server/src/test-data/state/settings.json), never his.

export const SETTINGS = join(LIFE_STATE_DIR, "settings.json");

/**
 * One-time: v0.12 and older kept agents by Life's runtime names; each becomes its T3 instance, with its model and effort.
 * No default runtime meant the memory engine's own (Claude's, Codex's, else pi): said now, or his work could go to another AI.
 * A choice made since stands.
 * A name T3 has no instance for, a retired role, and v0.10's `claudeApp` and `webSearch` are left out: the backup keeps them.
 */
function convertRuntimes(raw: unknown) {
  if (!(isObject(raw) && isObject(raw.agentService))) return false;
  const {
    claudeApp,
    defaultRuntime,
    roleRuntimes,
    runtimes,
    webSearch,
    ...service
  } = raw.agentService;
  if (
    [claudeApp, defaultRuntime, roleRuntimes, runtimes, webSearch].every(
      (v) => v === undefined
    )
  ) {
    return false;
  }
  const selectionOf = (name: unknown) => {
    const known = Object.entries(RETIRED_RUNTIME_INSTANCES).find(
      ([n]) => n === name
    );
    if (!known) return undefined;
    const [runtime, { effort, instanceId }] = known;
    const set = isObject(runtimes) ? runtimes[runtime] : undefined;
    const { effort: value, model }: Record<string, unknown> = isObject(set)
      ? set
      : {};
    return {
      instanceId,
      // Only the old Pi alias needs conversion.
      ...(typeof model === "string"
        ? { model: runtime === "pi" && model === "flash" ? PI_FLASH : model }
        : {}),
      ...(typeof value === "string"
        ? { options: [{ id: effort, value }] }
        : {}),
    };
  };
  const instanceDefaults = Object.keys(isObject(runtimes) ? runtimes : {})
    .map(selectionOf)
    .filter((s) => s !== undefined)
    .map(({ instanceId, ...preference }) => [instanceId, preference] as const)
    .filter(([, preference]) => Object.keys(preference).length > 0);
  const { engine } = raw;
  const engineRuntime =
    engine === "claude" || engine === "codex" ? engine : "pi";
  const defaultSelection =
    service.setupProvider === undefined
      ? (selectionOf(defaultRuntime) ?? selectionOf(engineRuntime))
      : undefined;
  const main = isObject(roleRuntimes)
    ? selectionOf(roleRuntimes.main)
    : undefined;
  const newer = (key: string) => (isObject(service[key]) ? service[key] : {});
  raw.agentService = {
    ...(defaultSelection ? { defaultSelection } : {}),
    ...service,
    ...(instanceDefaults.length > 0
      ? {
          instanceDefaults: {
            ...Object.fromEntries(instanceDefaults),
            ...newer("instanceDefaults"),
          },
        }
      : {}),
    ...(main ? { roleSelections: { main, ...newer("roleSelections") } } : {}),
  };
  return true;
}

/** One-time conversion. Removes retired alias/flash `openrouter.model` slugs; keeps intentional user-chosen OpenRouter models. */
function convertFlash(raw: unknown) {
  if (!isObject(raw)) return false;
  const route = raw.openrouter;
  if (
    isObject(route) &&
    typeof route.model === "string" &&
    (route.model.startsWith("~deepseek/") ||
      route.model === FLASH_MODEL ||
      route.model === "deepseek/deepseek-v4-flash")
  ) {
    delete route.model;
    if (!Object.keys(route).length) delete raw.openrouter;
    return true;
  }
  return false;
}

/** The pacing numbers that are now constants of their rules (his yes of 22 Dec 2026). */
const RETIRED_NUMBERS: readonly string[] = [
  "askWithinDays",
  "autoAddDaily",
  "cardMaxHoldHours",
  "eventWakeGapMinutes",
  "notNowHoldHours",
  "ownPromiseWaitHours",
  "urgentWithinHours",
  "wakeSettleSeconds",
];

/** One-time drop of `RETIRED_NUMBERS`; the backup keeps their values. */
function dropRetiredNumbers(raw: unknown) {
  if (!(isObject(raw) && isObject(raw.preferences))) return false;
  const before = Object.entries(raw.preferences);
  const kept = before.filter(([k]) => !RETIRED_NUMBERS.includes(k));
  if (kept.length === before.length) return false;
  if (kept.length > 0) raw.preferences = Object.fromEntries(kept);
  else delete raw.preferences;
  return true;
}

/** One-time: "Everything" (`low`) is gone; it becomes "Life decides" (his pick of 22 Dec 2026). */
function convertEverything(raw: unknown) {
  if (
    !(isObject(raw) && isObject(raw.preferences)) ||
    raw.preferences.minInterruptImpact !== "low"
  ) {
    return false;
  }
  raw.preferences.minInterruptImpact = "medium";
  return true;
}

/** One-time drop of `phone.dictation` (his yes of 23 Dec 2026): the phone hears it, and asks when in doubt. */
function dropPhoneDictation(raw: unknown) {
  if (
    !(isObject(raw) && isObject(raw.phone)) ||
    raw.phone.dictation === undefined
  ) {
    return false;
  }
  const { dictation: _, ...kept } = raw.phone;
  if (Object.keys(kept).length > 0) raw.phone = kept;
  else delete raw.phone;
  return true;
}

/** One-time conversion of legacy `connector: false` to `{ off: true }`. */
function convertConnectorFalse(raw: unknown) {
  if (!isObject(raw) || raw.connector !== false) {
    return false;
  }
  raw.connector = { off: true };
  return true;
}

/** One-time drop of retired `voice.transcriber` values (`"scribe"` / `"speech"`). */
function dropRetiredVoiceTranscriber(raw: unknown) {
  if (
    !(isObject(raw) && isObject(raw.voice)) ||
    (raw.voice.transcriber !== "scribe" && raw.voice.transcriber !== "speech")
  ) {
    return false;
  }
  const { transcriber: _, ...kept } = raw.voice;
  if (Object.keys(kept).length > 0) raw.voice = kept;
  else delete raw.voice;
  return true;
}

/** One-time drop of retired `voice.listensToCalls` (computer call recording nuked, 28 Dec 2026). */
function dropVoiceListensToCalls(raw: unknown) {
  if (
    !(isObject(raw) && isObject(raw.voice)) ||
    raw.voice.listensToCalls === undefined
  ) {
    return false;
  }
  const { listensToCalls: _, ...kept } = raw.voice;
  if (Object.keys(kept).length > 0) raw.voice = kept;
  else delete raw.voice;
  return true;
}

/**
 * One-time: the `{from, to}` mail setting is gone (his yes of 28 Dec 2026). Its sender is kept to know the reports it
 * sent; the report by email starts off, until his tap names a Google account.
 */
function convertMail(raw: unknown) {
  if (!isObject(raw) || raw.mail === undefined) {
    return false;
  }
  if (isObject(raw.mail) && typeof raw.mail.from === "string") {
    raw.pastReportSender ??= raw.mail.from;
  }
  delete raw.mail;
  return true;
}

/** Retire the automatic Git setting without resolving or opening the configured path. */
function dropAgentNotesFolder(raw: unknown) {
  if (
    !isObject(raw) ||
    !isObject(raw.agentService) ||
    !("agentsRepo" in raw.agentService)
  )
    return false;
  delete raw.agentService.agentsRepo;
  return true;
}

function dropPaymentsBackend(raw: unknown) {
  if (!isObject(raw) || !isObject(raw.payments) || !("backend" in raw.payments))
    return false;
  delete raw.payments.backend;
  if (!Object.keys(raw.payments).length) delete raw.payments;
  return true;
}

/** One-time: new installs start with Siri off (owner, 2 Jan 2027); existing files without `phone.siri` keep it on. */
function convertSiriDefault(raw: unknown) {
  if (!isObject(raw)) return false;
  if (raw.phone !== undefined && !isObject(raw.phone)) return false;
  if (isObject(raw.phone) && raw.phone.siri !== undefined) return false;
  raw.phone = isObject(raw.phone)
    ? { ...raw.phone, siri: true }
    : { siri: true };
  return true;
}

const convertSettings = (raw: unknown) =>
  // Each runs, whatever the others changed.
  [
    convertRuntimes,
    convertFlash,
    dropRetiredNumbers,
    convertEverything,
    dropPhoneDictation,
    convertConnectorFalse,
    dropRetiredVoiceTranscriber,
    dropVoiceListensToCalls,
    convertMail,
    dropAgentNotesFolder,
    dropPaymentsBackend,
    convertSiriDefault,
  ]
    .map((convert) => convert(raw))
    .includes(true);

const WithDailyTodoLimit = z.object({
  preferences: z.object({ autoAddDaily: z.number().int().min(0).max(20) }),
});
const OLD_DAILY_DEFAULT = 3;

/** The daily limit on automatic to-dos he had set, still in `path` and not its old default; read before it is dropped. */
export function readRetiredDailyTodoLimit(path: string): number | undefined {
  let raw: unknown;
  try {
    raw = rawSettings(path);
  } catch {
    // Corrupt settings stop the migration itself, with its own error.
    return undefined;
  }
  const read = WithDailyTodoLimit.safeParse(raw);
  return read.success &&
    read.data.preferences.autoAddDaily !== OLD_DAILY_DEFAULT
    ? read.data.preferences.autoAddDaily
    : undefined;
}

const rawSettings = (path: string): unknown =>
  existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : {};

/** Pure check: whether `path` currently contains legacy settings fields requiring `migrateSettingsFile`. */
export function needsSettingsMigration(path = SETTINGS): boolean {
  if (!existsSync(path)) {
    return false;
  }
  try {
    const copy: unknown = JSON.parse(readFileSync(path, "utf-8"));
    return convertSettings(copy);
  } catch {
    return false;
  }
}

/**
 * Explicit settings owner migration (called by host startup admission and staged restore, never inside `readSettings`).
 * Holds `settings.lock`, refuses checkout writes to Life.app's live state (`isAppState`), validates before writing,
 * and saves a dated backup before replacing `settings.json`.
 */
export function migrateSettingsFile(
  path = SETTINGS,
  stateDir = dirname(path),
  options: { staged?: boolean } = {}
): { changed: boolean; settings: Settings } {
  if (!existsSync(path)) {
    return { changed: false, settings: Settings.parse({}) };
  }
  if (
    isPathInAppState(path) ||
    (options.staged !== true && isAppState(stateDir))
  ) {
    if (needsSettingsMigration(path)) {
      throw new Error(
        "settings.json needs migration: only Life.app converts its own state"
      );
    }
    return { changed: false, settings: readSettings(path) };
  }
  return withSyncLock(join(dirname(path), "settings.lock"), () => {
    const raw = rawSettings(path);
    const changed = convertSettings(raw);
    const parsed = Settings.parse(raw);
    if (changed) {
      copyFileSync(
        path,
        `${path}.before-conversion-${clock().toISOString().replaceAll(/[T:]/g, "-")}-${crypto.randomUUID()}`,
        constants.COPYFILE_EXCL
      );
      writeSettings(path, raw);
    }
    return { changed, settings: parsed };
  });
}

/** Pure settings reader: missing file is every default; unmigrated or corrupt file stops the reader without mutating disk. */
export function readSettings(path = SETTINGS): Settings {
  return Settings.parse(rawSettings(path));
}

/** Whole or not at all: a reader never parses half a file (a bad one stops the watcher and the nightly). */
export function writeSettings(path: string, value: unknown) {
  writeWhole(path, `${JSON.stringify(value, null, 2)}\n`);
}

let keptSettings: { raw: string; value: Settings } | undefined;
const scopedSettings = new AsyncLocalStorage<Settings>();

/** Runs `fn` with one snapshot of settings so nested `settings()` calls share a single disk read. */
export function withSettingsSnapshot<T>(fn: (current: Settings) => T): T {
  const current = settings();
  return scopedSettings.run(current, () => fn(current));
}

/** This process's settings, read again whenever the file changes (keyed by content, not mtime, for coarse NTFS ticks). */
export function settings(): Settings {
  const scoped = scopedSettings.getStore();
  if (scoped !== undefined) {
    return scoped;
  }
  let raw: string;
  try {
    raw = readFileSync(SETTINGS, "utf-8");
  } catch (error) {
    if (isObject(error) && error.code === "ENOENT") {
      keptSettings = undefined;
      return Settings.parse({});
    }
    throw error;
  }
  if (keptSettings?.raw === raw) {
    return keptSettings.value;
  }
  const value = Settings.parse(JSON.parse(raw));
  keptSettings = { raw, value };
  return value;
}

export const isAgentServiceOn = (s: Pick<Settings, "agentService">) =>
  isServiceOn(s.agentService, SERVICE_DEFAULTS.agentService);
/** The start of the current requests-only period, unchanged across pauses and restarts. */
export const requestedWorkSince = (): string | undefined =>
  settings().agentService?.requestedWorkSince;

/** The switch preserves pending owner input while starting automatic work from now. */
export const initiativeSince = (): string | undefined =>
  settings().agentService?.initiative?.since;
export const ownerWorkSince = (): string | undefined =>
  requestedWorkSince() ?? settings().agentService?.initiative?.requestedSince;

export const isBackupOn = (s: Pick<Settings, "backup">) =>
  isServiceOn(s.backup, SERVICE_DEFAULTS.backup);
export const isConnectorOn = (s: Pick<Settings, "connector">) =>
  isServiceOn(s.connector, SERVICE_DEFAULTS.connector);

type SettingsInput = z.input<typeof Settings>;
type SettingsParts = {
  [K in keyof SettingsInput]?: SettingsInput[K] | null;
};

/**
 * Writes some parts, keeping the rest (a part set to null is removed: off): the whole is checked before anything is
 * written. One at a time across processes, the file read again under its lock; `parts` may be made from what it holds
 * then. His own changes go through `changeSetting` (`host/settings/settings-gate.ts`); this is for it, seeds and Life's own
 * state (`scripts/gates/imports.test.ts` pins who calls it). `timeoutMs` 0 tries the lock once (`withSyncLock`).
 */
export function setSettings(
  parts: SettingsParts | ((now: Settings) => SettingsParts),
  timeoutMs?: number
) {
  withSyncLock(
    join(LIFE_STATE_DIR, "settings.lock"),
    () => {
      // Read afresh under the write lock, independently of this process's cache.
      const isNew = !existsSync(SETTINGS);
      const now = readSettings(SETTINGS);
      const merged = {
        ...now,
        ...(typeof parts === "function" ? parts(now) : parts),
      };
      if (isNew) {
        if (merged.phone === undefined || merged.phone === null) {
          merged.phone = { siri: false };
        } else if (isObject(merged.phone) && merged.phone.siri === undefined) {
          merged.phone = { ...merged.phone, siri: false };
        }
      }
      const next = Settings.parse(
        Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== null))
      );
      writeSettings(SETTINGS, next);
    },
    undefined,
    timeoutMs
  );
}

/** His preferences as the file holds them now, defaults filled in, read afresh: his `change_setting` applies without a restart. */
export const readPreferences = (): Required<Preferences> => ({
  ...PREFERENCE_DEFAULTS,
  ...settings().preferences,
});

/** Whether he chose Only what I ask: nothing Life thinks of notifies him by itself, whatever sends it. The one check for every sender but the gate, which weighs each card (`gateVerdictOf`). */
export const isOnlyWhatHeAsks = (): boolean =>
  readPreferences().minInterruptImpact === "asked";

/** When enabled ("Draft my replies"), reply-owed matters get a worker on his default runtime even under requests-only. */
export const isAgentRepliesOn = (): boolean =>
  settings().messaging.agentReplies;

/** Whether his phone may show his computer's screen, and a card offer it: off until he turns it on. */
export const isScreenOnPhone = () => settings().host?.screenOnPhone === true;

/** Whether his phone may unlock this computer with the password it keeps: off until he sets it up there. */
export const isUnlockOn = () => settings().host?.unlockFromPhone === true;

/** Whether Life may sign in to a site without asking using the connected 1Password vault: off unless he turned it on in his paired app. */
export const isAutoSignInOn = () => settings().host?.autoSignIn === true;

/** His monthly amount as the file holds it now, read afresh: his `change_setting` reaches the agent service without a restart. */
export const readMonthlyUsd = () => settings().budget?.monthlyUsd;

/** Whether his read receipts and his typing go out into `source`'s chats, read afresh: off unless he turned it on. */
export const readMessagingSignals = (source: string) => {
  const { readReceipts, typing } = settings().messaging;
  const of = (by: Partial<Record<string, boolean>>) => by[source] === true;
  return { readReceipts: of(readReceipts), typing: of(typing) };
};

/** Whether incoming messages on `source` notify his devices, read afresh: off unless he turned it on. */
export const readMessageNotifications = (source: string) =>
  settings().messaging.messageNotifications[source] === true;

/** Default notification level for group chats with no per-chat override, read afresh. */
export const readGroupNotifications = () =>
  settings().messaging.groupNotifications;

/**
 * The model runner the backfill's steps use, read afresh: `backfillEngine`, else his `engine`. Two names for one runner:
 * the backfill may run on another engine than the night, never on none.
 */
export const readBackfillEngine = (
  { backfillEngine, engine }: Settings = settings()
): Engine | undefined => backfillEngine ?? engine;

const TILDE = /^~(?=\/|$)/;

/** Expand only the home prefix, preserving traversal through links. */
export function expand(path: string): string {
  return TILDE.test(path) ? HOME + path.slice(1).replaceAll("/", sep) : path;
}

/** Models selected for agents, including role and project overrides. */
export function selectedPiModels({ agentService: a }: Settings) {
  const selections = [
    a?.defaultSelection,
    a?.roleSelections?.main,
    ...Object.values(a?.scopes ?? {}).map((scope) => scope.selection),
  ];
  const models = new Set<string>();
  if (a?.setupProvider === "pi" && !a.defaultSelection)
    selections.push({ instanceId: "pi" });
  const instanceModel = a?.instanceDefaults?.pi?.model;
  if (instanceModel?.startsWith("openrouter/") === true)
    models.add(instanceModel.slice("openrouter/".length));
  for (const selection of selections) {
    if (selection?.instanceId !== "pi") continue;
    const slug = selection.model ?? a?.instanceDefaults?.pi?.model ?? PI_FLASH;
    if (slug.startsWith("openrouter/"))
      models.add(slug.slice("openrouter/".length));
  }
  return models;
}
