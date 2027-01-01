import { join, sep } from "node:path";

import { z } from "zod";

import { agentProviderByDriver } from "./agent-providers";
import { clock, isMeasuredCopy } from "./clock";
import { readJson } from "./files";
import { Reporting } from "./reporting-consent";

export { Consent, Reporting } from "./reporting-consent";

// Only a public Life EU ingestion token belongs here. No project means no network.
declare const LIFE_POSTHOG_PROJECT: string;
const PROJECT: string =
  typeof LIFE_POSTHOG_PROJECT === "string" ? LIFE_POSTHOG_PROJECT : "";
declare const LIFE_RELEASE: string;
export const RELEASE: string =
  typeof LIFE_RELEASE === "string" ? LIFE_RELEASE : "development";

// Keep the full set closed even at the capture boundary. No T3 strings enter the event name.
const ProviderIssue = z.enum([
  "plan_limit",
  "limit_unknown",
  "failed",
  "sign_in_failed",
  "update_failed",
  "backup_failed",
  "backup_plan_limit",
  "backup_limit_unknown",
]);
const ProviderFailure = z.templateLiteral([
  "provider_",
  z.enum(["codex", "claude", "other"]),
  "_",
  ProviderIssue,
]);
export type ProviderDiagnostic = z.infer<typeof ProviderFailure>;

export function providerDiagnosticOf(
  driver: string | undefined,
  issue: z.infer<typeof ProviderIssue>
): ProviderDiagnostic {
  const engine = agentProviderByDriver(driver)?.engine;
  const family = engine === "codex" || engine === "claude" ? engine : "other";
  return `provider_${family}_${issue}`;
}

const Failures = z
  .enum([
    "crash",
    "hang",
    "cpu_exception",
    "disk_write_exception",
    "app_error",
    "server_error",
    "host_crash",
    "run_error",
    "host_setup_failed",
    "host_migration_failed",
    "host_update_failed",
    "host_update_rolled_back",
    "host_update_needs_help",
    "account_check_failed",
    "voice_service_failed",
    "voice_feed_failed",
    "spoken_request_failed",
    "ask_start_failed",
    "ask_refused_signed_out",
    "ask_refused_memory_only",
    "ask_refused_account_mismatch",
    "ask_refused_model_unavailable",
    "ask_refused_account_unavailable",
    "ask_refused_check_unavailable",
    "ask_refused_missing_host_hooks",
    "ask_provider_failed",
    "ask_stream_lost",
    "ask_host_stopped",
    "ask_no_answer",
    "ask_interrupted",
    "wake_voice_unverified",
    "wake_voice_not_set_up",
    "wake_no_request",
    "wake_transcript_failed",
    "pendant_press_failed",
    "speech_upload_failing",
    "speech_upload_deferred",
    "speech_upload_waiting",
    "archive_failed",
    "memory_failed",
    "bridge_failed",
    "linking_code_stalled",
    "link_client_outdated",
    "link_disconnected",
    "link_pairing_failed",
    "link_rate_limited",
    "link_unknown_step",
    "chat_sync_failed",
    "translation_failed",
    "watch_failed",
    "windows_host_failed",
    "web_address_failed",
    "computer_screen_failed",
    "person_pictures_failed",
    "backup_failed",
    "backfill_failed",
    "mac_link_failed",
    "gateway_failed",
    "search_worker_failed",
    "voice_naming_failed",
    "voice_speech_failed",
    "import_failed",
    "restore_failed",
    "delete_failed",
    "todo_failed",
    "calendar_failed",
    "matter_failed",
    "unlock_failed",
    "admin_failed",
    "sign_in_failed",
    "draft_send_failed",
    "email_failed",
    "agent_cycle_failed",
  ])
  .or(ProviderFailure);
const SAFE_STEP = /^[a-zA-Z0-9_.-]+$/u;
/** Never forward a log field. Only a fixed failure category goes to PostHog EU under Share error reports. */
const runFailureOf = (step: unknown): z.infer<typeof Failures> => {
  switch (step) {
    case "crash":
      return "host_crash";
    case "watch.codex":
    case "supervisor":
    case "embedder.model":
    case "setup-reporting":
    case "setup-steps.read":
    case "broken-setup.look":
    case "http.embedder-on-pair":
      return "host_setup_failed";
    case "startup-admission":
      return "host_migration_failed";
    case "sign-in.claude":
      return "account_check_failed";
    case "voice.secrets":
      return "voice_service_failed";
    case "watch.arrivals.voice":
      return "voice_feed_failed";
    case "watch.hear":
      return "spoken_request_failed";
    case "watch.hear_press":
      return "pendant_press_failed";
    case "backup":
      return "backup_failed";
    case "backfill":
    case "backfill.week_skipped":
    case "past":
      return "backfill_failed";
    case "bridges":
      return "bridge_failed";
    case "bridge.linking-code":
      return "linking_code_stalled";
    case "bridge.link.client-outdated":
      return "link_client_outdated";
    case "bridge.link.disconnected":
      return "link_disconnected";
    case "bridge.link.pairing-failed":
      return "link_pairing_failed";
    case "bridge.link.rate-limited":
      return "link_rate_limited";
    case "bridge.link.unknown-step":
      return "link_unknown_step";
    case "archive":
      return "archive_failed";
    case "watch":
      return "watch_failed";
    case "import":
      return "import_failed";
    case "appointments":
      return "calendar_failed";
    case "search.worker":
      return "search_worker_failed";
    case "naming-queue":
      return "voice_naming_failed";
    case "codex.update":
      return "host_update_failed";
    case "imessage-automation.check":
      return "chat_sync_failed";
    case "daily-todo-limit.commit":
    case "todo.matter-steps":
      return "todo_failed";
    case "move.restore.voice-start":
      return "restore_failed";
    case "draft.send-files":
    case "peer.card_send_failed":
      return "draft_send_failed";
    case "meaning.waits":
    case "rule-matches":
      return "agent_cycle_failed";
    default:
      break;
  }
  if (typeof step !== "string" || !SAFE_STEP.test(step)) {
    return "run_error";
  }
  if (step.startsWith("archive.")) return "archive_failed";
  if (step.startsWith("memory.")) return "memory_failed";
  if (step.startsWith("bridge.")) return "bridge_failed";
  if (step.startsWith("chat-sync.")) return "chat_sync_failed";
  if (step.startsWith("watch.translations.")) return "translation_failed";
  if (step.startsWith("watch.")) return "watch_failed";
  if (step.startsWith("windows.") || step.startsWith("windows-update"))
    return "windows_host_failed";
  if (step.startsWith("web-address.")) return "web_address_failed";
  if (step.startsWith("computer-screen.")) return "computer_screen_failed";
  if (step.startsWith("person-pictures.")) return "person_pictures_failed";
  if (step.startsWith("host-update.")) return "host_update_failed";
  if (step.startsWith("backup.")) return "backup_failed";
  if (step.startsWith("mac-link.")) return "mac_link_failed";
  if (step.startsWith("gateway.")) return "gateway_failed";
  if (step.startsWith("voice-naming.")) return "voice_naming_failed";
  if (step.startsWith("voice.")) return "voice_speech_failed";
  if (step.startsWith("import.")) return "import_failed";
  if (step.startsWith("delete.")) return "delete_failed";
  if (step.startsWith("unlock.")) return "unlock_failed";
  if (step.startsWith("admin.")) return "admin_failed";
  if (
    step.startsWith("sign-in.") ||
    step.startsWith("browser-profiles.") ||
    step.startsWith("kept-sign-ins.") ||
    step.startsWith("site-browser.") ||
    step.startsWith("site-sign-in.")
  )
    return "sign_in_failed";
  if (step.startsWith("appointmentsCalendar.")) return "calendar_failed";
  if (
    step.startsWith("matter.") ||
    step.startsWith("matter-observer.") ||
    step.startsWith("owner-step-look")
  )
    return "matter_failed";
  if (step.startsWith("email.")) return "email_failed";
  return "run_error";
};
const Features = z.enum(["life_asked", "messages_searched"]);
const HostVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/u);
// The computer's own update, each step once per version: the versions alone, never a reason or a path.
const HostUpdateEvent = z.strictObject({
  event: z.literal("host_update_step"),
  from: HostVersion.optional(),
  step: z.enum(["offered", "downloading", "installing", "started"]),
  to: HostVersion,
});
// Paired phone setup, pairing, voice training and sync via POST /reporting/phone.
// Only fixed categories, numeric versions and whole seconds in the prior step or since the visit began.
const THIRTY_DAYS_IN_SECONDS = 2_592_000;
const Seconds = z.int().nonnegative().max(THIRTY_DAYS_IN_SECONDS);
const PendantKind = z.enum(["omi", "limitless"]);
// A firmware version as numbers alone ("1.1.20", "3.0.19"): never the raw text a device sent.
const FirmwareVersion = z.string().regex(/^\d{1,3}(\.\d{1,5}){1,3}$/u);
// New screen observations carry the numeric phone build (iOS YYYYMMDD.HHMM or Android VERSION_CODE),
// never a free-form version or a device identifier.
// Keep the original payloads unchanged so an older host can still accept their setup steps.
const PhoneBuild = z
  .string()
  .regex(/^(?:[0-9]{8}\.[0-9]{4}|[0-9]{1,10})$/u)
  .optional();
const Platform = z.enum(["ios", "android", "macos", "windows"]);
type Platform = z.infer<typeof Platform>;
const PhonePlatform = z.enum(["ios", "android"]).optional();
const HOST_PLATFORM: "macos" | "windows" = sep === "\\" ? "windows" : "macos";

const UiSurface = z.enum([
  "pairing",
  "onboarding",
  "pendant_pair",
  "pendant_sync",
  "pendant_update",
  "voice_setup",
  "hey_life",
  "ask_life",
  "chat_list",
  "chat_send",
  "card_action",
  "backup",
  "updates",
  "sign_in",
  "computer_screen",
  "web_address",
  "whatsapp_import",
  "ai_setup",
  "settings",
  "matter",
  "person",
  "artifact_preview",
  "host_start",
  "activity",
  "other",
]);
const UiFailureEvent = z.strictObject({
  event: z.literal("ui_failure"),
  surface: UiSurface,
  action: z.enum(["shown", "retry"]),
  attempt: z.int().min(1).max(20),
  prevSurface: UiSurface.optional(),
  platform: Platform.optional(),
  phoneBuild: PhoneBuild,
});
type UiFailureEvent = z.infer<typeof UiFailureEvent>;

// Up to four language codes ("en,fr"): never a region, a keyboard's name or any other text.
const LanguageCodes = z.string().regex(/^[a-z]{2,3}(?:,[a-z]{2,3}){0,3}$/u);
// Why a dictation on a phone or Mac app brought no words, on each side, and how a later try went. Never words or audio.
const DictationFailureEvent = z.strictObject({
  event: z.literal("dictation_failure"),
  phone: z.enum([
    "sure",
    "doubtful",
    "no_words",
    "model_missing",
    "unsupported",
    "failed",
    "unknown",
  ]),
  computer: z.enum([
    "not_asked",
    "not_paired",
    "heard",
    "no_words",
    "unreachable",
    "timed_out",
    "not_ready",
    "off",
    "refused",
    "failed",
  ]),
  languages: LanguageCodes.optional(),
  missing: LanguageCodes.optional(),
  // Why Apple's speech failed: an error's family and number, never its text.
  appleError: z
    .string()
    .regex(/^(?:speech|url|cocoa|posix|other|life):-?\d{1,6}$/u)
    .optional(),
  outcome: z.enum([
    "failed",
    "recovered_by_itself",
    "recovered_by_retry",
    "retry_failed",
  ]),
  platform: Platform.optional(),
  phoneBuild: PhoneBuild,
});
/** Reported under Share error reports, though a phone sends it as an event of its own. */
const FailureEvent = z.union([UiFailureEvent, DictationFailureEvent]);

const VoiceStage = z.enum([
  "transcribe_job",
  "cutter",
  "grouping",
  "excerpts",
  "hey_life",
  "wake_flywheel",
  "audio_tiering",
  "cold_pack",
  "backup",
  "reconcile",
  "identity",
  "http_route",
  "crash",
  "other",
]);
type VoiceStage = z.infer<typeof VoiceStage>;

const RepeatBucket = z.enum(["1", "2-5", "6-20", "21+"]);
type RepeatBucket = z.infer<typeof RepeatBucket>;

const repeatBucketOf = (count: number): RepeatBucket =>
  count <= 1 ? "1" : count <= 5 ? "2-5" : count <= 20 ? "6-20" : "21+";

/** Why a computer update failed: a fixed word from Life's own updater, never an error's text. */
const HostUpdateFailureCause = z.enum([
  "busy_timeout",
  "check_failed",
  "disk_space",
  "download",
  "job_stuck",
  "other",
  "permission",
  "signature",
  "still_running",
  "unpack",
  "watcher",
]);

const DiagnosticContext = z
  .strictObject({
    updateCause: HostUpdateFailureCause.optional(),
    platform: Platform.optional(),
    phoneBuild: PhoneBuild,
    httpStatus: z.int().min(100).max(599).optional(),
    voiceStage: VoiceStage.optional(),
    repeatBucket: RepeatBucket.optional(),
  })
  .optional();
type DiagnosticContext = z.infer<typeof DiagnosticContext>;

const DurationBucket = z.enum(["<2s", "2-10s", "10-60s", "60-300s", "300s+"]);
type DurationBucket = z.infer<typeof DurationBucket>;
const durationBucketOf = (ms: number): DurationBucket =>
  ms < 2000
    ? "<2s"
    : ms < 10_000
      ? "2-10s"
      : ms < 60_000
        ? "10-60s"
        : ms < 300_000
          ? "60-300s"
          : "300s+";
const LatencyBucket = z.enum([
  "<100ms",
  "100-500ms",
  "0.5-2s",
  "2-10s",
  "10s+",
]);
const Arch = z.enum(["arm64", "x64", "other"]);
const OsMajor = z.string().regex(/^[a-z0-9_]{1,20}$/u);
const RamBucket = z.enum(["<8gb", "8-16gb", "16-32gb", ">32gb"]);
const CountBucket = z.enum(["1", "2", "3+"]);
type CountBucket = z.infer<typeof CountBucket>;
const countBucketOf = (count: number): CountBucket =>
  count <= 1 ? "1" : count === 2 ? "2" : "3+";

const InstallActiveEvent = z.strictObject({
  event: z.literal("install_active"),
  hasPhone: z.boolean(),
  hasPendant: z.boolean(),
  hasBackup: z.boolean(),
  hasAgentService: z.boolean(),
  hasVoice: z.boolean(),
  arch: Arch.optional(),
  osMajor: OsMajor.optional(),
  ramBucket: RamBucket.optional(),
});

const FeatureName = z.enum([
  "memory_search",
  "memory_read_day",
  "memory_read_person",
  "memory_correct",
  "memory_delete",
  "card_answered",
  "draft_sent",
  "chat_list_read",
  "chat_read",
  "message_translated",
  "chat_act",
  "agent_task_started",
  "todo_changed",
  "appointment_changed",
  "matter_read",
  "backup_action",
  "dictation",
  "siri_intent",
  "widget_tap",
  "screen_control",
  "unlock",
  "other",
]);

const FeatureUsedEvent = z.strictObject({
  event: z.literal("feature_used"),
  feature: FeatureName,
  callerKind: z.enum(["phone", "agent", "connector"]).optional(),
  outcome: z.enum(["ok", "error", "cancelled"]).optional(),
  latencyBucket: LatencyBucket.optional(),
  platform: Platform.optional(),
  phoneBuild: PhoneBuild,
});

const PhoneFeatureUsedEvent = z.strictObject({
  event: z.literal("feature_used"),
  feature: FeatureName,
  callerKind: z.enum(["phone", "agent", "connector"]).optional(),
  outcome: z.enum(["ok", "error", "cancelled"]).optional(),
  latencyBucket: LatencyBucket.optional(),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const CardDraftEditedEvent = z.strictObject({
  event: z.literal("card_draft_edited"),
  editCountBucket: CountBucket,
});

const CardWithdrawnEvent = z.strictObject({
  event: z.literal("card_withdrawn"),
  by: z.enum(["owner", "undo", "expired", "superseded", "other"]),
});

const LifeAskStoppedEvent = z.strictObject({
  event: z.literal("life_ask_stopped"),
  phase: z.enum(["queued", "streaming", "tool_running"]),
  elapsedBucket: DurationBucket,
});

const AppRevokedEvent = z.strictObject({
  event: z.literal("app_revoked"),
  kind: z.enum(["phone", "agent", "other"]),
});

const SettingToggledEvent = z.strictObject({
  event: z.literal("setting_toggled"),
  settingKey: z.enum([
    "agentService",
    "backup",
    "connector",
    "updateChecks",
    "updateDownloads",
    "neverSleep",
    "screenOnPhone",
    "unlockFromPhone",
    "voice_speakers",
    "voice_transcriber",
    "phone_siri",
    "phone_androidSyncOn",
    "messaging_readReceipts",
    "messaging_typing",
    "messaging_agentReplies",
    "other",
  ]),
  to: z.enum(["on", "off"]),
  togglesIn60sBucket: CountBucket,
});
type SettingToggledKey = z.infer<typeof SettingToggledEvent>["settingKey"];

const AppSessionEvent = z.strictObject({
  event: z.literal("app_session"),
  startKind: z.enum([
    "cold",
    "warm",
    "shortcut",
    "push",
    "widget",
    "siri",
    "share",
  ]),
  durationBucket: DurationBucket,
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const ScreenDwellEvent = z.strictObject({
  event: z.literal("screen_dwell"),
  surface: UiSurface,
  prevSurface: UiSurface.optional(),
  dwellBucket: DurationBucket,
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const ReadLatencyEvent = z.strictObject({
  event: z.literal("read_latency"),
  surface: UiSurface,
  bucketMs: LatencyBucket,
  outcome: z.enum(["ok", "timeout", "error"]),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const NetworkStateChangedEvent = z.strictObject({
  event: z.literal("network_state_changed"),
  state: z.enum(["online", "offline", "host_unreachable"]),
  durationBucket: DurationBucket.optional(),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const WorkerRunEvent = z.strictObject({
  event: z.literal("worker_run"),
  worker: z.enum([
    "push_token",
    "news",
    "upload",
    "health_sync",
    "sign_in",
    "due_alert",
    "other",
  ]),
  outcome: z.enum(["ok", "retry", "failed"]),
  attemptBucket: CountBucket.optional(),
  durationBucket: LatencyBucket.optional(),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const PushEvent = z.strictObject({
  event: z.literal("push_event"),
  kind: z.enum(["ask", "reminder", "news", "card", "token", "other"]),
  outcome: z.enum([
    "received",
    "deleted",
    "token_ok",
    "token_failed",
    "timeout",
  ]),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const PermissionStateEvent = z.strictObject({
  event: z.literal("permission_state"),
  permission: z.enum([
    "notifications",
    "bluetooth",
    "location",
    "microphone",
    "health",
    "contacts",
    "fda",
    "automation",
    "screen_recording",
    "exact_alarm",
    "other",
  ]),
  state: z.enum(["granted", "denied", "denied_permanently", "revoked"]),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

const HostPlatform = z.enum(["macos", "windows"]);

const MacAppSessionEvent = z.strictObject({
  event: z.literal("app_session"),
  startKind: AppSessionEvent.shape.startKind,
  durationBucket: DurationBucket,
  platform: HostPlatform,
});

const MacScreenDwellEvent = z.strictObject({
  event: z.literal("screen_dwell"),
  surface: UiSurface,
  prevSurface: UiSurface.optional(),
  dwellBucket: DurationBucket,
  platform: HostPlatform,
});

const MacReadLatencyEvent = z.strictObject({
  event: z.literal("read_latency"),
  surface: UiSurface,
  bucketMs: LatencyBucket,
  outcome: ReadLatencyEvent.shape.outcome,
  platform: HostPlatform,
});

const MacNetworkStateChangedEvent = z.strictObject({
  event: z.literal("network_state_changed"),
  state: NetworkStateChangedEvent.shape.state,
  durationBucket: DurationBucket.optional(),
  platform: HostPlatform,
});

const MacPermissionStateEvent = z.strictObject({
  event: z.literal("permission_state"),
  permission: PermissionStateEvent.shape.permission,
  state: PermissionStateEvent.shape.state,
  platform: HostPlatform,
});

const MacUsageEvent = z.union([
  MacAppSessionEvent,
  MacScreenDwellEvent,
  MacReadLatencyEvent,
  MacNetworkStateChangedEvent,
  MacPermissionStateEvent,
]);
type MacUsageEvent = z.infer<typeof MacUsageEvent>;

const ServerAnalyticsEvent = z.union([
  InstallActiveEvent,
  FeatureUsedEvent,
  CardDraftEditedEvent,
  CardWithdrawnEvent,
  LifeAskStoppedEvent,
  AppRevokedEvent,
  SettingToggledEvent,
  MacUsageEvent,
]);

const PhoneEvent = z.union([
  UiFailureEvent,
  DictationFailureEvent,
  PhoneFeatureUsedEvent,
  AppSessionEvent,
  ScreenDwellEvent,
  ReadLatencyEvent,
  NetworkStateChangedEvent,
  WorkerRunEvent,
  PushEvent,
  PermissionStateEvent,
  z.strictObject({
    event: z.literal("voice_setup_state"),
    phoneBuild: PhoneBuild,
    platform: PhonePlatform,
    seconds: Seconds,
    step: z.enum(["voice", "hey_life"]),
    state: z.enum([
      "offered",
      "profile_saved",
      "practice_saved",
      "skipped",
      "checking",
      "prompt",
      "starting",
      "recording",
      "stopping",
      "review",
      "saving",
      "ready",
      "enabling",
      "enabled",
      "enable_failed",
      "mic_denied",
      "failed",
      "busy",
      "unavailable",
      "retry",
      "interrupted",
      "pendant_failed",
      "save_failed",
      "cancelled",
      "check_failed",
    ]),
  }),
  z.strictObject({
    event: z.literal("pendant_sync_state"),
    phoneBuild: PhoneBuild,
    platform: PhonePlatform,
    seconds: Seconds,
    state: z.enum([
      "no_queue",
      "gave_up",
      "from_pendant",
      "cooling",
      "from_phone",
      "transcribing",
      "words_late",
      "helper_away",
      "transcription_off",
      "computer_away",
      "not_paired",
      "pendant_away",
      "waiting_sync",
      "between_syncs",
      "upload_failed",
      "preparing",
      "checking",
      "read_failed",
    ]),
    audioClock: z.enum(["unknown", "ahead", "not_ahead"]),
    words: z.enum(["unavailable", "none", "old", "recent", "ahead"]),
  }),
  z
    .object({
      event: z.enum([
        "onboarding_step_shown",
        "onboarding_step_done",
        "onboarding_step_skipped",
      ]),
      platform: PhonePlatform,
      seconds: Seconds,
      step: z.enum([
        "pair",
        "notifications",
        "pendant",
        "location",
        "microphone",
        "health",
        "awake",
        "backup",
        "past",
        "answers",
        "google",
        "place",
        "voice",
        "chats",
        "all_set",
      ]),
    })
    .strict(),
  z
    .object({
      event: z.literal("pendant_pairing_state"),
      kind: PendantKind,
      platform: PhonePlatform,
      seconds: Seconds,
      state: z.enum([
        "idle",
        "bluetooth_off",
        "unauthorized",
        "unsupported",
        "scanning",
        "scan_timed_out",
        "several_nearby",
        "connecting",
        "discovering",
        "pairing_pending",
        "ready",
        "busy_elsewhere",
        "disconnected",
      ]),
    })
    .strict(),
  z
    .object({
      event: z.literal("pendant_pairing_failed"),
      kind: PendantKind,
      platform: PhonePlatform,
      reason: z.enum([
        "nothing_answered",
        "did_not_pair",
        "busy_elsewhere",
        "scan_timed_out",
        "firmware_too_old",
      ]),
      seconds: Seconds,
    })
    .strict(),
  z
    .object({
      event: z.literal("pendant_chosen"),
      kind: PendantKind,
      platform: PhonePlatform,
      reason: z.enum(["closest", "not_closest"]),
      seconds: Seconds,
    })
    .strict(),
  z
    .object({
      event: z.enum(["pendant_paired", "pendant_first_sync_done"]),
      kind: PendantKind,
      platform: PhonePlatform,
      seconds: Seconds,
    })
    .strict(),
  // The pendant's firmware version, once per pairing, so a pairing on untested firmware shows which.
  z
    .object({
      event: z.literal("pendant_firmware_read"),
      firmware: FirmwareVersion,
      kind: PendantKind,
      platform: PhonePlatform,
      seconds: Seconds,
    })
    .strict(),
  // An Omi firmware update from the phone: seconds since it started, the version before and the one it carries.
  z
    .object({
      event: z.literal("pendant_firmware_update"),
      from: FirmwareVersion,
      kind: z.literal("omi"),
      platform: PhonePlatform,
      reason: z
        .enum(["upload_failed", "timed_out", "not_installed", "no_reconnect"])
        .optional(),
      seconds: Seconds,
      state: z.enum(["started", "succeeded", "failed"]),
      to: FirmwareVersion,
    })
    .strict(),
]);
type PhoneEvent = z.infer<typeof PhoneEvent>;
type Event =
  | z.infer<typeof Failures>
  | z.infer<typeof Features>
  | z.infer<typeof HostUpdateEvent>
  | z.infer<typeof ServerAnalyticsEvent>
  | PhoneEvent;
const projectKey = Object.fromEntries([["api_key", PROJECT]]);
const MAX_PENDING = 8;
const DEADLINE = 1500;
let pending: Promise<void>[] = [];

/** What every event carries: the release, a switch's random ID, optional closed platform, and PostHog's privacy fields. Pure. */
const basePropertiesOf = (
  distinctId: string,
  platform?: Platform
): Record<string, unknown> =>
  Object.fromEntries([
    ["$app_version", RELEASE],
    ["$ip", "0.0.0.0"],
    ["distinct_id", distinctId],
    ["$process_person_profile", false],
    ["$geoip_disable", true],
    ...(platform ? [["platform", platform]] : []),
  ]);

// Privacy: only fixed events, numeric versions, elapsed seconds and an independent random ID per switch to PostHog EU.
// Turn either off in Settings → Privacy → Usage and diagnostics. No SDK, automatic properties, profiles or queue.
const captureOf = (
  reporting: z.infer<typeof Reporting> | undefined,
  report: unknown,
  at: number,
  context?: DiagnosticContext
): { event: string; properties: Record<string, unknown> } | undefined => {
  const isFailure = Failures.safeParse(report).success;
  const uiFailure = FailureEvent.safeParse(report);
  const isDiagnostic = isFailure || uiFailure.success;
  const consent = isDiagnostic ? reporting?.diagnostics : reporting?.analytics;
  const phone = !uiFailure.success
    ? PhoneEvent.safeParse(report)
    : ({ success: false } as const);
  const hostUpdate = HostUpdateEvent.safeParse(report);
  const serverAnalytics = ServerAnalyticsEvent.safeParse(report);
  if (
    !(
      consent !== undefined &&
      consent !== false &&
      at >= consent[1] &&
      (isDiagnostic ||
        Features.safeParse(report).success ||
        phone.success ||
        hostUpdate.success ||
        serverAnalytics.success)
    )
  ) {
    return undefined;
  }
  const parsedContext = isFailure ? DiagnosticContext.safeParse(context) : null;
  if (parsedContext && !parsedContext.success) {
    return undefined;
  }
  const { event, ...details } = uiFailure.success
    ? uiFailure.data
    : serverAnalytics.success
      ? serverAnalytics.data
      : phone.success
        ? phone.data
        : hostUpdate.success
          ? hostUpdate.data
          : { event: String(report) };
  // Never stamp host OS onto an older phone event that omitted `platform`.
  const platform: Platform | undefined = uiFailure.success
    ? (uiFailure.data.platform ?? HOST_PLATFORM)
    : serverAnalytics.success
      ? "platform" in serverAnalytics.data && serverAnalytics.data.platform
        ? serverAnalytics.data.platform
        : HOST_PLATFORM
      : phone.success
        ? phone.data.platform
        : isFailure
          ? (parsedContext?.data?.platform ?? HOST_PLATFORM)
          : HOST_PLATFORM;
  const extraContext =
    isFailure && parsedContext?.data
      ? {
          ...(parsedContext.data.phoneBuild !== undefined
            ? { phoneBuild: parsedContext.data.phoneBuild }
            : {}),
          ...(parsedContext.data.httpStatus !== undefined
            ? { httpStatus: parsedContext.data.httpStatus }
            : {}),
          ...(parsedContext.data.voiceStage !== undefined
            ? { voiceStage: parsedContext.data.voiceStage }
            : {}),
          ...(parsedContext.data.updateCause !== undefined
            ? { updateCause: parsedContext.data.updateCause }
            : {}),
          ...(parsedContext.data.repeatBucket !== undefined
            ? { repeatBucket: parsedContext.data.repeatBucket }
            : {}),
        }
      : {};
  const properties: Record<string, unknown> = {
    ...details,
    ...extraContext,
    ...basePropertiesOf(consent[0], platform),
  };
  if (isFailure) {
    properties.$exception_list = [
      {
        type: event,
        value: event,
        mechanism: {
          type: "generic",
          handled: event !== "crash" && event !== "host_crash",
        },
      },
    ];
    properties.$exception_fingerprint = event;
  }
  return { event: isFailure ? "$exception" : event, properties };
};

/** One built event to PostHog EU, unless no project is built in, this is a test or a measured copy, or 8 wait already. */
const sendToDeveloper = (payload: {
  event: string;
  properties: Record<string, unknown>;
}): void => {
  if (
    !PROJECT ||
    Bun.env.NODE_ENV === "test" ||
    isMeasuredCopy() ||
    pending.length >= MAX_PENDING
  ) {
    return;
  }
  const request: Promise<void> = fetch("https://eu.i.posthog.com/i/v0/e/", {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, ...projectKey }),
    signal: AbortSignal.timeout(DEADLINE),
  })
    .then(async (response: Response): Promise<void> => {
      await response.body?.cancel();
    })
    .catch((): void => {
      /* Offline reports expire here. */
    })
    .finally((): void => {
      pending = pending.filter(
        (item: Promise<void>): boolean => item !== request
      );
    });
  pending.push(request);
};

const reportToDeveloper = (
  state: string | undefined,
  event: Event,
  at = clock().getTime(),
  context?: DiagnosticContext
): void => {
  if (!PROJECT || state === undefined || state === "") {
    return;
  }
  try {
    const raw = readJson<{ reporting?: unknown }>(join(state, "settings.json"));
    const payload = captureOf(
      Reporting.optional().parse(raw?.reporting),
      event,
      at,
      context
    );
    if (payload) {
      sendToDeveloper(payload);
    }
  } catch {
    // Optional reporting must never break a local write or recursively log failures.
  }
};

const drainReporting = async (): Promise<void> => {
  if (pending.length > 0) {
    await Promise.race([Promise.allSettled(pending), Bun.sleep(DEADLINE)]);
  }
};

export {
  basePropertiesOf,
  captureOf,
  countBucketOf,
  DiagnosticContext,
  drainReporting,
  durationBucketOf,
  HostUpdateFailureCause,
  InstallActiveEvent,
  MacUsageEvent,
  PhoneEvent,
  RepeatBucket,
  repeatBucketOf,
  reportToDeveloper,
  runFailureOf,
  sendToDeveloper,
  ServerAnalyticsEvent,
  type SettingToggledKey,
  UiFailureEvent,
  UiSurface,
  VoiceStage,
};
