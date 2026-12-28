import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { spansIn } from "../../apps/server/src/host/watcher/spoken-ask/wake/hear-wake-words";
import { blockFrom } from "../../apps/voice-server/src/cut/cutter";

// Permanent regression gate for the end-to-end "Hey Life" fast path:
// phone wake window & threshold -> instant local feedback & handoff -> voice-server pre-wake isolation ->
// watcher overlapping-speaker wake -> deduped server receipt.

const ROOT = join(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf-8");

describe("hey-life-fast-path regression gate", () => {
  test("diagnostics checks the live subscription and the same phone backlog as Pendant", () => {
    const diagnostics = read("apps/ios/Life/Settings/DiagnosticsView.swift");
    expect(diagnostics).toContain(
      "isConnected && capture.shown.deviceKind == .omi && capture.shown.isOmiLive"
    );
    expect(diagnostics).toContain("whatIsNotOnTheMac(");
    expect(diagnostics).toContain("held.phoneDuration > .zero");
    expect(diagnostics).not.toContain("uploads.unsent");
  });

  test("iPhone wake upload window stays >= 25 s so trailing speech + 2 s pause bypasses 15 s background throttle", () => {
    const src = read("apps/ios/Life/Sync/SyncStore.swift");
    const match =
      /func wakeTriggered[\s\S]*?addingTimeInterval\(([0-9.]+)\)/.exec(src);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThanOrEqual(25);
  });

  test("wake model threshold defaults <= 0.95, supports voice.heyLifeThreshold preference, and ETag incorporates threshold", () => {
    // The route serves the model; the threshold and its preference live with the model files (#4004).
    const route = read("apps/voice-server/src/routes/wake-model.ts");
    const files = read("apps/voice-server/src/wake/wake-model-files.ts");
    const cap = /DEFAULT_THRESHOLD\s*=\s*([0-9.]+)/.exec(files);
    expect(cap).not.toBeNull();
    expect(Number(cap?.[1])).toBeLessThanOrEqual(0.95);
    expect(files).toContain("heyLifeThreshold");
    expect(route).toContain(":${");
    const rows = read("apps/server/src/wire/settings/setting-rows.json");
    expect(rows).toContain('"voice.heyLifeThreshold"');
  });

  test("on-device wake triggers instant local feedback + pending bubble, and NotificationService clears & caches handoff", () => {
    const app = read("apps/ios/Life/Root/LifeApp.swift");
    expect(app).toContain("life.noteSpokenWake(start: start, end: end)");
    // Instant local feedback: `onHeyLifeChange` -> `HeyLifeLiveActivity` -> the Live Activity's host, with
    // `HeyLifeLocalFeedback.show` when iOS refuses in the background.
    expect(app).toContain(
      "life.thread.onHeyLifeChange = { [weak self] ask in self?.heyLifeChanged(ask) }"
    );
    expect(app).toContain("heyLifeOutside.follow(ask)");
    const outside = read(
      "apps/ios/Life/LiveActivity/HeyLifeLiveActivity.swift"
    );
    expect(outside).toContain("host.start(");
    expect(
      read("apps/ios/Life/LiveActivity/Phone/LifeActivityHost.swift")
    ).toContain("Activity.request(");
    expect(outside).toContain(
      "HeyLifeLocalFeedback.show(ask, isFirst: isFirst)"
    );
    expect(outside).toContain("HeyLifeLocalFeedback.clear()");
    const ext = read("apps/ios/NotificationService/NotificationService.swift");
    expect(ext).toContain("ThreadNotificationCache.keep(");
    expect(ext).toContain("ThreadNotification.localWakeId");
  });

  test("voice-server cutter isolates wake blocks from pre-wake fragments without splitting seam-spanning greetings", () => {
    const span = (startS: number, durS: number) => ({
      end: (startS + durS) * 1000,
      kept: durS * 1000,
      start: startS * 1000,
    });
    // Holds pre-wake until wake's 2 s pause completes (doesn't clog worker early).
    expect(
      blockFrom(
        [span(0, 4), span(5, 3)],
        0,
        8000,
        9000,
        20_000,
        [],
        [
          {
            end: 6200,
            start: 5500,
          },
        ]
      ).last
    ).toBeNull();
    // Once 2 s pause is proven, splits pre-wake off at index 0.
    expect(
      blockFrom(
        [span(0, 4), span(5, 3)],
        0,
        12_000,
        12_000,
        20_000,
        [],
        [
          {
            end: 6200,
            start: 5500,
          },
        ]
      ).last
    ).toBe(0);
    // Seam-spanning greeting stays together in one wake job.
    expect(
      blockFrom(
        [span(0, 4), span(4.5, 4.5)],
        0,
        11_000,
        11_000,
        20_000,
        [],
        [
          {
            end: 5300,
            start: 3800,
          },
        ]
      ).last
    ).toBe(1);
  });

  test("watcher wakes on overlapping-speaker wake-marked 'Life, ...' without false triggers or split duplicates", () => {
    const wake = {
      end: "2026-10-19T10:00:11.200Z",
      start: "2026-10-19T10:00:09.800Z",
    };
    const overlap = spansIn(
      [
        {
          at: "2026-10-19T10:00:05.000Z",
          end: "2026-10-19T10:00:10.000Z",
          ref: "j1:0",
          seen: "2026-10-19T10:00:10.000Z",
          text: "Hey voilà ce que je te disais",
          wake,
          who: "other",
        },
        {
          at: "2026-10-19T10:00:10.100Z",
          end: "2026-10-19T10:00:12.500Z",
          ref: "j1:1",
          seen: "2026-10-19T10:00:13.000Z",
          text: "Life, how's the weather today?",
          wake,
          who: "me",
        },
        {
          at: "2026-10-19T10:00:29.000Z",
          end: "2026-10-19T10:00:31.000Z",
          ref: "j1:2",
          seen: "2026-10-19T10:00:32.000Z",
          text: "Life is great today.",
          wake,
          who: "me",
        },
      ],
      "2026-10-19T10:00:05.000Z"
    );
    expect(overlap.map((s) => s.quote)).toStrictEqual([
      "Life, how's the weather today?",
    ]);

    const split = spansIn(
      [
        {
          at: "2026-10-19T10:00:09.800Z",
          end: "2026-10-19T10:00:10.200Z",
          ref: "j2:0",
          seen: "2026-10-19T10:00:11.000Z",
          text: "Hey",
          wake,
          who: "me",
        },
        {
          at: "2026-10-19T10:00:10.400Z",
          end: "2026-10-19T10:00:12.000Z",
          ref: "j2:1",
          seen: "2026-10-19T10:00:12.000Z",
          text: "Life, remind me",
          wake,
          who: "me",
        },
      ],
      "2026-10-19T10:00:09.800Z"
    );
    expect(split.map((s) => s.quote)).toStrictEqual(["Hey Life, remind me"]);
  });

  test("wake-marked asks suppress the duplicate server thread.heard receipt while preserving spoken health", () => {
    const intake = read(
      "apps/server/src/agent-service/main-session/spoken-and-told-ask-intake.ts"
    );
    expect(intake).toContain('typeof a.after.wakeStart === "string"');
    expect(intake).toContain('log("spoken.direct"');
  });
});
