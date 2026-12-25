# Full Zero-PII Telemetry Waves 1–3 [IMPLEMENTING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/telemetry-waves-1-2-3
Thread: 1f8e1a71-a928-4d83-92f0-419f72cb667d
Worktree: t3-42268885-6316da118b159dc9

## Objective

Ship all 3 approved telemetry waves in 3 clean, focused PRs while preserving Life's zero-PII guarantees and independent consent switches (`reporting.diagnostics`, `reporting.analytics`, `reporting.setup`).

## Plan-review amendments (2026-12-25)

- D01 · Drop duplicate iOS `MetricKit` listener: `apps/ios/Life/Health/HealthReporter.swift` already registers `MXMetricManager` and uploads to `voice-server` `diagnostics`.
- D02 · Leave `reporting.setup` out of Android `DiagnosticConsent`: `reporting.setup` is strictly host setup progress (Mac/Windows).
- D03 · Keep `life_asked` contract unchanged (phone asks only, matching `phone-reporting.test.ts`). Track broader product actions via closed-enum `feature_used` under `reporting.analytics`.
- D04 · `repeatBucket` (`"1" | "2-5" | "6-20" | "21+"`) in `voice-server` `storeDiagnostic` emits ONLY when crossing a bucket boundary, and `voiceStage`/`repeatBucket` stay strictly on `DiagnosticContext`.
- D05 · Coarse `arch`/`osMajor`/`ramBucket` live on `install_active` (1×/UTC day) ONLY, never globally in `basePropertiesOf`. Persist the UTC-day stamp under `LIFE_STATE_DIR/watch/install-active.day`.
- D06 · Never add fields to existing `PhoneEvent` variants (older hosts use `.strict()`). New event variants fail closed (400) on older hosts and drop silently client-side.
- D07 · Deliver as 3 PRs: Wave 1 (remote debugging), Wave 2 (DAU/dwell/frustration), Wave 3 (adoption/latency/workers).

## Milestones

- [x] Plan review & amendments · D01–D07
- [ ] Wave 1 PR · `runFailureOf` splits, `DiagnosticContext` (`voiceStage`, `repeatBucket`), Android `pendantFirmware` + `ui_failure` retry expansion
- [ ] Wave 2 PR · `install_active`, `app_session`, `screen_dwell`, `setting_toggled`, `card_draft_edited`, `card_withdrawn`, `life_ask_stopped`, `app_revoked`
- [ ] Wave 3 PR · `feature_used`, `read_latency`, `network_state_changed`, `worker_run`, `push_event`, `SECURITY.md` + `docs/operations.md`
- [ ] Blind intent verification PASS on `origin/main`
