# Nuke Computer Call Recording [DONE]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/remove-computer-call-recording
Thread: 2bd2b28a-306c-4099-8dc8-be633f0242e5 (handoff)
PRs: https://github.com/eric-edouard/life/pull/6205
Work-Outcome: Remove computer call recording (macOS & Windows), its setting, microphone permission, native helpers, host supervisor job, voice-server ingest, phone UI/onboarding, tests and docs while keeping screen memory, pendant recording, multi-Omi Android support, and existing archived computer calls cleanly readable, drained and deduplicated (pending owner decision on whether to keep or delete archived calls).

## Objective

Remove computer call recording completely from Life per the owner's explicit "nuke" request (28 Dec 2026: *"call recorded by my computer ? We have that ? if yes launch new neon thread on nuking it"* and *"on screen activity recording is good"*), plus his follow-up confirming removal of computer microphone permission (*"after this we should not require the permission to use comptuer audio mics anymore right ?"*).

## Plan Review History

- **Round 2 (`Plan: reshape`, `codex/gpt-6.3-astra`, reviewed `657d5c0511`):**
  - All 5 round-1 resolutions passed. One remaining blocker: remove `"PUT /sources/{sourceId}/pages/{firstPage}"` from `VOICE_SERVER_WRITES` in `apps/server/src/voice-server/voice-server-call.ts` so it stays in lockstep with `openapi.json` / `voice-server-contract.test.ts` and the host refuses page uploads before fetching. → **Resolved in §1 (Voice server ingest) & Risks/Verification.**
  1. Protect live `MACHINE_DIR/call-sound` from dev checkouts (`isAppState` only checks `stateDir`, not `MACHINE_DIR`), preserve unrecognized files, and test checkout isolation. → **Resolved in §1 (Spool handling).**
  2. Preserve already-accepted `raw_pages` with `codec = 'computer'` (10-minute labeling/cutting tail + recutting) while archived calls are kept instead of dropping `"computer"` from `PROCESSED_CODECS` / `computerPackets`. → **Resolved in §1 & §2.**
  3. Close ALL write routes accepting `SourceId` (`pages`, `speech`, `timeline`, `wakes`, `wakes/speech-end`, `presses`, `backup`) against `computer:*` while preserving historical reads. → **Resolved in §1 (Voice server ingest).**
  4. Apply Category D to stored `life:settings` blocks in `agent-service.sqlite` (`thread_entry.answer` via `STORE_STEPS` + `STORE_VERSION` + `retired-blocks.ts`) and add `core/settings-schema.ts` to `scripts/packaging/rollback-shape.ts`. → **Resolved in §1 (Settings & stored answers).**
  5. Explicitly update `.github/workflows/windows-codex.yml`, `.github/workflows/release.yml`, `scripts/gates/finish-window.test.ts`, and `scripts/e2e/windows-setup.ts`. → **Resolved in §1 (CI, release & E2E gates).**

## Scope & Decisions

### 1. Removed unconditionally (live capture, permissions, settings, UI, packaging, CI, docs)
- **Settings, stored `life:settings` blocks & upgrade migration (Category C/D):**
  - Remove `voice.listensToCalls` from `Settings` (`apps/server/src/core/settings-schema.ts`), `setting-rows.json`, `settings-gate.ts`, `setup-settings.ts`, `scripts/gates/settings-complete.test.ts`, and `fixtures/wire/life/read_settings.json`.
  - Add idempotent forward converter `dropVoiceListensToCalls` in `apps/server/src/core/settings.ts` (runs in `migrateSettingsFile` under `settings.lock` behind a dated `settings.json.before-conversion-*` backup; removes empty `voice: {}` so upgraded output matches fresh install byte-for-byte). Cover in `scripts/gates/data-migration-gate.test.ts`.
  - **Stored `life:settings` answers (`agent-service.sqlite`):** Extend `withoutRetiredBlocks` (`apps/server/src/agent-service/store/retired-blocks.ts`) to strip `"voice.listensToCalls"` from stored ```` ```life:settings ```` fences in `thread_entry.answer` (preserving any other keys in `keys`; if `"voice.listensToCalls"` was the sole key and no `offer` text remains, replace the fence with plain readable fallback `"Call recording (removed)"`). Append one numbered step to `STORE_STEPS` (`apps/server/src/agent-service/store/store-step.ts`) and bump `STORE_VERSION` (`agent-service-shape.ts`). Test in `store-step.test.ts`, `data-migration-gate.test.ts`, and `mcp-compat-gate.test.ts`.
  - Add `core/settings-schema.ts` to `scripts/packaging/rollback-shape.ts` (and verify `data-migration-gate.test.ts` rollback coverage).
- **Computer microphone permission (Mac & Windows — verified unused by anything else):**
  - Verified that "Teach Life your voice" on Mac/Windows (`SetupVoice.swift` / `teach-owner-voice.ts`) listens through the pendant and only plays back clips via `AVAudioPlayer`; nothing else on Mac or Windows opens the computer microphone.
  - **macOS:** Remove `NSMicrophoneUsageDescription` and `com.apple.security.device.audio-input` entitlement from `scripts/packaging/app.ts`; remove `PermissionID.microphone` from `apps/mac/Sources/LifeAppCore/SetupPermissions.swift`, `PermissionsStep.swift`, `SetupWindow.swift`, `LifeEventKit/Access.swift`, `SetupComputerScreen.swift`, `ComputerScreenStep.swift`; remove `microphone` from `ScreenCheck` (`host-platform-contract.ts`, `mac-access.ts`, `host-platform-mac.ts`, `mac-steps.ts`, `computer-screen-command.ts`, `core/developer-reporting.ts`). Update `Screen & System Audio Recording` copy in `SetupPermissions.swift` to drop "hear this Mac" / "Remember calls and what this Mac plays" while keeping it for `screen.remembersWords` and `host.screenOnPhone`.
  - **Windows:** Delete `apps/server/src/host/platform/microphone-windows.ts` and `microphone-windows.test.ts`; remove microphone reads/opens/UI from `host-platform-windows.ts`, `setup-server.ts`, `setup-computer-screen.js`, `setup-state.js` and their tests.
- **Native helpers & packaging:**
  - **macOS:** Delete `apps/mac/Sources/LifeListen/*`, `apps/mac/Sources/ListenRules/*`, and their targets/tests in `apps/mac/Package.swift`; remove `life-listen` build/copy/sign from `scripts/packaging/app.ts` and `apps/mac/README.md`.
  - **Windows:** Delete `apps/windows-screen/src/listen/*`, `apps/windows-screen/tests/listen.rs`, and `life-listen` binary/dependencies from `apps/windows-screen/Cargo.toml` and `apps/windows-screen/README.md`; remove `life-listen.exe` from `scripts/packaging/windows.ts`.
- **CI, release & E2E gates:**
  - `.github/workflows/windows-codex.yml` and `.github/workflows/release.yml`: remove `'life-listen.exe'` from packaged-artifact assertions.
  - `scripts/gates/finish-window.test.ts`: update expected Mac screen-use count (`+ 2` for Find + Phone instead of `+ 3`).
  - `scripts/e2e/windows-setup.ts`: remove `"Remember your calls"` from the computer-screen setup walk.
  - Update `scripts/gates/imports.test.ts`, `scripts/gates/approved-drift.json`, `scripts/gates/behaviour-baseline.json`, and `fixtures/e2e/coverage-map.json` for removed `call-sound`, `voice.listensToCalls`, and `microphone` permission.
- **Host process, CLI, spool & status:**
  - Delete `apps/server/src/host/processes/call-sound.ts`, `call-sound.test.ts`, `call-sound-spool.ts`, `apps/server/src/host/commands/call-sound-command.ts`.
  - Remove `call-sound` from `LIFE_PROCESSES` (`core/life-processes.ts`), `supervised.ts`, `host-platform-{mac,windows}.ts`, `host/cli.ts`, `host/status/*` (`app-answer`, `activity-causes`, `activity-words`, `overview-controls`, `overview-words`, `read-overview`, `setup-steps`, `source-nodes`), `host/integrations/integrations.ts`, `host/windows/tray.ts`, `host/windows/supervise.ts`.
  - **Spool handling on upgrade (`<machineDir>/call-sound`):**
    - Add `isPathInAppMachineDir` in `apps/server/src/core/platform.ts` (analogous to `isPathInAppState`: true when running from a `.git` checkout and target resolves inside `APP_MACHINE_DIR`).
    - In `runStartupAdmission(options)`: accept optional `machineDir?: string`. Only target `MACHINE_DIR` when `staged !== true && options.stateDir === undefined && options.machineDir === undefined` (otherwise use explicit `options.machineDir`, or skip when only a temporary `stateDir` was passed). Always refuse/skip if `isPathInAppMachineDir(spoolDir)` is true so a dev checkout can NEVER touch live `APP_MACHINE_DIR/call-sound`.
    - When `spoolDir` exists: inspect entries. Known removable spool metadata/temp files are strictly `sent.json` and `*.part`. If every entry is known metadata/temp (0 unsent page files `^\d{12}-\d+$` and 0 unrecognized files), delete `spoolDir` cleanly (`rmSync`). If any unsent page file or unrecognized file is present, atomically rename `spoolDir` to `join(machineDir, "call-sound.retired-<timestamp>-<uuid>")` and log `call-sound.spool.retired` with `{ pages, otherFiles, path }` (never deleting unrecognized files, never silently stranding or silently destroying audio).
- **Voice server ingest (close ALL write paths into `computer:*`, keep historical reads):**
  - Remove `"computer"` from `PageBatch.codec` (`apps/voice-server/src/thin-phone/pages.ts`, HTTP ingest schema), remove `"PUT /sources/{sourceId}/pages/{firstPage}"` from Life's token routes in `apps/voice-server/src/app.ts` (and the `isLifeToken` branch in `routes/pages.ts`), and remove `"PUT /sources/{sourceId}/pages/{firstPage}"` from `VOICE_SERVER_WRITES` in `apps/server/src/voice-server/voice-server-call.ts` so the host refuses page uploads before fetching and stays in lockstep with `openapi.json` / `voice-server-contract.test.ts`.
  - Add `WritableSourceId = SourceId.refine((id) => !isComputer(id), "computer call sources are retired")` in `apps/voice-server/src/routes/common.ts` and apply it to EVERY write route accepting a source ID:
    - `PUT /sources/{sourceId}/pages/{firstPage}` (`routes/pages.ts`)
    - `PUT /sources/{sourceId}/speech/{firstPage}` (`routes/speech.ts`)
    - `PUT /sources/{sourceId}/timeline` (`routes/timeline.ts` — refine its `sourceId` param to reject `isComputer`)
    - `POST /sources/{sourceId}/wakes`, `POST /sources/{sourceId}/wakes/speech-end`, `POST /sources/{sourceId}/presses` (`routes/timeline.ts`)
    - `PUT /backup/packs/{sourceId}/{name}`, `PUT /backup/source-db/{sourceId}` (`routes/backup.ts`)
  - Keep read routes (`GET /sources/{sourceId}/ingest`, `GET /sources/{sourceId}/blocks`, `GET /backup/{sourceId}`, `GET /changes`, `GET /conversations/{id}`, etc.) accepting `SourceId` so historical `computer:*` reads remain valid.
  - Regenerate `apps/voice-server/openapi.json` and `fixtures/wire/` (`WRITE_WIRE=1`).
- **Phone apps (iOS & Android twins):**
  - Remove `voice.listensToCalls` setting name, `Call recording` tile & `.calls` picture (`ConnectionAndSetupPage.swift` / `ConnectionAndSetupPage.kt`), `.calls` onboarding window (`FinishWindow.swift` / `FinishStage.kt`), `TeachVoiceInlineRow` / `callsVoicePromptDismissed` (`ConnectionAndSetupPage`, `SpeechToTextPage`, `PendantPages.kt`), and `listensToCalls` branch of `showsVoiceIdentity` / `HelperAnswers.swift` / `CatalogMetadata.swift` / `SettingNames.swift` / `SettingNames.kt` / `SettingsMap.swift` / `SettingsMap.kt`.
  - Keep `Teach Life your voice` for pendant pairing (`Hey Life` speaker verification) intact.
- **Docs, design pages, floorplan, glossary:**
  - Remove computer call recording from `SECURITY.md`, `NOTICE` (check if any Rust/Swift audio dep notice is only for `life-listen`), `docs/glossary.md`, `docs/architecture.md`, `docs/product.md`, `docs/sources.md`, `docs/operations.md`, `docs/use/windows.md`, `docs/voice/SECURITY.md`, `docs/voice/processing.md`, `docs/voice/sync.md`, `docs/voice/decisions.md`, `docs/design/2026-12-23-settings-depth/index.html`, `docs/design/2026-12-25-move-life/*`, `floorplan/how/calls.json`, `floorplan/architecture.json`, `floorplan/descriptions/*`, `floorplan/product/architecture.json`, `apps/voice-server/src/thin-phone/README.md`, `apps/voice-server/AGENTS.md`.

### 2. Stored recordings (`computer:<uuid>`, 490 jobs / ~7.3h, 23–26 Dec 2026) — Owner Decision Pending
- **Default (Recommended): Keep archived calls readable, drained & deduplicated.**
  - Preserves 7.3h of real recorded conversations, drains any already-accepted `raw_pages` caught in the final 10-minute window at upgrade, and avoids breaking/orphaning memory citations or requiring a destructive live-archive migration.
  - Exact minimal code retained **solely** for historical `computer:*` rows (zero capture, zero UI, zero permissions, zero new ingest):
    1. `packages/voice-db/src/schema/sources-and-pages.ts`: `isComputer` / `isComputerSql` inside `isOwnRecorder` / `isOwnRecorderSql` and `isPendant` (keeps `android-omi-` and historical `computer:` isolated in `holdsTurn` / `conversation_jobs`), plus `"computer"` in `rawPages.codec` and `PROCESSED_CODECS` so already-ingested pages in the final 10-minute window finish processing/recutting cleanly.
    2. `apps/voice-server/src/thin-phone/page-rules.ts` & `page-labels.ts`: keep `computerPackets` strictly as the historical drain/recut decoder for already-stored `raw_pages` rows (no new rows can enter via HTTP).
    3. `apps/voice-server/src/cut/grouping.ts`: `COMPUTER_ANCHOR_ID` (`8001`) in `anchorOf` / `idHead` so historical computer conversations keep stable IDs.
    4. `apps/voice-server/src/store/quiet-ranges.ts`, `transcript-rows.ts`, `wake-reads.ts`: `isComputer` / `not like 'computer:%'` guards so phone quiet ranges don't retroactively hide historical calls and old calls stay off the Pendant page and out of wake-model training.
    5. `apps/server/src/voice-server/voice-store.ts`, `voice-turns.ts`, `voice-server-feed.ts`, `host/watcher/hear-wake-words.ts`, `memory/units/unit-words.ts`: `IS_COMPUTER`, `heard_turns` temp view, `turnsWithDeletedTwin` / `readTwinsOfDeleted`, and `isComputer` wake guard so overlapping Dec 23–26 Pendant turns stay deduplicated, deletions hide twins cleanly, and feed replays never fire Hey Life on archived calls.
- **Alternative (if owner chooses delete):** Write a backed-up archive migration removing historical `computer:*` jobs/conversations/turns/raw_pages, and then delete all 5 items above as well (leaving only `android-omi-` in `isOwnRecorder`).

### 3. Must keep working (explicitly verified)
- Pendant recording (Limitless & Omi), including calls overheard in the room.
- Several Omis on Android (`isOwnRecorder` keeps `android-omi-` half intact).
- "Remember the screen" (`screen.remembersWords`) and "See computer from phone" (`host.screenOnPhone`) — Screen Recording permission stays for these two.
- `call.ended` and WhatsApp/phone call history (not audio recording).
- Voice notes, phone/computer dictation, "Hey Life" and pendant "Teach Life your voice".

## Risks & Verification

- **Strict exposure:** touches macOS entitlements/Info.plist (`scripts/packaging/app.ts`), permissions, `SECURITY.md`, stored `settings.json` schema, `agent-service.sqlite` (`STORE_VERSION`), and `apps/voice-server/openapi.json`. Requires independent plan review before editing and independent PR review (`review-strict`) before landing.
- **Checks:**
  1. `scripts/gates/data-migration-gate.test.ts` + `store-step.test.ts` + `mcp-compat-gate.test.ts`:
     - Upgrading `settings.json` with `voice.listensToCalls: true` / `false` -> dated backup, idempotent, fresh-install parity, zero errors.
     - Upgrading `agent-service.sqlite` containing ```` ```life:settings ```` blocks with `"voice.listensToCalls"` (alone and alongside other keys) -> stripped/flattened cleanly behind backup, idempotent, passes strict `BLOCKS.settings` validation.
     - `rollback-shape.ts` covers `core/settings-schema.ts`.
  2. Startup admission spool tests:
     - Empty/metadata-only `call-sound` dir removed cleanly.
     - Dir with unsent page files or unrecognized files retired to `call-sound.retired-*` with log event and all unrecognized files preserved.
     - Checkout isolation: running `runStartupAdmission({ stateDir: tempDir })` in a git checkout NEVER touches `APP_MACHINE_DIR/call-sound`; passing a path inside `APP_MACHINE_DIR` from a checkout is refused/skipped.
  3. Voice-server & host contract tests:
     - `apps/server/src/voice-server/voice-server-contract.test.ts` passes and verifies `writeVoiceServer` refuses `PUT /sources/.../pages/...` before fetching.
     - Rejects writes to `computer:*` on EVERY write route: `PUT /sources/computer:.../pages/0` (both Life token and device token, with `computer`, `omi`, and `limitless` codecs), `PUT /sources/computer:.../speech/0`, `PUT /sources/computer:.../timeline`, `POST /sources/computer:.../wakes`, `POST /sources/computer:.../wakes/speech-end`, `POST /sources/computer:.../presses`, `PUT /backup/packs/computer:.../...`, `PUT /backup/source-db/computer:...`.
     - Historical reads (`GET /sources/computer:.../ingest`, `GET /changes`, `GET /conversations/{id}`) and already-ingested `raw_pages` with `codec = 'computer'` (mid-10-minute-window upgrade test) still label, cut, read, and deduplicate cleanly via `heard_turns` and `turnsWithDeletedTwin`.
     - `own-recorders.test.ts` (Android multi-Omi still isolated).
  4. Fast local/CI `Static checks (Linux)` (`lint`, `types`, `design types`, `fallow`, `dupes`, `identity test`, `naming retirement`, `openapi`, `py compile`, `what leaves`), plus `scripts/gates/finish-window.test.ts` and targeted Mac/Windows/iOS/Android test suites on hosted CI / Mac mini (never heavy builds on this MacBook).
  5. Repo-wide grep confirming zero leftover live capture/setting/helper/mic references outside git history, migrations, and the explicitly listed archived-read layer.

## Milestones

- [x] Plan review · M1
- [x] Core settings migration, spool cleanup & voice-server ingest removal · M2
- [x] Mac & Windows helpers, permissions, host supervisor & packaging removal · M3
- [x] iOS & Android UI, onboarding & settings removal · M4
- [x] Docs, design pages, floorplan, wire fixtures & gates update · M5
- [x] Checks, independent PR review, land on main & intent-verifier PASS · M6

## Outcome

- Landed PR #6205 on `main` (`1d829b99d3ba88f0d2287b9662074d67234ebd69`) after 3-round independent plan review (`Plan: passes`) and 3-round independent strict PR review (`Result: clear`, `Verdict: Ship`).
- Follow-up cleanup commit removes remaining retired computer-call strings from `docs/design/2026-12-23-settings-depth/index.html` and 6 landing `artifacts/*.html` files found by `intent-verifier` round 1.
- Stored archived computer calls (~490 jobs, ~7.3h, 23–26 Dec 2026) remain untouched, readable, and deduplicated pending the owner's decision on keeping or deleting them.
