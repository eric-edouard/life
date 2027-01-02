import { z } from "zod";

import { agentProviderByDriver } from "./agent-providers";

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

export const Failures = z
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
export const runFailureOf = (step: unknown): z.infer<typeof Failures> => {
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

export const Features = z.enum(["life_asked", "messages_searched"]);
const HostVersion = z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}$/u);
// The computer's own update, each step once per version: the versions alone, never a reason or a path.
export const HostUpdateEvent = z.strictObject({
  event: z.literal("host_update_step"),
  from: HostVersion.optional(),
  step: z.enum(["offered", "downloading", "installing", "started"]),
  to: HostVersion,
});
// Paired phone setup, pairing, voice training and sync via POST /reporting/phone.
// Only fixed categories, numeric versions and whole seconds in the prior step or since the visit began.
const THIRTY_DAYS_IN_SECONDS = 2_592_000;
export const Seconds = z.int().nonnegative().max(THIRTY_DAYS_IN_SECONDS);
export const PendantKind = z.enum(["omi", "limitless"]);
// A firmware version as numbers alone ("1.1.20", "3.0.19"): never the raw text a device sent.
export const FirmwareVersion = z.string().regex(/^\d{1,3}(\.\d{1,5}){1,3}$/u);
// New screen observations carry the numeric phone build (iOS YYYYMMDD.HHMM or Android VERSION_CODE),
// never a free-form version or a device identifier.
// Keep the original payloads unchanged so an older host can still accept their setup steps.
export const PhoneBuild = z
  .string()
  .regex(/^(?:[0-9]{8}\.[0-9]{4}|[0-9]{1,10})$/u)
  .optional();
export const Platform = z.enum(["ios", "android", "macos", "windows"]);
export type Platform = z.infer<typeof Platform>;
export const PhonePlatform = z.enum(["ios", "android"]).optional();

export const UiSurface = z.enum([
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
export const UiFailureEvent = z.strictObject({
  event: z.literal("ui_failure"),
  surface: UiSurface,
  action: z.enum(["shown", "retry"]),
  attempt: z.int().min(1).max(20),
  prevSurface: UiSurface.optional(),
  platform: Platform.optional(),
  phoneBuild: PhoneBuild,
});
export type UiFailureEvent = z.infer<typeof UiFailureEvent>;

// Up to four language codes ("en,fr"): never a region, a keyboard's name or any other text.
const LanguageCodes = z.string().regex(/^[a-z]{2,3}(?:,[a-z]{2,3}){0,3}$/u);
// Why a dictation on a phone or Mac app brought no words, on each side, and how a later try went. Never words or audio.
export const DictationFailureEvent = z.strictObject({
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
export const FailureEvent = z.union([UiFailureEvent, DictationFailureEvent]);

export const VoiceStage = z.enum([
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
export type VoiceStage = z.infer<typeof VoiceStage>;

export const RepeatBucket = z.enum(["1", "2-5", "6-20", "21+"]);
export type RepeatBucket = z.infer<typeof RepeatBucket>;

export const repeatBucketOf = (count: number): RepeatBucket =>
  count <= 1 ? "1" : count <= 5 ? "2-5" : count <= 20 ? "6-20" : "21+";

/** Why a computer update failed: a fixed word from Life's own updater, never an error's text. */
export const HostUpdateFailureCause = z.enum([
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

export const DiagnosticContext = z
  .strictObject({
    updateCause: HostUpdateFailureCause.optional(),
    platform: Platform.optional(),
    phoneBuild: PhoneBuild,
    httpStatus: z.int().min(100).max(599).optional(),
    voiceStage: VoiceStage.optional(),
    repeatBucket: RepeatBucket.optional(),
  })
  .optional();
export type DiagnosticContext = z.infer<typeof DiagnosticContext>;

export const DurationBucket = z.enum([
  "<2s",
  "2-10s",
  "10-60s",
  "60-300s",
  "300s+",
]);
export type DurationBucket = z.infer<typeof DurationBucket>;
export const durationBucketOf = (ms: number): DurationBucket =>
  ms < 2000
    ? "<2s"
    : ms < 10_000
      ? "2-10s"
      : ms < 60_000
        ? "10-60s"
        : ms < 300_000
          ? "60-300s"
          : "300s+";
export const LatencyBucket = z.enum([
  "<100ms",
  "100-500ms",
  "0.5-2s",
  "2-10s",
  "10s+",
]);
const Arch = z.enum(["arm64", "x64", "other"]);
const OsMajor = z.string().regex(/^[a-z0-9_]{1,20}$/u);
const RamBucket = z.enum(["<8gb", "8-16gb", "16-32gb", ">32gb"]);
export const CountBucket = z.enum(["1", "2", "3+"]);
export type CountBucket = z.infer<typeof CountBucket>;
export const countBucketOf = (count: number): CountBucket =>
  count <= 1 ? "1" : count === 2 ? "2" : "3+";

export const InstallActiveEvent = z.strictObject({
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

export const FeatureUsedEvent = z.strictObject({
  event: z.literal("feature_used"),
  feature: FeatureName,
  callerKind: z.enum(["phone", "agent", "connector"]).optional(),
  outcome: z.enum(["ok", "error", "cancelled"]).optional(),
  latencyBucket: LatencyBucket.optional(),
  platform: Platform.optional(),
  phoneBuild: PhoneBuild,
});

export const PhoneFeatureUsedEvent = z.strictObject({
  event: z.literal("feature_used"),
  feature: FeatureName,
  callerKind: z.enum(["phone", "agent", "connector"]).optional(),
  outcome: z.enum(["ok", "error", "cancelled"]).optional(),
  latencyBucket: LatencyBucket.optional(),
  platform: PhonePlatform,
  phoneBuild: PhoneBuild,
});

export const CardDraftEditedEvent = z.strictObject({
  event: z.literal("card_draft_edited"),
  editCountBucket: CountBucket,
});

export const CardWithdrawnEvent = z.strictObject({
  event: z.literal("card_withdrawn"),
  by: z.enum(["owner", "undo", "expired", "superseded", "other"]),
});

export const LifeAskStoppedEvent = z.strictObject({
  event: z.literal("life_ask_stopped"),
  phase: z.enum(["queued", "streaming", "tool_running"]),
  elapsedBucket: DurationBucket,
});

export const AppRevokedEvent = z.strictObject({
  event: z.literal("app_revoked"),
  kind: z.enum(["phone", "agent", "other"]),
});

export const SettingToggledEvent = z.strictObject({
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
export type SettingToggledKey = z.infer<
  typeof SettingToggledEvent
>["settingKey"];
