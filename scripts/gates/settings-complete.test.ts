import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Settings } from "@life/server/src/core/settings";
import {
  controlOf,
  SETTING_DEFINITIONS,
  storedSchemaAt,
  unwrapOf,
  VOICE_VALUES,
} from "@life/server/src/wire/settings/setting-definitions";
import { Glob } from "bun";
import { z } from "zod";

// Settings stay complete as the app changes (the owner, 9 Dec 2026): every value he could configure is a setting
// definition, so it reaches the screen, Ask Life and `bun life settings` at once, or is named below with why not.
// Adding, renaming or removing a configurable fails here until its definition is added, moved or deleted.

/** Stored values that are not settings, each with its reason. */
const NOT_SETTINGS: Record<string, string> = {
  "openrouter.mayKeepCopy":
    "Per-model permission recorded only with a tap on a model.",
  "host.autoSignIn":
    "toggled only from his paired phone or Mac app via `/vault/1password/auto-sign-in`, never through `change_setting`",
  "host.pluggedInOnly":
    "Scope of host.neverSleep chosen in the Mac power window, never an independent grant",
  aiDeferred:
    'Setup\'s "set up AI later", cleared by choosing an AI; never a setting of its own',
  "backup.off": "backup's existing service switch preserves its configuration",
  "backup.password":
    "a secret: set by backup's Mac step (`bun life backup start`)",
  "backup.repository":
    "set with the backup's key by its Mac step; `backup` turns it off",
  "connector.off":
    "connector's existing service switch preserves its configuration",
  "agentService.initiative.since":
    "automatic work starts when requests-only is switched off",
  "agentService.initiative.requestedSince":
    "preserves pending owner requests through activation",
  "agentService.setupProvider":
    "the setup tap behind Agents run on, overridden by an explicit default selection",
  "agentService.off":
    "agentService's existing service switch preserves its configuration",
  pastReportSender:
    "how reports mailed before 28 Dec 2026 are known as Life's own, never a want",
  "voice.recordingChoice.at":
    "Life's copy of `voice.keptVoices` and `voice.keptAudio`, which live in the voice server: written with them, never apart",
  "voice.recordingChoice.audio": "the same copy",
  "voice.recordingChoice.revision": "the same copy",
  "voice.recordingChoice.voices": "the same copy",
  lifeChat: "legacy: the retired bot's chat key, read only, never a want",
};

/** The voice server's switches that are no setting of their own, each with its reason. */
const NOT_VOICE_SETTINGS: Record<string, string> = {
  engine: "follows Life's `engine` (reconciled by `reconcileVoiceSwitches`)",
  heyLifeCheck:
    "written by the gate from `voice.heyLifeCheck`, kept in settings.json",
  heyLifeTranscriber:
    "written by the gate from `voice.heyLifeTranscriber`, kept in settings.json for the host's wake clip grant",
  transcriber:
    "written by the gate from `voice.transcriber` (unpin restores automatic language mode)",
};

/** `LIFE_*` variables the server reads: never his configurables (an env-only one is refused), each with its reason. */
const NOT_SETTING_ENV: Record<string, string> = {
  LIFE_BACKUP_KEY:
    "a secret: recovery key passed via environment for unattended backup restore",
  LIFE_BRIDGES_DIR: "a path override for a checkout or a test",
  LIFE_CODE_DIR: "where Life's own code is: the app sets it",
  LIFE_EMBEDDED_T3_DIR:
    "where the embedded T3 server's build is: the app sets it, or a checkout's build",
  LIFE_AGENT_SERVICE_AGENT:
    "the agents' mark in every agent tool's environment (the CLI's refusal)",
  LIFE_DRIVER_PID: "the supervising process, internal",
  LIFE_EVENTKIT: "a process override for the EventKit tool",
  LIFE_LLAMA_SERVER: "a developer's local model server",
  LIFE_LLM: "a developer's model override for benches",
  LIFE_LLM_MOCK_URL:
    "a loopback mock LLM endpoint for tests and measured copies",
  LIFE_MACHINE_DIR: "a path override for a checkout or a test",
  LIFE_NOW: "the clock, for tests and replays",
  LIFE_OWNER_DATA_DIR: "a path override for a checkout or a copy",
  LIFE_PORT: "a process override for a second server",
  LIFE_PUBLIC_MAC_VERSION:
    "the public Mac build's stamp for helper Macs, set by the bundle",
  LIFE_RELEASE_NOTES_PATH:
    "a path override for bundled release notes in tests or dev",
  LIFE_REPLAY_CLOCK: "the replay's clock",
  LIFE_STATE_DIR: "a path override for a checkout or a test",
  LIFE_UPDATE_FEED: "Life's own release infrastructure",
  LIFE_UPDATE_FEED_URL: "Life's own release infrastructure",
  LIFE_VERSION: "the build's stamp",
};

/** Settings that change a host named in SECURITY.md "What leaves the Mac", or a path Life runs: each must be `leaves`. */
const MUST_LEAVE = [
  "reporting.analytics",
  "reporting.diagnostics",
  "reporting.setup",
  "appointmentsCalendar",
  "backfillEngine",
  "connector.origin",
  "agentService.agentsRepo",
  "agentService.claudeLogin",
  "agentService.defaultSelection",
  "agentService.instanceDefaults",
  "agentService.roleSelections",
  "engine",
  "githubRepos",
  "nightlyReportAccount",
  "openrouter.model",
  "openrouter.speed",
  "pastCalendar",
  "portraitEngine",
  "reposFolder",
  "search.semanticModel",
  "sources",
  "screen.remembersWords",
  "todoList",
  "transcription",
  "voice.ai",
  "voice.speechModelsConsent",
  "voice.transcriber",
  "voice.url",
];

/** A safety value or a secret: never a setting. */
const SAFETY = /sendGuard|password|secret|token|apiKey/i;

/** Every stored leaf's path: an object's fields, a union's object's fields beside the union itself. */
function leavesOf(t: z.ZodType, path: string): string[] {
  const bare = unwrapOf(t);
  if (bare instanceof z.ZodObject) {
    return Object.entries(bare.shape).flatMap(([k, v]: [string, unknown]) =>
      v instanceof z.ZodType ? leavesOf(v, path ? `${path}.${k}` : k) : []
    );
  }
  if (
    bare instanceof z.ZodUnion &&
    !(bare instanceof z.ZodDiscriminatedUnion)
  ) {
    return [
      path,
      ...bare.options.flatMap((o) =>
        o instanceof z.ZodType && unwrapOf(o) instanceof z.ZodObject
          ? leavesOf(o, path)
          : []
      ),
    ];
  }
  return [path];
}

const KEYS = new Set(SETTING_DEFINITIONS.map((d) => d.key));
/** A leaf is covered by its own definition, or by one above it that holds the whole part (drawn as its own page). */
const isCovered = (leaf: string) =>
  KEYS.has(leaf) ||
  SETTING_DEFINITIONS.some(
    (d) => !d.kept && d.store === "settings" && leaf.startsWith(`${d.key}.`)
  );

test("settings-complete: every stored setting is a definition or on NOT_SETTINGS with its reason", () => {
  const missing = leavesOf(Settings, "").filter(
    (leaf) => !(isCovered(leaf) || leaf in NOT_SETTINGS)
  );
  expect(missing).toEqual([]);
  // NOT_SETTINGS names only what exists, and nothing that is a setting.
  for (const key of Object.keys(NOT_SETTINGS)) {
    expect([key, storedSchemaAt(key) !== undefined, KEYS.has(key)]).toEqual([
      key,
      true,
      false,
    ]);
  }
});

test("settings-complete: every definition names a stored key, its words, its section and its info", () => {
  for (const d of SETTING_DEFINITIONS) {
    const ok =
      (d.store === "ledger" ||
        (d.store === "voice" ? VOICE_VALUES[d.key] : storedSchemaAt(d.key)) !==
          undefined) &&
      d.label.length > 0 &&
      [d.info.title, d.info.what, d.info.effect, d.info.default].every(
        (w) => w.length > 0
      );
    expect([d.key, ok]).toEqual([d.key, true]);
  }
  expect(KEYS.size).toBe(SETTING_DEFINITIONS.length);
});

test('settings-complete: a list is summed up by its count, so each list has its unit\'s word ("11 sources")', () => {
  const unitless = SETTING_DEFINITIONS.filter(
    (d) => ["list", "multi"].includes(controlOf(d).kind) && !d.unit
  ).map((d) => d.key);
  expect(unitless).toEqual([]);
});

test("settings-complete: a pick of several shows each option by its label, never its id", () => {
  const unlabelled = SETTING_DEFINITIONS.flatMap((d) => {
    const control = controlOf(d);
    return control.kind === "multi"
      ? control.options
          .filter((o) => d.choices?.some((c) => c.value === o) !== true)
          .map((o) => `${d.key}: ${o}`)
      : [];
  });
  expect(unlabelled).toEqual([]);
});

test("settings-leaves: what widens what leaves the Mac, or names a path Life runs, is `leaves`; no safety value or secret is a setting", () => {
  for (const key of MUST_LEAVE) {
    expect([
      key,
      KEYS.has(key) ? settingRulesOf(key) : "not a setting",
    ]).toEqual([key, true]);
  }
  expect([...KEYS].filter((k) => SAFETY.test(k))).toEqual([]);
});

const settingRulesOf = (key: string) =>
  SETTING_DEFINITIONS.find((d) => d.key === key)?.rules.includes("leaves");

test("settings-complete: the server reads no `LIFE_*` variable that is his configurable", () => {
  const read = new Set<string>();
  const dir = join(import.meta.dir, "../../apps/server/src");
  for (const file of new Glob("**/*.ts").scanSync(dir)) {
    if (file.endsWith(".test.ts") || file.startsWith("test-")) {
      continue;
    }
    for (const [, name] of readFileSync(join(dir, file), "utf-8").matchAll(
      /\benv\.(LIFE_\w+)/g
    )) {
      if (name !== undefined) {
        read.add(name);
      }
    }
  }
  expect([...read].filter((n) => !(n in NOT_SETTING_ENV)).toSorted()).toEqual(
    []
  );
});

test("settings-complete: every voice server switch and its vocabulary is a definition that takes what voice takes", () => {
  const api = z
    .object({
      components: z.object({
        schemas: z.object({
          Switches: z.object({
            properties: z.record(
              z.string(),
              z.object({ enum: z.array(z.string()).optional() })
            ),
          }),
          Vocabulary: z.object({
            properties: z.object({
              terms: z.object({ maxItems: z.number() }),
            }),
          }),
        }),
      }),
    })
    .parse(
      JSON.parse(
        readFileSync(
          join(import.meta.dir, "../../apps/voice-server/openapi.json"),
          "utf-8"
        )
      )
    ).components.schemas;
  const switches = Object.entries(api.Switches.properties);
  const voiceKeys = SETTING_DEFINITIONS.filter((d) => d.store === "voice").map(
    (d) => d.key
  );
  const keyOf = (name: string) =>
    voiceKeys.find((k) => k.split(".").at(-1) === name);
  expect(
    switches
      .filter(([name]) => {
        const key = keyOf(name);
        return !(
          (key !== undefined && key !== "") ||
          name in NOT_VOICE_SETTINGS
        );
      })
      .map(([name]) => name)
  ).toEqual([]);
  // Each takes voice's own values: its enum whole.
  const enumSwitches = switches
    .map(([name, prop]) => ({ key: keyOf(name), values: prop.enum }))
    .filter(
      (entry): entry is { key: string; values: string[] } =>
        Boolean(entry.key) && Boolean(entry.values)
    );
  expect(
    enumSwitches.map(({ key, values }) => [
      key,
      values.every((v) => VOICE_VALUES[key]?.safeParse(v).success === true),
    ])
  ).toEqual(enumSwitches.map(({ key }) => [key, true]));
  expect(api.Vocabulary.properties.terms.maxItems).toBe(100);
  expect(voiceKeys).toContain("vocabulary");
});

/** Phone storage holds local state or a cache of Life's settings, never a second configurable. */
const NOT_SETTING_PHONE_STORAGE: Record<string, string> = {
  "messaging.forwardClaims":
    "in-flight forward claim IDs kept across relaunch so the screen can follow them, not a preference",
  "unlock.memory":
    "what this iPhone remembers of its Unlock key per computer (UnlockMemory), never the password",
  e2ePurchasePictures:
    "test-only flag: a UI test asks for the purchase pictures",
  "purchase.attempts":
    "how each approved purchase ended on this iPhone, so a restart never pays it again (PurchaseAttempts)",
  "unlock.pendingPasswordCleanup":
    "local flag tracking an unfinished Unlock password removal after rotation or unpair, not a preference",
  alertSettings:
    "local applied cache of phone warning settings, followed by PhoneSettings",
  appearance: "local cache of phone.appearance for first paint",
  "apple-health.restoreSleepObserver":
    "restores the sleep query at launch after Health setup, never grants access",
  "apple-health.syncedThrough.\\(kind.rawValue)":
    "per-kind Health import cursor",
  e2eAwayLimit: "debug end-to-end launch argument, not a production preference",
  e2eClock: "debug end-to-end launch argument, not a production preference",
  e2eDir: "debug end-to-end launch argument, not a production preference",
  e2eEveryApp: "debug end-to-end launch argument, not a production preference",
  e2eFaceID: "debug end-to-end launch argument, not a production preference",
  e2eFixtures: "debug end-to-end launch argument, not a production preference",
  e2eHeyLife: "debug end-to-end launch argument, not a production preference",
  e2eHostProtocol:
    "debug end-to-end launch argument, not a production preference",
  e2eKeepAnimations:
    "debug end-to-end launch argument, not a production preference",
  e2eMacLink: "debug end-to-end launch argument, not a production preference",
  e2eOpenURL: "debug end-to-end launch argument, not a production preference",
  e2ePaired: "debug end-to-end launch argument, not a production preference",
  e2eRebuildCards:
    "debug end-to-end launch argument, not a production preference",
  e2eReset: "debug end-to-end launch argument, not a production preference",
  e2eScenario: "debug end-to-end launch argument, not a production preference",
  e2eShare: "debug end-to-end launch argument, not a production preference",
  faceNote: "Watch complication note cache",
  fakeOmiUpdate: "debug launch scenario, not a production preference",
  fakePendant: "debug launch scenario, not a production preference",
  heartbeatSchedule: "next heartbeat work schedule",
  importedAudioCheckedBuild:
    "the build that last finished dropping the old app's recordings the server holds",
  incidentReducer: "notification deduplication state",
  keptEvents: "bounded extension diagnostics queue",
  lastLibrarySwitch: "last library export/import result shown locally",
  lastPairedVoiceServerID:
    "last Voice server identity; preserves upload state when reconnecting",
  lastPendantDeviceID:
    "last paired pendant device identifier; keeps uploading retained recordings after forgetting a pendant",
  "life.hideInLife.explained":
    "one-time marker that the first Hidden in Life toast explanation has been shown on this phone",
  "life.hostPlatform":
    "whether the paired computer is a Mac or Windows, as it last said; pictures its own window while out of reach",
  "life.hostUpdateAcknowledgedFailure":
    "last host update failure attempt acknowledged on this device so the same failure banner does not repeat",
  "life.hostUpdateAttempt":
    "expected host version after an approved update tap so confirmation survives launch",
  "life.hostUpdateLostSince":
    "timestamp when contact with the updating host was lost so timeout recovery survives launch",
  "life.hostUpdatePhoneHandoff":
    "expected phone build after opening the store for an update so return checks completion across launch",
  lifeEndpoint: "paired connector endpoint; device-local pairing state",
  lightBrightnessLevel:
    "last brightness applied to this pendant; phone.pendantLight owns the setting",
  "liveVoice.presence.\\(name(of: target))":
    "whether each paired Life had a live voice ready, for the composer's first frame",
  "paused.\\(key).\\(client)":
    "local unconfirmed stop marker per reporting kind and paired Life, so a revoked stop survives relaunch until a newer consent period is read",
  "mac.messaging.listWidth":
    "device-local Mac Catalyst messaging list column width, not a synced Life setting",
  "mac.search.listWidth":
    "device-local Mac Catalyst search list column width, not a synced Life setting",
  "mac.settings.columnWidth":
    "device-local Mac Catalyst Settings column width, not a synced Life setting",
  "mac.sidebar.collapsed":
    "device-local Mac Catalyst sidebar collapsed state, not a synced Life setting",
  "mac.sidebar.width":
    "device-local Mac Catalyst sidebar column width, not a synced Life setting",
  macPairingWasRevoked:
    "device-local flag showing that the Mac app pairing was revoked until paired again",
  macReach: "last connector reachability state",
  haptics: "local cache of phone.haptics, followed by PhoneSettings",
  "settings.reminders":
    "until when he put a first-screen card off with its ✕; it changes no setting and stays on this phone",
  "settings.repairs":
    "which fixes he opened from this phone, so one that didn't hold a week says so; it changes no setting",
  "settings.developer.shown":
    "whether Settings lists Developer on this phone; its settings live in Life",
  "messaging.rows":
    "local cache of phone.messagingRows, followed by PhoneSettings",
  noPendantUnsent: "pending onboarding answer to be sent to Life",
  onboarding: "device-local onboarding progress",
  pairedServer: "paired voice endpoint; device-local pairing state",
  pairedServerMacLink: "paired Mac relay link; device-local pairing state",
  pendantRecordingMode:
    "whether this pendant was last recording or paused, a fallback after a relaunch; the pendant owns it",
  pendantChanges: "last notified pendant state",
  pendantKind: "paired pendant device kind",
  pendantPeripheral: "paired Bluetooth peripheral id",
  pendantPhoneStamp:
    "device-bound stamp pairing a remembered pendant to this iPhone across backups",
  pendantSnapshot: "widget cache of pendant status",
  pendantState: "AppGroup cache of pendant pairing state for widgets",
  cachedThreadExchanges:
    "short-lived NotificationService snapshot cache for 0 ms thread tap handoff",
  pendingSpokenWake:
    "short-lived on-device Hey Life wake timestamp for cold-tap pending bubble",
  notificationWording:
    "paired cache of phone.notificationWording for the push extension",
  notificationSounds:
    "paired cache of phone.notificationSounds for the push extension",
  notificationSoundsPairing:
    "the pairing the notificationSounds cache was read from",
  phoneSettingsMovedKeys: "per-key settings migration markers",
  playbackEvictedAt: "last playback-cache eviction time",
  pushToken: "device APNs registration",
  pushTokenSent: "last APNs registration acknowledged by the server",
  pushTokenSentAt:
    "timestamp of last APNs registration acknowledgment for bounded 6 h refresh",
  "life.hostMoveState":
    "persisted pairing-scoped moving state while the paired computer is being moved",
  "life.reportedPendant.state":
    "cached host-reported pendant state for offline and relaunch continuity",
  "reporting.heldDictationFailures":
    "held failed-dictation reports waiting for Life to confirm consent and accept them",
  recordingGlance: "Watch cache of current recording status",
  watchGlanceSequence: "monotonic Watch relay cursor",
  watchSnapshot:
    "Watch cache of latest WatchSnapshot (waiting cards, next event, active work)",
  watchSnapshotSequence: "monotonic Watch snapshot relay cursor",
  webAddressDone: "pairings whose one-time web-address setup completed",
  webAddressTried: "retry timing for one-time web-address setup",
  reminderMinuteSounds: "the sound each minute-by-minute reminder was set with",
  reminderAnswers: "his reminder answers waiting to reach Life",
  reminderPlan: "reminder rings no longer set, for a Later after one sounded",
  reminderPlanToSet: "the reminder rings this phone is to have set",
  AppleActionOnDoubleClick:
    "read-only macOS system preference for titlebar double-click action",
  reminderAlarms: "which reminder alarms this phone set",
};

const PHONE_DEFAULTS_KEY = /^.*\bforKey:\s*(.+?)\s*$/s;
const PHONE_APP_STORAGE_KEY = /^\s*("(?:\\.|[^"\\])*"|[\w.]+)(?:\s*,|\s*$)/;
const PHONE_KEY_LITERAL = /^"(?:\\.|[^"\\])*"$/;
const PHONE_KEY_SYMBOL = /^[\w.]+$/;
const PHONE_TEST_PATH = /(^|\/)(Tests|\.build)\//;

/** The arguments of a Swift call, keeping quoted and nested parentheses intact. */
function swiftCallBodyOf(source: string, start: number) {
  let depth = 1;
  let quoted = false;
  let end = start;
  for (; end < source.length && depth > 0; end += 1) {
    const c = source[end];
    if (c === "\\") {
      end += 1;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
    }
    if (quoted) {
      continue;
    }
    if (c === "(") {
      depth += 1;
    }
    if (c === ")") {
      depth -= 1;
    }
  }
  return source.slice(start, end - 1);
}

function phoneStorageKeyOf(
  expression: string,
  source: string,
  constants: string
) {
  if (PHONE_KEY_LITERAL.test(expression)) {
    return expression.slice(1, -1);
  }
  if (!PHONE_KEY_SYMBOL.test(expression)) {
    return `unresolved:${expression}`;
  }
  const parts = expression.split(".");
  const name = parts.at(-1);
  const [type] = parts;
  const scope =
    parts.length > 1 && type !== "Self" && type !== "Key"
      ? (constants.split(
          new RegExp(`(?:enum|struct|class)\\s+${type}\\b`)
        )[1] ?? "")
      : source;
  const declaration = new RegExp(
    `\\b(?:let|var)\\s+${name}(?:\\s*:\\s*String)?\\s*=\\s*("(?:\\\\.|[^"\\\\])*")`
  ).exec(scope);
  return declaration?.[1]?.slice(1, -1) ?? `unresolved:${expression}`;
}

/** Defaults calls, including injected suites and AppGroup aliases; decoder/dictionary forKey calls are excluded. */
function phoneStorageKeysOf(
  source: string,
  constants: string = source
): string[] {
  const keys: string[] = [];
  // Find typed/inferred defaults receivers as well as the shared app-group suite.
  const receivers = new Set(["UserDefaults.standard", "AppGroup.defaults"]);
  const addReceiver = (name: string) => {
    receivers.add(name);
    receivers.add(`self.${name}`);
    receivers.add(`Self.${name}`);
  };
  for (const m of source.matchAll(
    /\b(?:let|var|_)?\s*(\w+)\s*(?::\s*UserDefaults\b|=\s*UserDefaults\b)/g
  )) {
    if (m[1] !== undefined && m[1] !== "") {
      addReceiver(m[1]);
    }
  }
  for (const [, alias, original] of source.matchAll(
    /\b(?:let|var)\s+(\w+)\s*=\s*([\w.]+)/g
  )) {
    if (
      alias !== undefined &&
      alias !== "" &&
      original !== undefined &&
      original !== "" &&
      receivers.has(original)
    ) {
      addReceiver(alias);
    }
  }
  const calls =
    /(@AppStorage\s*\(|\b(UserDefaults\([^)]*\)|[\w.]+)[!?]?\.\w+\s*\()/g;
  for (const match of source.matchAll(calls)) {
    const receiver =
      match[2] !== undefined && match[2] !== "" ? match[2] : undefined;
    if (
      receiver !== undefined &&
      !(receivers.has(receiver) || receiver.startsWith("UserDefaults("))
    ) {
      continue;
    }
    const start = match.index + match[0].length;
    const body = swiftCallBodyOf(source, start);
    const expression = (
      receiver !== undefined ? PHONE_DEFAULTS_KEY : PHONE_APP_STORAGE_KEY
    ).exec(body)?.[1];
    if (expression !== undefined && expression !== "") {
      keys.push(phoneStorageKeyOf(expression, source, constants));
    } else {
      keys.push(`unresolved:${match[0]}`);
    }
  }
  return keys;
}

test("phone-storage-complete: every Swift defaults key has an explicit non-setting reason", () => {
  const dir = join(import.meta.dir, "../../apps/ios");
  const files = [...new Glob("**/*.swift").scanSync(dir)]
    .filter((f) => !PHONE_TEST_PATH.test(f))
    .sort((a, b) => a.localeCompare(b));
  const constants = files
    .map((f) => readFileSync(join(dir, f), "utf-8"))
    .join("\n");
  const found = files.flatMap((file) => {
    const source = readFileSync(join(dir, file), "utf-8");
    return phoneStorageKeysOf(source, `${source}\n${constants}`).map(
      (key) => key
    );
  });
  expect(found.filter((key) => key.startsWith("unresolved:"))).toEqual([]);
  expect(
    [...new Set(found)]
      .filter((key) => {
        const reason = NOT_SETTING_PHONE_STORAGE[key];
        return reason === undefined || reason === "";
      })
      .toSorted()
  ).toEqual([]);
  expect(
    Object.keys(NOT_SETTING_PHONE_STORAGE).filter((key) => !found.includes(key))
  ).toEqual([]);
  expect(
    Object.values(NOT_SETTING_PHONE_STORAGE).every(
      (reason) => reason.trim().length > 0
    )
  ).toBe(true);
});

test("phone-storage-complete: literals, aliases and unresolved keys cannot bypass the gate", () => {
  expect(
    phoneStorageKeysOf(`
    @AppStorage("newSetting") var choice = false
    let cache = UserDefaults.standard
    cache.set(true, forKey: "anotherSetting")
    func read(_ suite: UserDefaults) { suite.bool(forKey: missingKey) }
    AppGroup.defaults.data(forKey: "sharedSetting")
    UserDefaults(suiteName: "suite")!.set(true, forKey: "inlineSetting")
    let knownKey = "oneTimeMarker"
    cache.set(true, forKey: knownKey + "suffix")
    cache.register(defaults: ["hiddenSetting": true])
    UserDefaults.standard.set(true, forKey: Self.knownKey)
    self.cache.set(true, forKey: "selfSetting")
    suite?.set(true, forKey: "optionalSetting")
    suite!.set(true, forKey: "forcedSetting")
  `)
  ).toEqual([
    "newSetting",
    "anotherSetting",
    "unresolved:missingKey",
    "sharedSetting",
    "inlineSetting",
    'unresolved:knownKey + "suffix"',
    "unresolved:cache.register(",
    "oneTimeMarker",
    "selfSetting",
    "optionalSetting",
    "forcedSetting",
  ]);
});

test("design settings fixture only names current setting definitions", () => {
  const fixture = z
    .object({ settings: z.array(z.object({ key: z.string() })) })
    .parse(
      JSON.parse(readFileSync("fixtures/design/read_settings.json", "utf-8"))
    );
  const keys = new Set(SETTING_DEFINITIONS.map((d) => d.key));
  for (const setting of fixture.settings) {
    expect(keys.has(setting.key), setting.key).toBe(true);
  }
});

const SETTING_KEY_CHECK = /\.key\s*[!=]=\s*"/;
const SETTING_KEY_MEMBERSHIP = /\.contains\(setting\.key\)/;
test("settings-visibility-needs: Swift Settings never selects visibility by a setting key", () => {
  const root = "apps/ios/Life/Settings";
  for (const file of new Glob("**/*.swift").scanSync(root)) {
    const source = readFileSync(join(root, file), "utf-8");
    expect(source, file).not.toMatch(SETTING_KEY_CHECK);
    expect(source, file).not.toMatch(SETTING_KEY_MEMBERSHIP);
  }
});

test("settings-write-trust-has-one-authorizer", () => {
  for (const file of ["setting-tools", "design-tools", "pairing-tools"]) {
    const source = readFileSync(
      `apps/server/src/host/http/tools/${file}.ts`,
      "utf-8"
    );
    expect(source).toContain("writeAuthorizationOf(caller, said");
    expect(source).not.toContain("caller.hisWords(");
    expect(source).not.toContain("said === undefined");
  }
});

test("a pendant brightness sync never prompts for a hardware check", () => {
  const root = readFileSync("apps/ios/Life/Root/RootView.swift", "utf-8");
  const capture = readFileSync(
    "apps/ios/Life/Pendant/CaptureStore.swift",
    "utf-8"
  );
  expect(root).not.toContain("Did the light change?");
  expect(capture).not.toContain("needsLightCheck");
  expect(capture).toContain("setLightBrightness(wanted)");
});

/** The keys a phone's code asks Life for or changes; a route (`.setting("privacy/hidden")`) is not a key. */
const phoneKeysIn = (source: string) =>
  [
    ...source.matchAll(
      /(?:\.setting|\bchangeSetting|\bSettingChangeRequest(?:\.Change)?)\(\s*(?:key:\s*)?"([a-z][\w.]*)"/g
    ),
  ].flatMap((m) => m[1] ?? []);

/** Every key a phone's `SettingNames` names, with the words after it: its name, then the older ones. */
const phoneNamesIn = (source: string) =>
  source
    .slice(source.search(/\b(?:let|val) all\b/))
    .split(/(?="[a-z][\w.]*"(?::| to )\s*)/)
    .slice(1)
    .map((entry) => [...entry.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? ""))
    .toSorted((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));

test("the phones name only settings Life has, and call each by the same names", () => {
  const swift = readFileSync(
    "apps/ios/LifeWire/Sources/LifeWire/Models/SettingNames.swift",
    "utf-8"
  );
  const kotlin = readFileSync(
    "apps/android/app/src/main/kotlin/com/ericedouard/life/settings/SettingNames.kt",
    "utf-8"
  );
  expect(phoneNamesIn(swift).length).toBeGreaterThan(20);
  expect(phoneNamesIn(swift)).toEqual(phoneNamesIn(kotlin));

  const named = [swift, kotlin].flatMap((source) =>
    [...source.matchAll(/"([a-z][\w.]*)"(?::| to )/g)].flatMap(
      (m) => m[1] ?? []
    )
  );
  const asked = ["apps/ios", "apps/mac", "apps/android/app/src/main"].flatMap(
    (root) =>
      [...new Glob("**/*.{swift,kt}").scanSync(root)]
        .filter((path) => !/(?:^|\/)(?:Tests|LifeE2E|\.build)\//.test(path))
        .flatMap((path) => phoneKeysIn(readFileSync(join(root, path), "utf-8")))
  );
  expect(asked.length).toBeGreaterThan(5);
  expect([...named, ...asked].filter((key) => !KEYS.has(key))).toEqual([]);
});

test("a phone's made-up setting key is caught, a route is not", () => {
  expect(
    phoneKeysIn(`case .look: view.setting("not.aSetting")
      api.changeSetting("bogus.key", true)
      SettingChangeRequest(key: "fake.key", value: .bool(true))
      case .settings(.setting("privacy/hidden")): return true`)
  ).toEqual(["not.aSetting", "bogus.key", "fake.key"]);
});
