import { join, sep } from "node:path";

import { z } from "zod";

import { clock, isMeasuredCopy } from "./clock";
import {
  AppRevokedEvent,
  CardDraftEditedEvent,
  CardWithdrawnEvent,
  CountBucket,
  DiagnosticContext,
  DictationFailureEvent,
  DurationBucket,
  FailureEvent,
  Failures,
  Features,
  FeatureUsedEvent,
  FirmwareVersion,
  HostUpdateEvent,
  InstallActiveEvent,
  LatencyBucket,
  LifeAskStoppedEvent,
  PendantKind,
  PhoneBuild,
  PhoneFeatureUsedEvent,
  PhonePlatform,
  type Platform,
  Seconds,
  SettingToggledEvent,
  UiFailureEvent,
  UiSurface,
} from "./developer-reporting-events";
import { readJson } from "./files";
import { Reporting } from "./reporting-consent";

export {
  countBucketOf,
  DiagnosticContext,
  durationBucketOf,
  HostUpdateFailureCause,
  InstallActiveEvent,
  type ProviderDiagnostic,
  providerDiagnosticOf,
  RepeatBucket,
  repeatBucketOf,
  runFailureOf,
  type SettingToggledKey,
  UiFailureEvent,
  UiSurface,
  VoiceStage,
} from "./developer-reporting-events";
export { Consent, Reporting } from "./reporting-consent";

// Only a public Life EU ingestion token belongs here. No project means no network.
declare const LIFE_POSTHOG_PROJECT: string;
const PROJECT: string =
  typeof LIFE_POSTHOG_PROJECT === "string" ? LIFE_POSTHOG_PROJECT : "";
declare const LIFE_RELEASE: string;
export const RELEASE: string =
  typeof LIFE_RELEASE === "string" ? LIFE_RELEASE : "development";

const HOST_PLATFORM: "macos" | "windows" = sep === "\\" ? "windows" : "macos";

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
  z.strictObject({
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
  }),
  z.strictObject({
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
  }),
  z.strictObject({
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
  }),
  z.strictObject({
    event: z.literal("pendant_chosen"),
    kind: PendantKind,
    platform: PhonePlatform,
    reason: z.enum(["closest", "not_closest"]),
    seconds: Seconds,
  }),
  z.strictObject({
    event: z.enum(["pendant_paired", "pendant_first_sync_done"]),
    kind: PendantKind,
    platform: PhonePlatform,
    seconds: Seconds,
  }),
  // The pendant's firmware version, once per pairing, so a pairing on untested firmware shows which.
  z.strictObject({
    event: z.literal("pendant_firmware_read"),
    firmware: FirmwareVersion,
    kind: PendantKind,
    platform: PhonePlatform,
    seconds: Seconds,
  }),
  // An Omi firmware update from the phone: seconds since it started, the version before and the one it carries.
  z.strictObject({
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
  }),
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
  const request: Promise<void> = (async (): Promise<void> => {
    await Promise.resolve();
    try {
      const response = await fetch("https://eu.i.posthog.com/i/v0/e/", {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, ...projectKey }),
        signal: AbortSignal.timeout(DEADLINE),
      });
      await response.body?.cancel();
    } catch {
      /* Offline reports expire here. */
    } finally {
      pending = pending.filter(
        (item: Promise<void>): boolean => item !== request
      );
    }
  })();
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
  drainReporting,
  MacUsageEvent,
  PhoneEvent,
  reportToDeveloper,
  sendToDeveloper,
  ServerAnalyticsEvent,
};
