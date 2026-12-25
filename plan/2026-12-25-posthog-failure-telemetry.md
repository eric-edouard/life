# PostHog failure-state and retry telemetry [REVIEWING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/posthog-failure-telemetry-audit
Thread: 1f8e1a71-a928-4d83-92f0-419f72cb667d
Worktree: t3-42268885-6316da118b159dc9

## Objective

Close the 5 verified PostHog EU telemetry blind spots so every crash, server error, UI failure state, and repeated "Try again" retry loop (`attempt >= 2`) is traceable by platform, surface, and prior surface with zero PII.

## Observable success

1. Host and phone PostHog events carry a closed `platform` (`macos` | `windows` | `ios` | `android`).
2. `runFailureOf()` maps known server/watcher/archive/memory/bridge/chat-sync/Windows step prefixes into fixed failure categories instead of collapsing 2,809 events/week into `run_error`.
3. Voice-server diagnostic forwards (`crash`, `hang`, `app_error`, `server_error`, etc.) include closed `platform`, numeric `phoneBuild` (when valid), and `httpStatus` (`100..599`, when present) with zero raw strings.
4. A single closed-enum `ui_failure` event (`surface`, `action: "shown" | "retry"`, `attempt: 1..20`, `prevSurface?`, `platform?`, `phoneBuild?`) is gated by `reporting.diagnostics` (Share error reports, never joined with analytics/setup IDs) and wired across iOS, Android, macOS, and Windows failure/retry paths.
5. Android reaches telemetry parity with iOS (`voice_setup_state`, `pendant_sync_state`, `pendant_pairing_*`, `ui_failure`, and honors consent state before posting).
6. `SECURITY.md`, `docs/operations.md`, `scripts/gates/what-leaves.test.ts`, and unit tests across server, voice-server, iOS, and Android pass.

## Decisions

- D01 · 2026-12-25 · Gate `ui_failure` under existing `reporting.diagnostics` (Share error reports, on by default), sent as event `ui_failure` (not `$exception`) so single-tap UI retries do not pollute error-tracking crashes while staying isolated under the diagnostics random ID.
- D02 · 2026-12-25 · Reuse `POST /reporting/phone` for phone `ui_failure` events (phone-token only, strict Zod validation) so no new auth boundary or route is added. `captureOf` routes `ui_failure` to `reporting.diagnostics` and feature events to `reporting.analytics` so switch IDs never cross.
- D03 · 2026-12-25 · Keep `platform` derived in `basePropertiesOf` (`macos` | `windows` for host events; overridden by validated `ios` | `android` on phone events and voice-server diagnostics). Zero free-form strings, device IDs, or error text.
- D04 · 2026-12-25 · For macOS post-setup UI failures, add `life settings report-failure <surface> <action> <attempt> [prevSurface]` (refused under `UNDER_AGENT_ENV` via `OWNER_WRITES.settings`, drained by `cli.ts`). For Windows overview/post-setup pages, add `POST /ui-failure` on `setup-server.ts` (included in its `bodyLimit` list and guarded by `isOwnOrigin`) and wire tray retries in `supervisor-loop.ts`.
- D05 · 2026-12-25 · Scope `ui_failure` strictly to post-setup surfaces (under `reporting.diagnostics`); setup-phase failures stay on `setup-reporting.ts` (`reporting.setup`) so welcome-screen consent is never bypassed or silently dropped before `watch.ts` runs. Attempt counters live in memory per screen visit (capped at 20, reset on success/leave).
- D06 · 2026-12-25 · Plan-review amendment: pass validated `platform` explicitly into `basePropertiesOf(distinctId, platform)` so `details` cannot override privacy fields and host OS never overwrites `"ios"`/`"android"`. Older `PhoneEvent` payloads without `platform` omit `platform` rather than stamping host OS.
- D07 · 2026-12-25 · Plan-review amendment: widen `PhoneBuild` to `/^(?:[0-9]{8}\.[0-9]{4}|[0-9]{1,10})$/u` in `developer-reporting.ts` and `PhoneProgressReporter.kt` so Android `VERSION_CODE` builds are preserved alongside iOS `YYYYMMDD.HHMM`.
- D08 · 2026-12-25 · Plan-review amendment: in `voice-server` `storeDiagnostic`, derive `platform` from host OS for `server_error`, or `d.build.os` prefix (`/^iOS\b|^iPadOS\b/i` -> `"ios"`, `/^Android\b/i` -> `"android"`, else omit), never forwarding raw OS/device strings. Keep the new context arg optional on `reportToDeveloper`.
- D09 · 2026-12-25 · Plan-review amendment: on Android, gate `ui_failure` sends on `reporting.diagnostics` and feature events on `reporting.analytics` (persisted in `Store.kt`) so the two switches stay independent.

## Affected files & boundaries

- Server core & routes: `apps/server/src/core/developer-reporting.ts`, `apps/server/src/core/developer-reporting.test.ts`, `apps/server/src/host/http/phone-reporting-route.ts`, `apps/server/src/host/commands/settings-command.ts`, `apps/server/src/core/write-allowlists.ts`, `apps/server/src/host/cli-owner-writes.test.ts`
- Voice server: `apps/voice-server/src/store/diagnostics.ts`, `apps/voice-server/src/store/diagnostics.test.ts`
- Windows host: `apps/server/src/host/windows/setup-server.ts`, `apps/server/src/host/windows/overview/overview-page.ts`, `apps/server/src/host/windows/supervisor-loop.ts`, `apps/server/src/host/windows/setup/setup.js`, `apps/server/src/host/windows/overview/overview.js` (and retry handlers)
- iOS: `apps/ios/Kit/Sources/LifeTransport/PhoneReport.swift`, `apps/ios/Kit/Tests/LifeConnectorTests/PhoneReportTests.swift`, `apps/ios/Life/Onboarding/OnboardingReporter.swift` (and shared `UiFailureReporter` + failure/retry call sites)
- Android: `apps/android/app/src/main/kotlin/com/ericedouard/life/settings/phone/PhoneProgressReporter.kt`, `apps/android/app/src/main/kotlin/com/ericedouard/life/App.kt`, `apps/android/app/src/main/kotlin/com/ericedouard/life/Store.kt` (and failure/retry + pendant/voice parity call sites)
- macOS: `apps/mac/Sources/LifeAppCore/SetupProgress.swift` (or `UiFailureReporter.swift`) + Mac failure/retry views
- Docs & gates: `SECURITY.md`, `docs/operations.md`, `scripts/gates/what-leaves.test.ts`

## Verification checks

- `bun test apps/server/src/core/developer-reporting.test.ts apps/voice-server/src/store/diagnostics.test.ts apps/server/src/host/cli-owner-writes.test.ts scripts/gates/what-leaves.test.ts`
- Hostile payload tests: reject unknown `surface`, `action`, `platform`, out-of-range `attempt` (`0`, `21`, float), extra keys, free-form strings, and unauthenticated/non-phone calls; verify `diagnostics` off blocks `ui_failure` even when `analytics` is on, and `analytics` off still allows `ui_failure` when `diagnostics` is on.
- Verify `runFailureOf` maps known prefixes to fixed categories and unknown strings to `run_error`.
- Verify `storeDiagnostic` forwards closed `platform`/`phoneBuild`/`httpStatus` without leaking error message, route, or stack.
- Verify Swift/Kotlin compilation/tests where runnable locally or flag Mac mini / CI verification clearly.

## Milestones

- [x] Plan review · D01 D02 D03 D04 D05 D06 D07 D08 D09
- [x] Server and voice-server telemetry · D01 D02 D03 D04
- [x] iOS and Android telemetry + parity · D02 D05
- [x] macOS and Windows UI failure telemetry · D04 D05
- [ ] Docs, privacy gates, tests, and PR review · D01 D02 D03 D04 D05
