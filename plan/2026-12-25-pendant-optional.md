# Pendant-first, pendant-optional [DONE]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/pendant-free-life-experience
PRs: https://github.com/eric-edouard/life/pull/5807

## Objective

Make Life work cleanly end-to-end without a pendant across **server, voice-server, iOS, Android, macOS, and Windows**, while keeping Life pendant-first on onboarding.

**Observable success:**
- A fresh install choosing **No pendant** (on Mac or Windows + iOS or Android) finishes onboarding with zero pendant/voice nags, zero red health alerts/emails/tray dots, zero Bluetooth prompts, and working push notifications, Live Activities, composer dictation, voice notes, computer calls, and semantic search.
- Adding a pendant later from Settings works on both iOS and Android (clears `noPendant` and surfaces pendant controls).
- Forgetting a pendant returns to **Undecided** (with **Pair a pendant** and **I don't use one**), stops pendant sync cleanly, and preserves past recordings and `"From the pendant"` history.
- Saying `"Hey Life"` on a computer call never wakes Life or sends a pendant-settings refusal.

## Mental model & settled decisions (owner, 2026-12-25)

**Cut the door, not the room.** Replace scattered boolean checks with one 3-state pendant model:

| State | Meaning | Shown |
|---|---|---|
| **Paired** | A known pendant exists on the phone / voice server | Everything, as today |
| **Undecided** | `"Later"`, never answered, or forgot a pendant | Invitations to pair; **zero** status, alerts, or health checks |
| **None** | `phone.noPendant == true` (and no known pendant) | Nothing about pendants except one quiet **Add a pendant** row |

**Three invariants:**
1. **Status, health checks, and alerts require `Paired`.** `Undecided` and `None` never fire `"phone not reporting"`, red tray dots, or nightly health emails.
2. **Pairing invitations require `!= None`.**
3. **Shared voice features never check the pendant.** They check what feeds them (pendant, computer calls, or voice notes).

**Owner rulings (2026-12-25):**
- `"Hey Life"` on computer calls: **No, for everyone.** Computer calls (`computer:*` sources) never trigger wake words.
- `"Add a pendant"` location when `None`: **One quiet row on Settings Home** (under Phone & Computer on iOS; below devices on Android).
- Top-bar Pendant button when `Undecided` (`"Later"`): **Stays as `"Pair a pendant"`** (opens pairing + `"I don't use one"`). Gone when `None`.
- `Speech to text` page: **Two doors** — opens from **Computer** for everyone, and also from **Pendant** when `Paired`.
- Negative `"No pendant"` toggle removed from Settings screens; replaced by **Add a pendant** (when `None`) and **Pair a pendant** / **I don't use one** (when `Undecided`). Stored `phone.noPendant` key stays unchanged (no migration needed).
- All UI work follows `.claude/skills/life-ui-ux-design/SKILL.md` and `.claude/rules/surfaces.md`.

## Milestones

- [x] M1: Truth, server, voice-server & prompts · D01
- [x] M2: Onboarding across iOS, Android, Mac & Windows · D02
- [x] M3: Settings & top chrome (iOS + Android) · D03
- [x] M4: Accessories, Android service & Mac/Windows host UI · D04

## Detailed plan

### M1: Truth, server, voice-server & prompts (`D01`)

**Affected callers & changes:**
1. **Fix `pendantHeartbeat()` fallback bug** (`apps/voice-server/src/store/heartbeats.ts`): remove the `beats[0] ?? null` fallback so `GET /status/live` returns `pendant: null` unless a phone actually reported a pendant recording state (`SEEN`). Update tests covering `pendantHeartbeat` / `/status/live`. (Paired with M3/M4: `forgetPendant()` on both iOS and Android clears `recording.lastKnown` and sends a fresh heartbeat immediately so the server exits `Paired`.)
2. **Decouple `voice-server` launch from speech/transcription (`canRunVoiceServerOf` vs `canTranscribeOf`)** (`apps/server/src/host/processes/voice.ts`, `voice-recognition.ts`, `apps/server/src/host/status/app-answer.ts`, `apps/server/src/host/platform/host-platform-windows.ts`):
   - `voice-server` serves push notifications, Live Activities, heartbeats, Apple Health, location, and dictation even with no speech model installed — make `canRunVoiceServerOf` return `true` whenever bundled so `VOICE_LAUNCHES.server` always starts on both Windows and Mac.
   - Introduce `canTranscribeOf` (the previous condition: `capable || (cloudAuthorized && openRouterKey) || hasArchiveDb`) to gate `VOICE_LAUNCHES.identity`, `voiceRecognitionOf`, `app-answer.ts:62`, and `SPEECH_NEEDS_SETUP_WHY`. Update `voice-cloud-gating.test.ts`, `source-nodes.test.ts`, `tray.test.ts`, `look-for-broken-setup.ts`, and `source-nodes.ts` accordingly so Windows never launches `voice-identity` prematurely before OpenRouter/local speech is set up.
3. **Honor 3-state pendant model in server health, integrations, snapshots, setup & reports:**
   - `apps/server/src/host/integrations/integrations.ts` & `integration-health.ts`: emit `pendant` integration health/warnings (`phoneSilent`, `unreadable`, `silent`) **only when `Paired`** (not `Undecided`, not `None`). Never mark `pendant` as `broken` when `phone.noPendant === true` or no pendant is paired.
   - `apps/server/src/host/status/snapshot.ts`: emit `pendantCard` only when `Paired`; keep `voiceServerCard` active whenever voice server is expected to run (notifications depend on it).
   - `apps/server/src/sources/voice/voice-source.ts`: rename user-facing source label from `"Pendant"` to `"Recordings"` (`about: "Calls, voice notes, and recordings turned into text."`). Keep `"voice"` source id unchanged so `gather.ts` and `memory/search/vectors.ts` (`listening()`) keep working for calls & embeddings.
   - `apps/server/src/wire/settings/setting-rows.json`: remove `"needs": "pendant"` from `transcription` (and `voice.transcriber` if present) since calls and voice notes use it. Keep `"needs": "pendant"` on pendant-only settings (light, battery/storage alerts, Hey Life wake settings).
   - `apps/server/src/host/status/setup-steps.ts`: `pendant` is already marked `skipped` when `phone.noPendant === true` (`:183`); additionally, do not block on `owner_voice` when `phone.noPendant === true` unless computer calls (`voice.listensToCalls`) are on.
   - `apps/server/src/memory/units/coverage.ts`: replace `"the pendant recorded nothing this day"` with pendant-neutral `"nothing was recorded this day"`.
4. **Disable `"Hey Life"` wake words on computer calls:**
   - Respect `scripts/gates/heard-turns.test.ts` (keep voice-table SQL inside `apps/server/src/voice-server/`): expose `isComputer` (from `transcription_jobs.source_id LIKE 'computer:%'`) on `VoiceTurn` in `apps/server/src/voice-server/voice-turns.ts` and avoid queuing `computer:*` turns into `page.owner` in `voice-server-feed.ts:346-360`.
   - In `apps/server/src/host/watcher/hear-wake-words.ts`, skip turns with `isComputer === true` so saying `"Hey Life"` on a computer call never wakes Life, refuses, or links to pendant settings.
   - Dual-recorded call invariant (per owner ruling: *"No, for everyone — a call is a memory, not a command"*): `heard_turns` already hides the pendant turn once a `computer:*` recording covers the same span, so skipping `isComputer` suppresses wakes on computer calls; update `apps/server/src/host/watcher/call-heard-twice.test.ts` to assert that computer-call turns do NOT trigger `"Hey Life"` wakes.
5. **Pendant-neutral prompts & copy (following `.claude/rules/models-and-prompts.md`):**
   - Do NOT edit recorded prompt files in place, and leave `main-session.v41.md`, `memory-episodes.v13.md`, `memory-extract.v12.md`, and `memory-closeness.v1.md` untouched (ponytail ultra: the latter 3 never mention `"pendant"` and `main-session.v41.md` already scopes it to wake captures).
   - Bump only `prompts/memory-conversation-summary.v2.md` → `v3` and `prompts/memory-voice-naming.v5.md` → `v6` through the full versioned prompt flow (`prompts/versions.json`, callers, `bun scripts/gen/prompts-doc.ts` → `docs/prompts.md`, and stage fixtures / `model-stage-reruns.test.ts`). *(Tracked follow-up PR: requires live paid eval receipts via `prompt-versions.ts --run-cases`.)*
   - Update `apps/server/src/wire/settings/teach-voice-words.ts` to use pendant-neutral copy when teaching voice for calls / without a pendant.

**Verification (M1):**
- Focused `bun test` on `heartbeats`, `voice.test.ts`, `voice-cloud-gating.test.ts`, `integration-health`, `snapshot`, `setup-steps`, `hear-wake-words`, `call-heard-twice.test.ts`, plus repo gates `scripts/gates/heard-turns.test.ts`, `scripts/gates/model-stage-reruns.test.ts`, and `scripts/gates/prompts-doc.test.ts`.

---

### M2: Onboarding across iOS, Android, Mac & Windows (`D02`)

**Affected callers & changes:**
1. **iOS (`apps/ios/Kit/Sources/LifeOnboarding/SetupWalk.swift`, `apps/ios/Life/Onboarding/Day/`):**
   - `DayPendantPage`: keep 3 equal picks (`Omi`, `Limitless`, `No pendant`), lead copy `"It hears your day, so you never take notes. You can add one later."`. Picking `No pendant` sets `noPendant = true` and moves on immediately (no confirmation step).
   - `SetupWalk.standing(.pendant)` & `SetupWalk.standing(.voice)`: return `.absent` when `hasNoPendant == true` (so `VoicePage` / `HeyLifePage` are skipped and `DayFinale` shows no dim moment, no `"off"` count, and no `"Set this up"` for Pendant or Voice). When `Undecided` (`"Later"`), `Pendant` stays `.skipped` (dim on finale with `"Set this up"`), while `Voice` is `.absent` until paired.
   - `DayPhonePages.swift` (`PlacePage`): neutral copy — lit `"Life remembers where you've been."`, off `"Life doesn't know where you've been."`, partial `"Some places will be missing."` (remove `"Every conversation gets its spot on the map"` / `"Most pendant conversations..."`).
2. **Android (`apps/android/.../onboarding/`, `pendant/PendantStep.kt`, `location/LocationStep.kt`, `thread/NotificationsStep.kt`):**
   - Mirror iOS exactly: `NotificationsStep` uses `"Only when something needs you."` (cut pendant sync/battery).
   - `Place` (`LocationStep`) shown to everyone (not omitted when `recorder == null`) with the same neutral copy as iOS.
   - `PendantStep`: label `"No pendant"`, lead `"It hears your day, so you never take notes. You can add one later."`, tap moves on immediately (no `"Continue without a pendant"` confirmation step).
   - `SetupWalk.kt`: `Pendant` and `Voice` return `Standing.Absent` when `hasNoPendant == true` (`Voice` also `Absent` when `Undecided`).
3. **Mac & Windows setup (`apps/mac/Sources/LifeApp/SetupSteps/`, `apps/server/src/host/windows/setup/`):**
   - `LangsStep.swift` & `setup-steps.js` (`langs()`): neutral copy `"Turns calls, voice notes and recordings into text."` (no `"Your pendant's audio"`).
   - `VoiceStep` / `setup-voice.js`: only offered once a pendant is paired (absent otherwise).
   - Windows `setup-steps.js` (`done()`): cut `"Choose how Life transcribes recordings from your pendant"` prompt.

**Verification (M2):**
- Unit tests on `SetupWalk` (both Swift `Kit` via `mini` / CI and Kotlin `SetupWalkTest` if present) verifying all 3 states (`Paired`, `Undecided`, `None`): `None` yields `.absent` for `Pendant` + `Voice` and 0 off items on `DayFinale`; `Undecided` yields `.skipped` for `Pendant` and `.absent` for `Voice`.

---

### M3: Settings & top chrome — iOS & Android (`D03`)

**Affected callers & changes:**
1. **Shared 3-state helper** on iOS (`OnboardingStore` / `CaptureStore`) and Android (`PendantStore` / `Setup`): `paired` (`hasKnownPendant`), `none` (`!hasKnownPendant && hasNoPendant`), `undecided` (`!hasKnownPendant && !hasNoPendant`).
2. **Fix iOS pairing clear & Forget flow (both phones):**
   - Successful pendant pairing from Settings (or onboarding) clears `phone.noPendant = false` on both iOS and Android. Backing out leaves `None` unchanged.
   - Forgetting a pendant (`CaptureStore.forgetPendant()` on iOS; `forgetPendant()` on Android) clears `recording.lastKnown`, emits a fresh heartbeat immediately so the server exits `Paired`, and transitions to `Undecided` on the pairing page, which offers **Pair a pendant** and **I don't use one** (setting `noPendant = true`). Warn before forgetting if unuploaded recordings are still on the pendant.
   - Remove the negative `"No pendant"` switch from `PendantPage.swift`, `PendantMorePage.swift:34`, and Android `PendantPages.kt`.
3. **Main chrome (top bar & Duo rail):**
   - **iOS (`PhoneControls.swift`):** `Paired` → status dot; `Undecided` → button with label `"Pair a pendant"` opening pairing; `None` → hidden (Settings keeps its place, Duo rail closes gap).
   - **Android (`PageFrame.kt`):** exact parity with iOS (`PhoneActions` hides Pendant button when `None`; shows `"Pair a pendant"` when `Undecided`).
4. **Settings Home & shared `Speech to text` page (iOS + Android):**
   - **Settings Home:** `Paired` / `Undecided` unchanged. `None` → iOS shows `Phone` and `Computer` centered with one quiet **Add a pendant** row beneath; Android shows **Add a pendant** row below the devices. Tapping opens pairing. Searching `"pendant"` in `SettingsFind` when `None` returns only **Add a pendant**.
   - **`Speech to text` page (two doors):** accessible from **Computer** for everyone, and from **Pendant** when `Paired`. Holds Transcription on/off & engine, Custom words, and (when `Paired` or `voice.listensToCalls` is on) Speaker names & Voice recognition.
   - **Pendant-only stays behind `Paired`:** Hey Life, wake sensitivity, whose voice counts, pendant light, pendant alerts, Android sync, Replace.
5. **Close Settings leaks (iOS + Android):**
   - **Security:** when `None`, iOS tile reads `"Face, logins"` with key/face glyph (no waveform); Android hides `voice.heyLifeCheck` unless `Paired`.
   - **Interruptions → More:** hide `Pendant alerts` unless `Paired` (`NamedPlaceTiles.swift`, Android `SettingsMap.kt`).
   - **Android Phone → Permissions:** exclude `Nearby devices` from list and `"X of Y allowed"` total when `None`.
   - **Connection & Diagnostics:** rename `"Recordings"` / `"Pendant server"` → `"Voice service"` (always shown); show `"Pendant connection"` only when `Paired`.
   - **Composer errors:** ensure dictation failures say `"Couldn't turn that into text. Try again."` (never mention pendant/server).
   - **Calls turned on without a pendant:** when toggling `voice.listensToCalls` on with `None`, ensure transcription is ready and offer `"Teach Life your voice"` once (optional, via phone mic) as an **inline row/card on the Computer/Speech page** (never `.alert`/`.sheet`, respecting `scripts/gates/thread-covers.test.ts`).

**Verification (M3):**
- Unit tests on iOS `SettingsFilter` / `SettingsFind` / `SettingsAlert` and Android `SettingsMap` / `PhonePages` / `PendantReading` across `Paired`, `Undecided`, `None`.
- Visual check on iOS (light + dark, iPhone + Duo via `mini` simulator if needed) and Android compile check.

---

### M4: Accessories, Android service & Mac/Windows host UI (`D04`)

**Affected callers & changes:**
1. **iOS BLE & accessories:**
   - `CaptureStore.swift`: do not instantiate `CBCentralManager`, `DrainCoordinator`, or `FreezeWatch` on launch when `hasNoPendant && !hasKnownPendant` (even if Bluetooth was previously authorized). Guard `IncidentAlert.phoneStorageLow` so it never routes to Pendant when `None`.
   - `RecordingWidget.swift` & `RecordingControl.swift`: `Undecided` → `"Pair a pendant"`; `None` → `"No pendant"` opening the add page.
   - `LifeWatchApp.swift` & `RecordingComplication.swift`: when not `Paired`, Watch app starts at waiting cards / next event / agent work (hides Pendant header), complication shows Life's mark opening the app.
2. **Android BLE, manifest, shortcuts, tile, widgets & Wear OS:**
   - `AndroidManifest.xml`: set `android.hardware.bluetooth_le` to `android:required="false"`; if device lacks BLE, treat as `None`.
   - `SyncService.kt` & `SyncSwitch.kt`: decouple `onStartCommand` from `pendant.isSyncOn`, and pass **only the active job's Android 14+ FGS type** (`FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE` only when `pendant.isSyncOn && hasBluetooth`; `FOREGROUND_SERVICE_TYPE_LOCATION` alone when locating without a pendant — avoiding `SecurityException` when `Nearby devices` isn't granted). Foreground notification names the active job (`"Pendant sync is on"` or `"Remembering places"` — no foreground service for heartbeats/push). `forgetPendant()` stops the pendant job, clears `lastKnown`, sends a heartbeat, and stops `SyncService` if no job remains.
   - `Shortcuts.kt`: show `"Pendant status"` dynamic shortcut only when `Paired`.
   - `PendantTile.kt` & `PendantWidget.kt`: disable components via `PackageManager.setComponentEnabledSetting` when not `Paired` so they don't clutter pickers.
   - `WearMainActivity.kt` & `LifeComplicationService.kt`: mirror Apple Watch (hide `RecordingCard` when not `Paired`; complication shows Life's mark).
3. **Mac & Windows Host UI:**
   - `apps/server/src/host/status/source-nodes.ts` & `overview-headline.ts`: Overview map shows **Pendant** when `Paired`; **Calls** (`"Your computer calls, turned into text."`) when not `Paired` and `voice.listensToCalls` is on; **no node and no gap** when neither (respecting pinned `"voice"` branch counts in `scripts/gates/source-names.test.ts`).
   - `apps/mac/Sources/LifeApp/MenuBar.swift` & `apps/server/src/host/windows/tray.ts` + `tray.ps1`: add explicit visibility flags (`showTeachVoice`, `showExportRecordings`) to `TrayMenu` and `appAnswer` so Mac and Windows stay in lockstep: show `Pendant` row only when `Paired`; `Voice` row only when broken (`"Voice service stopped"`); `Teach Life your voice…` only when `Paired` or `voice.listensToCalls` is on; `Export recordings…` whenever recordings exist.

**Verification (M4):**
- Unit tests on `source-nodes.ts`, `overview-headline.ts`, `tray.ts`, Android `ShortcutsTest` / `SyncService` logic, and full `bun run check` (fast local checks + hosted CI on PR).

## Risks & rollout notes

- **No stored-data migration needed:** `phone.noPendant` already exists in `settings.json`; `"voice"` source id stays `"voice"` (only display label changes to `"Recordings"`).
- **Heavy builds rule:** Never run `xcodebuild` / Swift / Gradle heavy builds on this MacBook; use `bun test` / `bun run typecheck` locally and Mac mini (`mini` skill) / hosted CI for native builds.
- **Parallel fan-out safety:** M1 (server + voice-server + prompts) lands first (or on base branch), then M2/M3/M4 can fan out cleanly in isolated worktrees by platform (`iOS`, `Android`, `Mac/Windows host`) with zero file overlap.
