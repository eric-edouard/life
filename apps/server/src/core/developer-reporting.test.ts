import { describe, expect, it, spyOn } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  captureOf,
  countBucketOf,
  durationBucketOf,
  MacUsageEvent,
  PhoneEvent,
  providerDiagnosticOf,
  Reporting,
  runFailureOf,
} from "./developer-reporting";

const id = crypto.randomUUID();
const start = 100;
const errors = Reporting.parse({ diagnostics: [id, start] });
const usage = Reporting.parse({ analytics: [id, start] });

describe("developer reporting", (): void => {
  it("narrows known failures without forwarding log data", () => {
    for (const [step, expected] of [
      ["crash", "host_crash"],
      ["supervisor", "host_setup_failed"],
      ["embedder.model", "host_setup_failed"],
      ["watch.codex", "host_setup_failed"],
      ["sign-in.claude", "account_check_failed"],
      ["voice.secrets", "voice_service_failed"],
      ["watch.arrivals.voice", "voice_feed_failed"],
      ["watch.hear", "spoken_request_failed"],
      ["watch.hear_press", "pendant_press_failed"],
      ["archive.whatsapp", "archive_failed"],
      ["memory.day.today", "memory_failed"],
      ["bridge.run", "bridge_failed"],
      ["bridge.linking-code", "linking_code_stalled"],
      ["bridge.link.client-outdated", "link_client_outdated"],
      ["bridge.link.disconnected", "link_disconnected"],
      ["bridge.link.pairing-failed", "link_pairing_failed"],
      ["bridge.link.rate-limited", "link_rate_limited"],
      ["bridge.link.unknown-step", "link_unknown_step"],
      ["bridge.link", "bridge_failed"],
      ["chat-sync.join", "chat_sync_failed"],
      ["watch.translations.chat", "translation_failed"],
      ["watch.today", "watch_failed"],
      ["windows.tray", "windows_host_failed"],
      ["windows-update.resume", "windows_host_failed"],
      ["web-address.state", "web_address_failed"],
      ["computer-screen.still", "computer_screen_failed"],
      ["person-pictures.contacts", "person_pictures_failed"],
      ["host-update.report", "host_update_failed"],
      ["setup-reporting", "host_setup_failed"],
      ["backup", "backup_failed"],
      ["backup.start", "backup_failed"],
      ["backfill.week_skipped", "backfill_failed"],
      ["mac-link.watch", "mac_link_failed"],
      ["gateway.promote", "gateway_failed"],
      ["search.worker", "search_worker_failed"],
      ["voice-naming.calendar", "voice_naming_failed"],
      ["voice.speech", "voice_speech_failed"],
      ["import.progress", "import_failed"],
      ["move.restore.voice-start", "restore_failed"],
      ["delete.index", "delete_failed"],
      ["todo.matter-steps", "todo_failed"],
      ["appointmentsCalendar.read", "calendar_failed"],
      ["matter.sweep", "matter_failed"],
      ["unlock.start", "unlock_failed"],
      ["admin.run", "admin_failed"],
      ["site-browser.keep", "sign_in_failed"],
      ["draft.send-files", "draft_send_failed"],
      ["email.sent", "email_failed"],
      ["rule-matches", "agent_cycle_failed"],
      ["watch.hear private", "run_error"],
      [{ private: true }, "run_error"],
    ] as const) {
      const failure = runFailureOf(step);
      expect(failure).toBe(expected);
      expect(captureOf(usage, failure, start)).toBeUndefined();
      expect(
        captureOf(errors, failure, start)?.properties.$exception_fingerprint
      ).toBe(expected);
    }
  });

  it("sends a computer update's step with its two versions alone", () => {
    const report = {
      event: "host_update_step",
      from: "1.0.0",
      step: "started",
      to: "1.1.0",
    };
    expect(runFailureOf("startup-admission")).toBe("host_migration_failed");
    expect(captureOf(errors, report, start)).toBeUndefined();
    expect(captureOf(usage, report, start)?.properties).toMatchObject({
      from: "1.0.0",
      step: "started",
      to: "1.1.0",
    });
    for (const invalid of [{ to: "private" }, { reason: "private" }]) {
      expect(
        captureOf(usage, { ...report, ...invalid }, start)
      ).toBeUndefined();
    }
  });

  it("only lets fixed voice and sync observations through feature usage", () => {
    for (const input of [
      { event: "voice_setup_state", step: "voice", state: "profile_saved" },
      { event: "voice_setup_state", step: "hey_life", state: "retry" },
      { event: "voice_setup_state", step: "hey_life", state: "practice_saved" },
      {
        event: "pendant_sync_state",
        audioClock: "ahead",
        state: "no_queue",
        words: "old",
      },
      {
        event: "pendant_sync_state",
        audioClock: "ahead",
        state: "read_failed",
        words: "unavailable",
      },
    ]) {
      const report = PhoneEvent.parse({
        ...input,
        seconds: 2,
        phoneBuild: "20261220.2115",
      });
      expect(captureOf(errors, report, start)).toBeUndefined();
      expect(captureOf(usage, report, start - 1)).toBeUndefined();
      expect(captureOf(usage, report, start)).toMatchObject({
        event: report.event,
        properties: {
          distinct_id: id,
          phoneBuild: "20261220.2115",
          state: input.state,
        },
      });
      for (const invalid of [
        { phoneBuild: "private" },
        { phoneBuild: "20261220x2115" },
        { seconds: -1 },
        { state: "private" },
        { words: "private" },
        { message: "private" },
        { reason: "private" },
        { timestamp: 0 },
        { audioClock: "12:45" },
      ]) {
        expect(PhoneEvent.safeParse({ ...report, ...invalid }).success).toBe(
          false
        );
      }
    }
  });

  it("ask, wake and speech queue failures use only current diagnostics consent", () => {
    for (const event of [
      "provider_codex_plan_limit",
      "provider_claude_limit_unknown",
      "provider_other_failed",
      "provider_claude_sign_in_failed",
      "provider_codex_update_failed",
      "provider_other_backup_failed",
      "provider_other_backup_limit_unknown",
      "provider_claude_backup_plan_limit",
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
      "speech_upload_waiting",
      "speech_upload_deferred",
      "speech_upload_failing",
    ] as const) {
      expect(captureOf(undefined, event, start)).toBeUndefined();
      expect(captureOf(usage, event, start)).toBeUndefined();
      expect(captureOf(errors, event, start - 1)).toBeUndefined();
      expect(captureOf(errors, event, start)).toMatchObject({
        event: "$exception",
        properties: { distinct_id: id, $exception_fingerprint: event },
      });
    }
  });

  it("provider failures are closed categories with no provider data attached", () => {
    const event = providerDiagnosticOf(
      "account@example.test",
      "sign_in_failed"
    );
    expect(event).toBe("provider_other_sign_in_failed");
    const payload = captureOf(errors, event, start);
    expect(JSON.stringify(payload)).not.toContain("example.test");
    expect(Object.keys(payload?.properties ?? {}).sort()).toEqual(
      Object.keys(captureOf(errors, "crash", start)?.properties ?? {}).sort()
    );
    for (const bad of [
      "provider_codex_plan_limit\n",
      "provider_account@example.test_failed",
      "provider_claude_2032-01-03T00:15:00Z",
      "provider_other_success",
    ]) {
      expect(captureOf(errors, bad, start)).toBeUndefined();
    }
  });

  it("no consent, wrong channel, old or malformed reports never leave", (): void => {
    expect(captureOf(undefined, "crash", start)).toBeUndefined();
    expect(captureOf(usage, "app_error", start)).toBeUndefined();
    expect(captureOf(errors, "messages_searched", start)).toBeUndefined();
    expect(captureOf(errors, "crash", start - 1)).toBeUndefined();
    expect(captureOf(errors, "hang", Number.NaN)).toBeUndefined();
    expect(
      Reporting.safeParse({ analytics: ["private words", start] }).success
    ).toBe(false);
    expect(
      Reporting.safeParse({ ...usage, message: "private words" }).success
    ).toBe(false);
  });

  it("only PostHog privacy fields, a random ID, closed platform and fixed event categories cross the boundary", (): void => {
    const hostPlatform = process.platform === "win32" ? "windows" : "macos";
    const common = Object.fromEntries<unknown>([
      ["$app_version", "development"],
      ["distinct_id", id],
      ["$geoip_disable", true],
      ["$ip", "0.0.0.0"],
      ["$process_person_profile", false],
      ["platform", hostPlatform],
    ]);
    expect(captureOf(usage, "life_asked", start)).toStrictEqual({
      event: "life_asked",
      properties: common,
    });
    const diagnostic = captureOf(errors, "crash", start);
    expect(diagnostic?.event).toBe("$exception");
    expect(diagnostic?.properties).toStrictEqual(
      Object.fromEntries<unknown>([
        ...Object.entries(common),
        ["$exception_fingerprint", "crash"],
        [
          "$exception_list",
          [
            {
              type: "crash",
              value: "crash",
              mechanism: { handled: false, type: "generic" },
            },
          ],
        ],
      ])
    );
  });

  it("dictation_failure is gated by diagnostics alone and refuses anything but its closed codes", (): void => {
    const report = {
      event: "dictation_failure",
      phone: "model_missing",
      computer: "unreachable",
      languages: "en",
      missing: "fr",
      appleError: "speech:15",
      outcome: "failed",
      platform: "ios",
      phoneBuild: "20261231.1700",
    } as const;
    expect(PhoneEvent.parse(report)).toEqual(report);
    expect(captureOf(usage, report, start)).toBeUndefined();
    expect(captureOf(errors, report, start - 1)).toBeUndefined();
    const { event, ...details } = report;
    expect(captureOf(errors, report, start)).toMatchObject({
      event,
      properties: { ...details, distinct_id: id },
    });
    for (const hostile of [
      { ...report, languages: "bonjour ana" },
      { ...report, missing: "fr-FR" },
      { ...report, model: "speech: no model for Ana" },
      { ...report, phone: "said hello" },
      { ...report, text: "words" },
    ]) {
      expect(PhoneEvent.safeParse(hostile).success).toBe(false);
      expect(captureOf(errors, hostile, start)).toBeUndefined();
    }
  });

  it("ui_failure is gated by diagnostics alone, preserves phone platform and Android builds, and rejects hostile payloads", (): void => {
    const report = PhoneEvent.parse({
      event: "ui_failure",
      surface: "updates",
      action: "retry",
      attempt: 3,
      prevSurface: "settings",
      platform: "ios",
      phoneBuild: "20261225.0900",
    });
    expect(captureOf(usage, report, start)).toBeUndefined();
    expect(captureOf(errors, report, start - 1)).toBeUndefined();
    expect(captureOf(errors, report, start)).toMatchObject({
      event: "ui_failure",
      properties: {
        distinct_id: id,
        surface: "updates",
        action: "retry",
        attempt: 3,
        prevSurface: "settings",
        platform: "ios",
        phoneBuild: "20261225.0900",
      },
    });
    // Wave 2 analytics events stay strictly under `reporting.analytics` and reject unknown keys.
    for (const analyticsEvent of [
      {
        event: "install_active",
        hasPhone: true,
        hasPendant: false,
        hasBackup: true,
        hasAgentService: true,
        hasVoice: true,
        arch: "arm64",
        osMajor: "mac_25",
        ramBucket: "16-32gb",
      },
      {
        event: "feature_used",
        feature: "memory_search",
        callerKind: "phone",
        outcome: "ok",
        latencyBucket: "<100ms",
      },
      { event: "card_draft_edited", editCountBucket: "1" },
      { event: "card_withdrawn", by: "owner" },
      {
        event: "life_ask_stopped",
        phase: "streaming",
        elapsedBucket: "2-10s",
      },
      { event: "app_revoked", kind: "phone" },
      {
        event: "setting_toggled",
        settingKey: "agentService",
        to: "off",
        togglesIn60sBucket: "2",
      },
      {
        event: "app_session",
        startKind: "cold",
        durationBucket: "10-60s",
        platform: "ios",
        phoneBuild: "20261225.0900",
      },
      {
        event: "screen_dwell",
        surface: "settings",
        prevSurface: "chat_list",
        dwellBucket: "300s+",
        platform: "android",
        phoneBuild: "10000001",
      },
      {
        event: "read_latency",
        surface: "chat_list",
        bucketMs: "0.5-2s",
        outcome: "ok",
        platform: "ios",
      },
      {
        event: "network_state_changed",
        state: "host_unreachable",
        durationBucket: "60-300s",
        platform: "ios",
      },
      {
        event: "worker_run",
        worker: "upload",
        outcome: "retry",
        attemptBucket: "2",
        platform: "android",
      },
      {
        event: "push_event",
        kind: "reminder",
        outcome: "received",
        platform: "android",
      },
      {
        event: "permission_state",
        permission: "microphone",
        state: "denied_permanently",
        platform: "android",
      },
    ]) {
      expect(captureOf(errors, analyticsEvent, start)).toBeUndefined();
      expect(captureOf(usage, analyticsEvent, start - 1)).toBeUndefined();
      expect(captureOf(usage, analyticsEvent, start)?.event).toBe(
        analyticsEvent.event
      );
      expect(
        captureOf(usage, { ...analyticsEvent, secret: "nope" }, start)
      ).toBeUndefined();
    }
    // Android numeric VERSION_CODE build is accepted.
    const androidReport = PhoneEvent.parse({
      event: "ui_failure",
      surface: "card_action",
      action: "shown",
      attempt: 1,
      platform: "android",
      phoneBuild: "10000001",
    });
    expect(captureOf(errors, androidReport, start)?.properties).toMatchObject({
      platform: "android",
      phoneBuild: "10000001",
    });
    // Older phone events without `platform` do not get stamped with host OS.
    const legacyStep = PhoneEvent.parse({
      event: "onboarding_step_done",
      seconds: 5,
      step: "pendant",
    });
    expect(
      captureOf(usage, legacyStep, start)?.properties.platform
    ).toBeUndefined();
    // Diagnostic context preserves phone platform, build, httpStatus, voiceStage and repeatBucket without leaking raw strings.
    const withContext = captureOf(errors, "server_error", start, {
      platform: "android",
      phoneBuild: "10000001",
      httpStatus: 503,
      voiceStage: "identity",
      repeatBucket: "6-20",
    });
    expect(withContext?.properties).toMatchObject({
      platform: "android",
      phoneBuild: "10000001",
      httpStatus: 503,
      voiceStage: "identity",
      repeatBucket: "6-20",
    });
    expect(
      captureOf(
        usage,
        {
          event: "feature_used",
          feature: "memory_search",
          callerKind: "phone",
        },
        start
      )?.properties.platform
    ).toBe(process.platform === "win32" ? "windows" : "macos");
    expect(
      PhoneEvent.safeParse({
        event: "feature_used",
        feature: "memory_search",
        platform: "macos",
      }).success
    ).toBe(false);
    // Hostile payloads are rejected.
    for (const bad of [
      { ...report, surface: "private_screen" },
      { ...report, action: "clicked" },
      { ...report, attempt: 0 },
      { ...report, attempt: 21 },
      { ...report, attempt: 1.5 },
      { ...report, platform: "linux" },
      { ...report, phoneBuild: "2026x1225" },
      { ...report, message: "secret" },
    ]) {
      expect(PhoneEvent.safeParse(bad).success).toBe(false);
    }
  });

  it("buckets durations and toggle counts cleanly", () => {
    expect(durationBucketOf(0)).toBe("<2s");
    expect(durationBucketOf(1999)).toBe("<2s");
    expect(durationBucketOf(2000)).toBe("2-10s");
    expect(durationBucketOf(9999)).toBe("2-10s");
    expect(durationBucketOf(10_000)).toBe("10-60s");
    expect(durationBucketOf(59_999)).toBe("10-60s");
    expect(durationBucketOf(60_000)).toBe("60-300s");
    expect(durationBucketOf(299_999)).toBe("60-300s");
    expect(durationBucketOf(300_000)).toBe("300s+");
    expect(countBucketOf(1)).toBe("1");
    expect(countBucketOf(2)).toBe("2");
    expect(countBucketOf(3)).toBe("3+");
    expect(countBucketOf(9)).toBe("3+");
  });

  it("routes Mac Wave 3 usage events under analytics with macos platform and keeps PhoneEvent strict", () => {
    const setupOnly = Reporting.parse({ setup: [id, start] });
    const hostPlatform = process.platform === "win32" ? "windows" : "macos";
    const macEvents = [
      { event: "app_session", startKind: "cold", durationBucket: "10-60s" },
      {
        event: "screen_dwell",
        surface: "settings",
        prevSurface: "activity",
        dwellBucket: "60-300s",
      },
      {
        event: "read_latency",
        surface: "host_start",
        bucketMs: "100-500ms",
        outcome: "ok",
      },
      {
        event: "network_state_changed",
        state: "host_unreachable",
        durationBucket: "2-10s",
      },
      {
        event: "permission_state",
        permission: "fda",
        state: "granted",
      },
    ] as const;

    for (const raw of macEvents) {
      const { event, ...details } = raw;
      const explicit = MacUsageEvent.parse({ ...raw, platform: "macos" });
      expect(captureOf(errors, explicit, start)).toBeUndefined();
      expect(captureOf(setupOnly, explicit, start)).toBeUndefined();
      expect(captureOf(usage, explicit, start - 1)).toBeUndefined();
      const captured = captureOf(usage, explicit, start);
      expect(captured).toMatchObject({
        event,
        properties: {
          ...details,
          platform: "macos",
          distinct_id: id,
          $ip: "0.0.0.0",
          $process_person_profile: false,
          $geoip_disable: true,
        },
      });
      expect(captured?.properties.phoneBuild).toBeUndefined();
      // Without platform, MacUsageEvent rejects (disjoint from PhoneEvent) so legacy phone events never get stamped with host OS.
      expect(MacUsageEvent.safeParse(raw).success).toBe(false);
      expect(MacUsageEvent.safeParse({ ...raw, platform: "ios" }).success).toBe(
        false
      );
      expect(
        MacUsageEvent.safeParse({
          ...raw,
          platform: "macos",
          phoneBuild: "20261225.1200",
        }).success
      ).toBe(false);
      expect(
        captureOf(usage, { ...raw, platform: hostPlatform }, start)?.properties
          .platform
      ).toBe(hostPlatform);
      // A phone-emitted Wave 3 event without platform is never misattributed to host OS.
      expect(captureOf(usage, raw, start)?.properties.platform).toBeUndefined();

      // Unknown keys and invalid enums are rejected.
      expect(
        MacUsageEvent.safeParse({ ...explicit, extra: "secret" }).success
      ).toBe(false);
      expect(
        captureOf(usage, { ...explicit, extra: "secret" }, start)
      ).toBeUndefined();

      // PhoneEvent stays untouched and strict: rejects macos/windows and malformed phoneBuild.
      expect(PhoneEvent.safeParse({ ...raw, platform: "macos" }).success).toBe(
        false
      );
      expect(
        PhoneEvent.safeParse({ ...raw, platform: "windows" }).success
      ).toBe(false);
      expect(
        PhoneEvent.safeParse({
          ...raw,
          platform: "ios",
          phoneBuild: "not-a-build",
        }).success
      ).toBe(false);
    }

    for (const bad of [
      { event: "app_session", startKind: "daemon", durationBucket: "<2s" },
      { event: "screen_dwell", surface: "private", dwellBucket: "<2s" },
      {
        event: "read_latency",
        surface: "settings",
        bucketMs: "50ms",
        outcome: "ok",
      },
      { event: "network_state_changed", state: "vpn" },
      { event: "permission_state", permission: "camera", state: "granted" },
      { event: "permission_state", permission: "fda", state: "maybe" },
    ]) {
      expect(MacUsageEvent.safeParse(bad).success).toBe(false);
      expect(captureOf(usage, bad, start)).toBeUndefined();
    }
  });
});

const STEP_SECONDS = 42;
const step = {
  event: "onboarding_step_done",
  seconds: STEP_SECONDS,
  step: "pendant",
} as const;
const pairing = [
  {
    event: "pendant_pairing_state",
    kind: "omi",
    seconds: 3,
    state: "scanning",
  },
  {
    event: "pendant_pairing_failed",
    kind: "omi",
    reason: "nothing_answered",
    seconds: 90,
  },
  { event: "pendant_paired", kind: "limitless", seconds: 75 },
  { event: "pendant_first_sync_done", kind: "limitless", seconds: 900 },
  {
    event: "pendant_pairing_state",
    kind: "omi",
    seconds: 4,
    state: "several_nearby",
  },
  { event: "pendant_chosen", kind: "omi", reason: "closest", seconds: 9 },
  {
    event: "pendant_firmware_read",
    firmware: "1.1.20",
    kind: "limitless",
    seconds: 80,
  },
  {
    event: "pendant_firmware_update",
    from: "3.0.19",
    kind: "omi",
    seconds: 0,
    state: "started",
    to: "3.0.26",
  },
  {
    event: "pendant_firmware_update",
    from: "3.0.19",
    kind: "omi",
    reason: "not_installed",
    seconds: 95,
    state: "failed",
    to: "3.0.26",
  },
] as const;

describe("the phone's onboarding and pendant pairing", (): void => {
  it("pass with their enums and seconds alone, under analytics", (): void => {
    expect(captureOf(usage, step, start)).toStrictEqual({
      event: "onboarding_step_done",
      properties: Object.fromEntries<unknown>([
        ["seconds", STEP_SECONDS],
        ["step", "pendant"],
        ["$app_version", "development"],
        ["$ip", "0.0.0.0"],
        ["distinct_id", id],
        ["$process_person_profile", false],
        ["$geoip_disable", true],
      ]),
    });
    for (const report of pairing) {
      const { event, ...details } = report;
      expect(captureOf(usage, report, start)).toMatchObject({
        event,
        properties: details,
      });
    }
  });

  it("never under error reports, his Off, or with any other field or value", (): void => {
    expect(captureOf(errors, step, start)).toBeUndefined();
    expect(
      captureOf(Reporting.parse({ analytics: false }), step, start)
    ).toBeUndefined();
    for (const bad of [
      { ...step, step: "Sam's Omi" },
      { ...step, name: "Omi 4F2A" },
      { ...step, seconds: -1 },
      { ...step, seconds: 1.5 },
      { ...pairing[0], state: "near Sam" },
      { ...pairing[2], device: "AB:CD" },
      { ...pairing[5], reason: "Omi 4F2A" },
      { ...pairing[6], firmware: "1.1.20 on Sam's pendant" },
      { ...pairing[6], firmware: "v1.1.20" },
      { ...pairing[6], firmware: "1" },
      { ...pairing[6], firmware: "" },
      { ...pairing[7], from: "Omi CV 1 by Sam" },
      { ...pairing[7], kind: "limitless" },
      { ...pairing[8], reason: "Sam's phone died" },
    ]) {
      expect(PhoneEvent.safeParse(bad).success).toBe(false);
    }
  });
});

interface BuiltSender {
  drainReporting: typeof import("./developer-reporting").drainReporting;
  reportToDeveloper: typeof import("./developer-reporting").reportToDeveloper;
}

const isBuiltSender = (value: unknown): value is BuiltSender =>
  typeof value === "object" &&
  value !== null &&
  "drainReporting" in value &&
  typeof value.drainReporting === "function" &&
  "reportToDeveloper" in value &&
  typeof value.reportToDeveloper === "function";

const readSender = async (dir: string): Promise<BuiltSender> => {
  await Bun.build({
    entrypoints: [join(import.meta.dir, "developer-reporting.ts")],
    target: "bun",
    outdir: dir,
    define: Object.fromEntries([
      ["LIFE_POSTHOG_PROJECT", '"phc_fixture"'],
      ["Bun.env.NODE_ENV", '"production"'],
      ["process.env.LIFE_NOW", '""'],
      ["process.env.LIFE_REPLAY_CLOCK", '""'],
    ]),
  });
  const mod: unknown = await import(join(dir, "developer-reporting.js"));
  if (!isBuiltSender(mod)) {
    throw new Error("built developer-reporting missing exports");
  }
  return mod;
};

const reportAcrossRevocation = async (dir: string): Promise<void> => {
  const sender = await readSender(dir);
  const settings = join(dir, "settings.json");
  await Bun.write(
    settings,
    JSON.stringify({ reporting: usage, privateText: "secret" })
  );
  sender.reportToDeveloper(dir, "life_asked", start);
  await sender.drainReporting();
  await Bun.write(settings, "{}");
  sender.reportToDeveloper(dir, "life_asked", start + 1);
  await sender.drainReporting();
};

describe("release reporting", (): void => {
  it("the EU sender absorbs offline failures and rereads consent after revocation", async (): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), "reporting-"));
    const offline = spyOn(globalThis, "fetch").mockRejectedValue(
      new Error("offline")
    );
    try {
      await reportAcrossRevocation(dir);
      expect(offline.mock.calls).toStrictEqual([
        [
          "https://eu.i.posthog.com/i/v0/e/",
          expect.objectContaining({
            redirect: "error",
            credentials: "omit",
            method: "POST",
            body: JSON.stringify({
              ...captureOf(usage, "life_asked", start),
              ...Object.fromEntries([["api_key", "phc_fixture"]]),
            }),
          }),
        ],
      ]);
    } finally {
      offline.mockRestore();
      await rm(dir, { force: true, recursive: true });
    }
  });
});
