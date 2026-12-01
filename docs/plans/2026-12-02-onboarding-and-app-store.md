# Onboarding completion and App Store readiness (2 Dec 2026)

Plan for developers: fix the broken onboarding paths on Mac and Windows, move messaging sign-in from the iPhone onto the host, turn on Life's missing capabilities by default or through clean doors, and clear every App Store submission blocker for `com.ericedouard.life`.

Builds on [packaging spec](2026-11-28-packaging/spec.md), [packaging tracker](2026-11-28-packaging/tracker.md), and the open issues `#1582`, `#1676`, `#1679`, `#1684`, `#1695`, `#1715`, and `#1747`.

## Why this plan exists

Walking the shipped onboarding code end to end surfaced four classes of gap:

1. Users cannot finish host setup today. Mac Step 5 (`SourcesStep`) never advances, Windows Steps 3 (`ai`) and 5 (`sources`) never advance, Mac Step 4 blocks local-speech Macs without an ElevenLabs key, WhatsApp has no onboarding path on either device, and the owner's email is lost across Quit & Reopen or page reload.
2. Core capabilities of Life stay off after a fresh install. `init` leaves `sources: []`, so `told-life` (and therefore `tell_life` in MCP) and `agent` are off. Connecting Google asks for `gmail,calendar,tasks` scopes yet only turns on `gmail` — leaving `appointmentsCalendar`, `pastCalendar`, and `todoList` unset. Enabling `photos` never turns on `describePhotos`, allowing Apple Health on iPhone never turns on `apple-health` on the host, and `budget.monthlyUsd` is never set.
3. Messaging sign-in lives on the wrong device. Running `WKWebView` cookie interception, `fetch`/`XMLHttpRequest` monkey-patching, and server-supplied `extractJs` inside the iOS app (`NetworkSignInCard.swift`) is both unnecessary complexity (forcing phone-number codes instead of QR scans for WhatsApp and Telegram) and a direct App Store Review rejection risk (Guidelines 5.2.2 and 2.5.2).
4. The iOS binary misses automated and human App Store requirements. `PrivacyInfo.xcprivacy` is absent despite using all four Required Reason API categories, `kern.boottime` is uploaded automatically in launch telemetry, `ITSAppUsesNonExemptEncryption` is unset, `UIBackgroundModes` includes `audio`, unused Photos strings remain in `Info.plist`, HealthKit-to-LLM forwarding is undisclosed in the permission prompt, and an unpaired install stops at a dead-end QR screen with no reviewer path.

## Architecture decisions

- **Host owns all source and messaging connections.** Every data source (Apple, Google, messaging bridges, history exports) connects in the host setup window (Mac Swift app; Windows local setup page). Phone onboarding shrinks to **Permissions → Pendant → Getting to know you**.
- **No messaging credentials cross the phone-to-host boundary.** `sign_in_to_network` leaves the MCP connector, closing the risk listed in `SECURITY.md` (a paired assistant steered into signing in a signed-out bridge). On macOS (notarized DMG outside the Mac App Store), cookie-based bridge sign-ins run in an AppKit `WKWebView` sheet inside `Life.app` over loopback. Re-signing in after an expired session happens from a **Sign back in** row in the Mac menu bar (with the phone's fix card pointing to the Mac, matching the Mac-permission pattern).
- **Smart defaults over extra screens.** Setup keeps its short step count. Capabilities that every install expects (`told-life`, `agent`, `describePhotos` when Photos is ticked, `apple-health` when allowed on the phone, `appointmentsCalendar` when Google connects, a default `budget.monthlyUsd` on OpenRouter) turn on automatically instead of adding wizard pages.
- **Secondary settings live behind Ask Life and a minimal host door.** Personal add-ons, `pastCalendar`, to-do backend switching, `voiceNaming`, `desk.handOut`, and backup/export doors (`#1679`) do not bloat first-run onboarding; they become `change_setting` options or compact Mac menu bar items.
- **Mac App Store stays out of scope.** `Life.app` stays a Developer ID signed, notarized DMG with Sparkle updates (`docs/releasing.md`). App Store approval targets `com.ericedouard.life` (iOS + watchOS).

## Bundles

Six PR bundles, ordered by dependency and shared-file ownership. Strict paths (`apps/server/src/host/http/`, `apps/server/src/sources/`, `apps/server/src/desk/`, `SECURITY.md`) keep full plan review and confirming rounds; the rest run fast mode.

| Bundle | Scope | Tier | Needs | Shared files owned |
|---|---|---|---|---|
| **O1. Host setup fixes and smart defaults** | Unblock Mac/Windows steps, optional ElevenLabs on local Macs, `init` + Google/Photos/Health/budget defaults, drop retired Git/GitHub, reopen setup, persist email/phone | Strict (`host/`, `sources/`) | – | `apps/server/src/host/cli.ts`, `integrations.ts`, `voice.ts`, `apps/voice/apps/server/src/config.ts`, `apps/mac/` |
| **O2. Move messaging sign-in to host** | Add Messaging step + menu bar **Sign back in** on Mac; delete `SignInWebView`, `NetworkSignIn`, phone `appsBox`, and MCP `sign_in_to_network` | Strict (`host/http/`, `sources/`, iOS) | O1 | `apps/mac/Sources/LifeApp/Setup*.swift`, `apps/server/src/host/network-sign-in.ts`, `apps/server/src/host/http/mcp-network-sign-in.ts`, `apps/voice/apps/ios/Life/` |
| **O3. History imports in host setup** | Drop dead `claude`/`chatgpt` checkboxes; add export drop zone / picker (WhatsApp `.txt`, Instagram, ChatGPT, Claude) on Mac and Windows setup | Fast | O1 | `apps/mac/Sources/LifeApp/SetupSteps.swift`, `apps/server/src/host/windows/setup/setup.js` |
| **O4. iOS App Store compliance** | `PrivacyInfo.xcprivacy` across all targets, drop `bootedAt` upload, export compliance, remove `audio` background mode and unused Photos keys, HealthKit/AI consent copy, Focus check, App Review demo host + video | Fast (iOS) | O2 | `apps/voice/apps/ios/project.yml`, `Info.plist`, `LifeApp.swift`, `Onboarding.swift` |
| **O5. Post-onboarding doors and pendant check** | Expose personal add-ons, `pastCalendar`, `todoList` switcher, `voiceNaming`, `desk.handOut`, `webSearch`, export/restore, backup-key re-show (`#1679`, `#1684`), Mac Automation/Contacts/Calendar prompts, pendant first-sentence transcription (`#1676`) | Strict (`host/http/`, `core/settings.ts`) | O1 | `apps/server/src/core/settings.ts`, `apps/mac/Sources/LifeApp/MenuBar.swift` |
| **O6. Windows reachability and full rehearsal** | Wire Windows phone pairing through `#1747` web relay (no raw tunnel URL), Windows voice backfill cap (`#1715`), fresh Mac + real Windows 11 (`#1695`) + TestFlight + App Store rehearsal (`#1582`) | Release / rehearsal | O1–O5, `#1747` | `apps/server/src/host/windows/setup-server.ts` |

---

### Bundle O1. Host setup fixes and smart defaults

1. **Fix step transitions on both hosts.**
   - Mac (`apps/mac/Sources/LifeApp/SetupSteps.swift`, `SetupWindow.swift`): when `sourcesAnswer` is **Skip for now**, **Continue**, or **Continue, fix N later**, tapping the button advances to `far`; only **Connect N** runs `connect()`.
   - Windows (`apps/server/src/host/windows/setup/setup.js`): add `case "ai": go(1); return;` in `answered()`, and make `case "sources"` advance when no un-connected sources are ticked.
2. **Make ElevenLabs optional on local-speech Macs and pendant-free installs.**
   - Voice server (`apps/voice/apps/server/src/config.ts`, `elevenlabs.ts`, `live-words.ts`): make `ELEVENLABS_API_KEY` optional; refuse only Scribe batch/realtime requests with a clear error when unset.
   - Host (`apps/server/src/host/voice.ts`): allow starting voice with no ElevenLabs key when `languageMode === "local"`.
   - Mac `LangsStep` (`SetupSteps.swift`): when `languageMode === "local"`, enable **Continue** with no ElevenLabs prompt; also allow skipping voice setup if the user has no pendant, and replace the fixed 7-pill `HStack` with a wrapping list sourced from the server (`#1684`) plus an **Other** option that routes to ElevenLabs.
3. **Persist identity across restarts and collect phone number.**
   - Read the owner's email and phone from `truth/people.yaml` in `life app` (`apps/server/src/host/app-answer.ts`) so Quit & Reopen (after Full Disk Access) or page reload never empties `email`.
   - Add an optional **Phone** field in `YouStep` (Mac and Windows) passed to `init --phone` for iMessage, WhatsApp, and call self-attribution.
4. **Turn on core capabilities by default.**
   - `init` (`apps/server/src/host/cli.ts`): start `sources` with `["told-life", "agent"]` so `tell_life` in MCP and completed agent records work on day one.
   - **Connect Google** (`SetupWindow.swift`, `setup.js`): after sign-in succeeds, also set `appointmentsCalendar` to `{ account, calendar: "primary" }` when unset, and allow connecting more than one Google account from the Google row (**Add another account**). (Google Tasks `todoList` opt-in stays deferred to O5 so `GOOGLE_TERMS.privacy` only discloses scopes explicitly chosen.)
   - **Photos** (`SetupWindow.swift`): ticking `photos` sets `describePhotos: { from: today }` so the local describer promised by the privacy line actually runs.
   - **Apple Health**: remove `apple-health` from host Step 5; auto-add `"apple-health"` to `settings.sources` once when the host receives its first Apple Health upload from a paired phone (gated on `!hasAppleHealthCopy()` so later opt-out is respected).
   - **Spend cap**: when OpenRouter or Both is picked in Step 3, default `budget.monthlyUsd` to `20` (matching the OpenRouter key cap already disclosed in Step 3).
5. **Clean up stale rows and navigation traps.**
   - Mark retired `git` and `github` (`apps/server/src/memory/sources.ts`) with `retired: true` so `integrationsNow()` never offers them in new-install setup while preserving already-enabled installs.
   - Add a quiet **Skip for now** link on `BackupStep` (Mac and Windows) even when cloud folders are detected.
   - Add **Set up Life…** to the Mac menu bar (`MenuBar.swift`) so the owner can reopen setup at Sources rather than only Step 8 (**Open Life on your phone**).
   - Guard `FarStep` when zero sources are enabled (show a clean **Continue** instead of an infinite spinner, and move the "Life's pick" flag onto the server's `HowFarBackChoice` per `#1684`).
   - Update `PhoneStep` and iPhone onboarding copy (`Onboarding.swift`, `RootView.swift`, `PairingCard.swift`) to avoid hardcoding "Mac" when paired to Windows.

**Proof:** Bun tests for Windows setup flow/step transitions (`runFlowSteps`, `stepAnswerOf`, `sourcesAnswerOf`, phone validation), `init` default sources & budget, `watch.ts` Apple Health auto-enable & opt-out, retired sources, and voice server local transcription without `ELEVENLABS_API_KEY` (including Thai-scored turns and dictation); `swift build` for `apps/mac` and `LifeConnectorTests` for iOS. (Extracting a `LifeAppCore` SwiftPM test target for Mac `Setup` state is tracked as follow-up debt.)

---

### Bundle O2. Move messaging sign-in from iPhone to host

1. **Add a local-only host sign-in endpoint and Mac Messaging step.**
   - Reuse `apps/server/src/host/network-sign-in.ts` behind the local-key host HTTP server on loopback only (never `/mcp`).
   - Add a **Messaging** step to `SetupWindow.swift` / `SetupSteps.swift` (between Sources and How far back) listing `group == "messaging"` integrations:
     - **WhatsApp:** ticking enables `whatsapp` (Mac app reader under Full Disk Access, fixing the current onboarding dead-end) and offers optional bridge QR pairing so Life can send approved WhatsApp drafts.
     - **Telegram:** prompts for `my.telegram.org` `api_id`/`api_hash` if missing, then shows the bridge's scannable QR code (plus phone fallback).
     - **LINE:** form + PIN display-and-wait.
     - **Instagram, Messenger, LinkedIn:** AppKit `WKWebView` sheet inside `Life.app` (non-persistent `WKWebsiteDataStore`, same cookie/header capture moved out of iOS).
   - Add a **Sign back in** action on broken/signed-out messaging rows in `MenuBar.swift` that opens the same sheet directly on the Mac.
2. **Delete phone-side bridge sign-in and MCP tool.**
   - Remove `sign_in_to_network` from `apps/server/src/host/http/mcp.ts`, delete `apps/server/src/host/http/mcp-network-sign-in.ts` and its MCP test, and update `SECURITY.md` and `.claude/rules/acts-and-sends.md`.
   - Switch messaging fix cards (`apps/server/src/memory/fix-checks.ts`) from `signsIn` to an informational/Mac-action card (cleared automatically once the bridge reconnects on the Mac).
   - Delete from iOS and `LifeKit`: `Life/Life/NetworkSignInCard.swift`, `Life/DesignSystem/CredentialField.swift`, `Kit/Sources/LifeConnector/Models/NetworkSignIn.swift`, `OutsideThread.Case.networkSignIn` / `.networkPage`, `OnboardingStep.messaging`, and `OnboardingView`'s `appsBox`.
   - Keep `Marks.xcassets` channel icons for inbox/draft display only (or review in O4 if App Review flags brand marks).

**Proof:** Live Mac rehearsal signing in WhatsApp (reader + QR), LINE, and one cookie-based bridge from `SetupWindow` and from `MenuBar`; iOS E2E flows (`bun run e2e:phone`) passing with messaging removed; `bun run check` and `scripts/what-leaves.test.ts` green; grep confirms zero `WKWebView`, `httpCookieStore`, `extractJs`, or `sign_in_to_network` references remain in `apps/voice/apps/ios/`.

---

### Bundle O3. History imports in host setup

1. **Hide unimported export sources from the Step 5 checkbox list.** `claude` and `chatgpt` (`sources.ts`) should only appear as active source rows once an export copy exists, not as broken checkboxes before import.
2. **Add an import drop zone and file picker to Step 5 (or a collapsible section under Sources) on both Mac and Windows.**
   - Accepts dropped files/folders or picker selections for WhatsApp `.txt`, Instagram, ChatGPT, and Claude exports, calling `life import <path>` (allowlisted in Windows `setup-server.ts` `isSetupCommand`).
   - Shows the imported count immediately (`"14,200 messages kept"`) and feeds those holdings into Step 6's cost/time estimate.
   - Surfaces wrong-file instructions and unknown-format paused-import lines directly in the row, matching `spec.md` section 6H.

**Proof:** Drop/pick one fixture export of each format (WhatsApp `.txt`, Instagram, ChatGPT, Claude) on Mac and Windows setup; verify Step 6 includes their counts and estimates.

---

### Bundle O4. iOS App Store compliance and submission prep

1. **Add `PrivacyInfo.xcprivacy` to every iOS/watchOS target** (`Life`, `LifeWidgets`, `LifeNotificationService`, `LifeNotificationContent`, `LifeWatch`, `LifeWatchWidgets`) in `apps/voice/apps/ios/project.yml`:
   - `NSPrivacyAccessedAPICategoryUserDefaults`: `CA92.1` and `1C8F.1` (App Group).
   - `NSPrivacyAccessedAPICategorySystemBootTime`: `35F9.1`.
   - `NSPrivacyAccessedAPICategoryDiskSpace`: `E174.1`.
   - `NSPrivacyAccessedAPICategoryFileTimestamp`: `C617.1`.
   - Verify whether `IrohLib` (`iroh-ffi`) embeds its own privacy manifest; if not, audit its API usage.
2. **Stop auto-uploading `kern.boottime`.** Remove `sysctlbyname("kern.boottime", ...)` and `"bootedAt"` from `appEvent("app.launch", ...)` in `apps/voice/apps/ios/Life/LifeApp.swift:169-181`.
3. **Declare export compliance.** Set `ITSAppUsesNonExemptEncryption` in `Life/Info.plist` (verify `IrohLib`'s QUIC/TLS usage qualifies for standard encryption exemption, or file the Apple export compliance declaration once).
4. **Tighten background modes and unused privacy strings.**
   - Remove `audio` from `UIBackgroundModes` in `project.yml:133` and `Life/Info.plist:53` (keep `bluetooth-central`, `processing`, `remote-notification`).
   - Remove unused `NSPhotoLibraryUsageDescription`, `NSPhotoLibraryAddUsageDescription`, and `PHPhotoLibraryPreventAutomaticLimitedAccessAlert` from `project.yml` and `Info.plist` until photo access/QR-saving is implemented in iOS.
   - Verify `INFocusStatusCenter` on a TestFlight build (either confirm `isFocused` works without `ITMS-90894`, or remove the Focus prompt until verified).
5. **Align HealthKit and third-party AI disclosures (Guidelines 5.1.2(i) and 5.1.3).**
   - Update `INFOPLIST_KEY_NSHealthShareUsageDescription` and `PhoneAccess.health.why` to state explicitly that sleep and workout summaries go to the owner's computer and the AI provider they chose.
   - Add a visible **Privacy Policy** link (`https://hostedbyme.app/privacy`) in iPhone Settings / Pairing and ensure App Store Connect Privacy Nutrition Labels declare `life-push.fly.dev` (push token / Device ID) and optional ElevenLabs audio.
   - Audit all iOS strings and App Store metadata to confirm no mention of Windows or Android and no external purchase links for OpenRouter/ElevenLabs/Claude credits.
6. **Build the App Review test path (Guidelines 2.1 and 4.2).**
   - Stand up a publicly reachable sandbox/demo Life host (with synthetic fixture data — never personal data) and generate a reusable reviewer pairing link for App Review Notes (pasted via `PairLinkPaste`).
   - Record a short (~60 s) demo video showing Mac setup QR pairing, Omi Bluetooth pendant capture, and Apple Watch control for App Review Notes.

**Proof:** `bun scripts/testflight.ts` uploads cleanly with zero `ITMS-91053` or export-compliance warnings; reviewer path tested end to end from a clean install by pasting the demo link on a cellular network.

---

### Bundle O5. Post-onboarding doors and pendant check (`#1679`, `#1676`, `#1684`)

1. **Expand `change_setting` (Ask Life, owner words as `said`) and Mac menu bar doors** so every remaining capability is reachable without editing `settings.json`:
   - Personal add-ons (`personal`: `aboutMe`, `relationships`, `personas`, `relationshipReads`, `histories`).
   - Outputs: `pastCalendar` (Google or Apple EventKit), `todoList` switcher (Google Tasks vs Apple Reminders + `remctl` install), `appointmentsCalendar`, `voiceNaming`, `voiceGuessesShown`, `desk.handOut`, `reposFolder`, and `memoryLanguage`.
   - Web search provider key (`webSearch`) for DeepSeek/`pi` users (prompted or offered when an agent needs web search and no key is set).
   - Backup recovery key re-show (behind Touch ID / local auth if closed before **I saved it**, `#1684`) and full Life **Export / Restore** doors (`#1679`).
2. **Contextual Mac permissions beyond Full Disk Access.** Trigger `LifeEventKit` prompts (Contacts, Calendars, Reminders) and explain **Automation → Messages** when the user enables iMessage sending or Apple Calendar/Reminders.
3. **Pendant first transcribed sentence (`#1676`).** Surface the newest live voice turn on the `voice` integration and render the quote box in iPhone onboarding once the pendant hears its first sentence.

**Proof:** Tests for each new `change_setting` key (refused without `said` or on agent token); live check of backup key re-show, export/restore, and pendant first-sentence quote box.

---

### Bundle O6. Windows reachability and full rehearsal (`#1747`, `#1695`, `#1582`)

1. **Replace the Windows manual tunnel-URL prompt.** Once `#1747` (web relay) lands, `setup-server.ts` reports the relay-backed reachability so Windows Step 8 shows the scannable QR code directly with no manual HTTPS URL entry.
2. **Enforce Windows voice-note backfill cost cap (`#1715`).**
3. **Full rehearsals before shipping to pilots and App Store:**
   - Fresh macOS user account: download notarized DMG → setup window (all steps including Messaging and History import) → TestFlight/App Store install → QR pair → pendant → first night.
   - Real Windows 11 PC (`#1695`): Velopack install → local setup page → Google + WhatsApp `.txt` import → phone pair → update check.
   - Fresh agent security audit (`README.md` "Security and privacy") recorded with the release.

---

## Debt plan

- **Tier:** Hard (touches strict paths `host/http/`, `sources/`, `core/settings.ts`, `SECURITY.md`, and deletes a connector tool).
- **Inventory:** `apps/mac/Sources/LifeApp/SetupWindow.swift`, `SetupSteps.swift`, `MenuBar.swift`; `apps/server/src/host/windows/setup/setup.js`, `setup-server.ts`; `apps/server/src/host/cli.ts`, `integrations.ts`, `voice.ts`, `connect-google.ts`, `network-sign-in.ts`, `http/mcp-network-sign-in.ts`; `apps/server/src/memory/sources.ts`, `fix-checks.ts`; `apps/voice/apps/server/src/config.ts`; `apps/voice/apps/ios/project.yml`, `Life/LifeApp.swift`, `Life/Life/NetworkSignInCard.swift`, `Life/Onboarding/OnboardingView.swift`, `Kit/Sources/LifeConnector/Onboarding.swift`.
- **Deletes:** `sign_in_to_network` MCP tool and tests; `NetworkSignInCard.swift`, `CredentialField.swift`, `NetworkSignIn.swift`, phone `appsBox` and `OnboardingStep.messaging`; `git`/`github` integration terms; `apple-health` from host Step 5; unused Photos `Info.plist` keys; `audio` background mode; `bootedAt` launch telemetry.
- **Net shape:** Deletes more mobile and connector complexity than it adds on the Mac host; enforces one place to connect sources (the host) and one set of smart defaults in `init`.

## Confirmed decisions (2 Dec 2026)

1. **Pilots vs public App Store timing:** Ship **O1 + O2 + O4a** (`PrivacyInfo.xcprivacy`, drop `bootedAt`, export compliance, drop `audio` background mode and unused Photos keys, HealthKit/AI consent copy) first for the pilots on Internal TestFlight, then finish **O4b** (App Review demo host and hardware video) for public App Store submission.
2. **Apple Health and cloud LLM:** Keep Apple Health included in cloud LLM prompts with explicit opt-in consent in the iOS Health prompt and onboarding copy.

Next: build **O1** in branch `onboarding-o1`.
