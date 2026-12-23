import { join } from "node:path";

import { z } from "zod";

import { clock, isMeasuredCopy } from "./clock";
import { readJson } from "./files";

// Only a public Life EU ingestion token belongs here. No project means no network.
declare const LIFE_POSTHOG_PROJECT: string;
const PROJECT: string =
  typeof LIFE_POSTHOG_PROJECT === "string" ? LIFE_POSTHOG_PROJECT : "";
declare const LIFE_RELEASE: string;
export const RELEASE: string =
  typeof LIFE_RELEASE === "string" ? LIFE_RELEASE : "development";
// The start stays local so delayed phone uploads cannot cross consent periods. On unless `false` (his Off): Life
// writes the random ID and start where none is stored at its start (`mintReportingConsents`).
const Consent = z.tuple([z.uuidv4(), z.int().nonnegative()]);
const Reporting = z
  .object({
    analytics: z.union([Consent, z.literal(false)]).optional(),
    diagnostics: z.union([Consent, z.literal(false)]).optional(),
    // Setup's progress (`host/setup/setup-reporting.ts`): on until he says no (`false`); its ID is drawn at its first event.
    setup: z.union([Consent, z.literal(false)]).optional(),
  })
  .strict();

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
  const family =
    driver === "codex"
      ? "codex"
      : driver === "claudeAgent"
        ? "claude"
        : "other";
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
  ])
  .or(ProviderFailure);
/** Never forward a log field. Only a fixed failure category goes to PostHog EU under Share error reports. */
const runFailureOf = (step: unknown): z.infer<typeof Failures> => {
  switch (step) {
    case "crash":
      return "host_crash";
    case "watch.codex":
    case "supervisor":
    case "embedder.model":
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
    default:
      return "run_error";
  }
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
// New screen observations carry the public iPhone build, never a free-form version or a device identifier.
// Keep the original payloads unchanged so an older host can still accept their setup steps.
const PhoneBuild = z
  .string()
  .regex(/^[0-9]{8}\.[0-9]{4}$/u)
  .optional();
const PhoneEvent = z.union([
  z.strictObject({
    event: z.literal("voice_setup_state"),
    phoneBuild: PhoneBuild,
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
      reason: z.enum(["closest", "not_closest"]),
      seconds: Seconds,
    })
    .strict(),
  z
    .object({
      event: z.enum(["pendant_paired", "pendant_first_sync_done"]),
      kind: PendantKind,
      seconds: Seconds,
    })
    .strict(),
  // The pendant's firmware version, once per pairing, so a pairing on untested firmware shows which.
  z
    .object({
      event: z.literal("pendant_firmware_read"),
      firmware: FirmwareVersion,
      kind: PendantKind,
      seconds: Seconds,
    })
    .strict(),
  // An Omi firmware update from the phone: seconds since it started, the version before and the one it carries.
  z
    .object({
      event: z.literal("pendant_firmware_update"),
      from: FirmwareVersion,
      kind: z.literal("omi"),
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
  | PhoneEvent;
const projectKey = Object.fromEntries([["api_key", PROJECT]]);
const MAX_PENDING = 8;
const DEADLINE = 1500;
let pending: Promise<void>[] = [];

/** What every event carries: the release, a switch's random ID and PostHog's privacy fields. Pure. */
const basePropertiesOf = (distinctId: string): Record<string, unknown> =>
  Object.fromEntries([
    ["$app_version", RELEASE],
    ["$ip", "0.0.0.0"],
    ["distinct_id", distinctId],
    ["$process_person_profile", false],
    ["$geoip_disable", true],
  ]);

// Privacy: only fixed events, numeric versions, elapsed seconds and an independent random ID per switch to PostHog EU.
// Turn either off in Settings → Privacy → Usage and diagnostics. No SDK, automatic properties, profiles or queue.
const captureOf = (
  reporting: z.infer<typeof Reporting> | undefined,
  report: unknown,
  at: number
): { event: string; properties: Record<string, unknown> } | undefined => {
  const isDiagnostic = Failures.safeParse(report).success;
  const consent = isDiagnostic ? reporting?.diagnostics : reporting?.analytics;
  const phone = PhoneEvent.or(HostUpdateEvent).safeParse(report);
  if (
    !(
      consent &&
      at >= consent[1] &&
      (isDiagnostic || Features.safeParse(report).success || phone.success)
    )
  ) {
    return undefined;
  }
  const { event, ...details } = phone.success
    ? phone.data
    : { event: String(report) };
  const properties: Record<string, unknown> = {
    ...details,
    ...basePropertiesOf(consent[0]),
  };
  if (isDiagnostic) {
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
  return { event: isDiagnostic ? "$exception" : event, properties };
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
  at = clock().getTime()
): void => {
  if (!PROJECT || state === undefined || state === "") {
    return;
  }
  try {
    const raw = readJson<{ reporting?: unknown }>(join(state, "settings.json"));
    const payload = captureOf(
      Reporting.optional().parse(raw?.reporting),
      event,
      at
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
  Consent,
  captureOf,
  drainReporting,
  PhoneEvent,
  Reporting,
  reportToDeveloper,
  runFailureOf,
  sendToDeveloper,
};
