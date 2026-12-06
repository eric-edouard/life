# Pilot Go-Live Master Checklist (6 Dec 2026)

Master tracker for shipping Life to the first two pilot users (dedicated Mac mini hosts + iPhones on Internal TestFlight), tracked on GitHub at `#2370` and consolidating the packaging plan ([2026-11-28-packaging/tracker.md](2026-11-28-packaging/tracker.md)), onboarding & App Store plan ([2026-12-02-onboarding-and-app-store.md](2026-12-02-onboarding-and-app-store.md)), web relay plan ([2026-11-30-hostedbyme-relay.md](2026-11-30-hostedbyme-relay.md)), and a live codebase + infrastructure sweep on 6 Dec 2026.

Update checkboxes here as each item lands. Nothing personal (names, emails, handles, locations) goes in this file.

## Snapshot (6 Dec 2026)

- **Foundation & infra:** 12/12 packaging bundles merged, onboarding O1 (`#1933`) + O2 (`#1946`) + `#1993` merged, push relay (`life-push.fly.dev`) live, `hostedbyme.app` + `/privacy` live, all 7 GitHub Actions release secrets configured, App Store Connect record `com.ericedouard.life` created.
- **Blocking Day-1 pilot go-live:**
  1. iOS TestFlight/App Store compliance bundle **O4a** (`#1952`, P1) — `PrivacyInfo.xcprivacy` missing across all 6 targets, `kern.boottime` still uploaded, `ITSAppUsesNonExemptEncryption` unset, `audio` background mode and unused Photos keys still present, HealthKit AI disclosure & Privacy Policy link missing.
  2. Pilot-facing setup/pairing bugs (`#1949` WhatsApp cancelled bridge link, `#1685` pairing flow recovery, `#1944` multi-device pendant pairing if pendants are used) + merging in-flight desk/send safety PRs (`#2364`, `#2366`, `#2367`).
  3. First-ever signed/notarized GitHub Release (`v0.1.0`) + fresh-agent security audit (`docs/releasing.md`).
  4. App Store Connect Internal TestFlight group, pilot user invites, and first `bun scripts/testflight.ts` upload (currently 0 groups, 0 builds).
  5. Clean-install end-to-end rehearsal on a fresh macOS user account + clean iPhone.
- **Not blocking Day-1 Mac mini + iPhone pilots** (can follow right after): Web Relay (`#1747`, only needed for remote Claude.ai/ChatGPT web connectors or Windows QR — iPhone ↔ Mac works over iroh without it), O3 (`#1953`), O5 (`#1954`), O4b (`#1955` public App Store review), O6 (`#1956` Windows).

---

## 0. Already Done & Verified Live (6 Dec 2026)

- [x] **Packaging core bundles (12/12)** — D (`#1594`), D2 (`#1614`), R (`#1646`, `#1649`), A1 (`#1613`), A2 (`#1633`, `#1639`), G (`#1640`), H (`#1644`), T (`#1637`), M (`#1682`), I (`#1692`), I2 (`#1697`), W (`#1705`, `#1709`), iOS bundle ID → `com.ericedouard.life` (`#1652`).
- [x] **Onboarding O1 (`#1933`)** — Host setup step transitions fixed, local-speech Macs work without ElevenLabs key, `init` enables `told-life` + `agent` + default `$20/mo` OpenRouter cap + Google primary calendar, Photos enables local describer, Apple Health auto-enables on first phone upload.
- [x] **Onboarding O2 (`#1946`) & `#1993`** — Messaging bridge sign-in moved to Mac host (`SetupWindow.swift`, `NetworkSignIn.swift`); `WKWebView` cookie interception and MCP `sign_in_to_network` deleted from iOS and server; single-stage iOS onboarding live.
- [x] **Push relay live** — `https://life-push.fly.dev/health` verified `200 ok` (Fly `sin`, ids-only).
- [x] **Consent & privacy site live** — `https://hostedbyme.app` (`200`) and `https://hostedbyme.app/privacy/` (`200`) live on GitHub Pages.
- [x] **Google OAuth client configured** — Project `life-oauth-261128` consent screen published (In production, unverified — works up to 100 users with Google's *Advanced → Go to hostedbyme.app* click-through); Desktop client stored in 1Password and GitHub secret `LIFE_GOOGLE_CLIENT_JSON`.
- [x] **GitHub Actions release secrets set** — All 7 secrets present on `eric-edouard/life`: `ASC_ISSUER_ID`, `ASC_KEY_ID`, `ASC_KEY_P8`, `DEVELOPER_ID_P12_BASE64`, `DEVELOPER_ID_P12_PASSWORD`, `LIFE_GOOGLE_CLIENT_JSON`, `SPARKLE_ED_PRIVATE_KEY`.
- [x] **App Store Connect app record created** — `Life: Your Memory` (`com.ericedouard.life`, App ID `6840245695`).
- [x] **Desk runtime decision settled** — Keep Life's built-in runtimes (`docs/plans/2026-12-05-t3-as-desk-engine.md`); T3 stays owner-only opt-in (`desk.t3Seat` / `desk.asksAnsweredBy` off for pilots).

---

## 1. Code & Compliance Blockers (Before Cutting `v0.1.0`)

### 1.1 iOS TestFlight / App Store Compliance — O4a (`#1952`, P1)
Confirmed 2 Dec 2026 as required before pilot Internal TestFlight; verified still missing on `main` (6 Dec):
- [ ] Add `PrivacyInfo.xcprivacy` to all 6 iOS/watchOS targets in `apps/voice/apps/ios/project.yml` (`Life`, `LifeWidgets`, `LifeNotificationService`, `LifeNotificationContent`, `LifeWatch`, `LifeWatchWidgets`) declaring `UserDefaults` (`CA92.1`, `1C8F.1`), `SystemBootTime` (`35F9.1`), `DiskSpace` (`E174.1`), `FileTimestamp` (`C617.1`), and audit `IrohLib`.
- [ ] Remove `sysctlbyname("kern.boottime", ...)` and `"bootedAt"` telemetry from `apps/voice/apps/ios/Life/LifeApp.swift`.
- [ ] Set `ITSAppUsesNonExemptEncryption` in `apps/voice/apps/ios/Life/Info.plist` / `project.yml`.
- [ ] Remove `audio` from `UIBackgroundModes` in `project.yml` (keep `bluetooth-central`, `processing`, `remote-notification`).
- [ ] Remove unused `NSPhotoLibraryUsageDescription` / `NSPhotoLibraryAddUsageDescription` keys from `project.yml` / `Info.plist`.
- [ ] Update `INFOPLIST_KEY_NSHealthShareUsageDescription` and `PhoneAccess.health.why` to explicitly disclose that sleep/workout summaries go to the user's computer and chosen AI provider.
- [ ] Add visible **Privacy Policy** link (`https://hostedbyme.app/privacy`) in iOS Settings / Pairing and verify no Windows/Android mentions or external credit purchase links appear in iOS strings.
- [ ] Verify `INFocusStatusCenter` builds and uploads cleanly without `ITMS-90894` (or gate/remove until verified).

### 1.2 Pilot-Critical Bugs & Plugin-Isolation Gaps (6 Dec Full Audit)

Every source/integration must work cleanly on its own (e.g. `gog` Gmail/Calendar/Tasks without Apple Mail/Reminders, WhatsApp without iMessage or send bridge, text-only without pendant/voice, OpenRouter-only without Claude). Verified gaps on `main`:

**Mac Setup & Host Onboarding (`apps/mac/`, `apps/server/src/host/`):**
- [ ] **[Blocker] Step 5 Sources dead end (`SetupWindow.swift:654-657, 672-680`):** `sourcesAnswer` returns `nil` (hides Continue) whenever any enabled source is `.connecting` ("nothing yet" on a fresh Mac mini) or `.waitingOnUser` (FDA skipped or unimported `claude`/`chatgpt` export), and enabled sources cannot be unticked.
- [ ] **[Blocker] Step 5 Google dead end (`SetupWindow.swift:196, 372, 705-715`, `SetupSteps.swift:211`, `SetupParts.swift:505`):** Blank or `@icloud.com` email from Step 2 locks out `.you` after `init`, shows no email input on Step 5 before Google connects, and `SourceRow` hides `rowWhy` unless `state == .broken`.
- [ ] **[High] Step 7 "How far back" disables backfill (`integrations.ts:355-362, 449`, `backfill.ts:217-222`):** Freshly connected Gmail/WhatsApp has no archive yet and `holdingOf` caches `null` for 60 min → all 3 ranges show `$0 / ready tonight`, and picking "Read everything" writes `backfillFrom = today` (zero historical backfill ever runs).
- [ ] **[High] Step 6 WhatsApp cancelled QR (`#1949`):** Cancelling optional WhatsApp send-bridge QR leaves WhatsApp permanently `broken` (`network-sign-in.ts:292-296`, `bridge-check.ts:33-39`).
- [ ] **[High] Step 3 AI verification holes (`integrations.ts:139-140`, `llm.ts:600-633, 667-691`):** OpenRouter `credits === null` counts as `done: true`; "A first word with DeepSeek" only runs `HEAD https://openrouter.ai`; "Both" mode never checks Claude Code health; 60 s cache lags credit detection.
- [ ] **[High] Step 4 Voice / No-pendant coupling (`SetupSteps.swift:113-114`, `SetupWindow.swift:578-586`, `vectors.ts:24-35`):** 16 GB+ Macs have no "Skip / No pendant" option (starts 4 launchd jobs + forever-idle Pendant row in MenuBar); skipping voice disables `voice-embedder` and degrades search to keyword-only; `startVoice()` blocks up to 60 s with no spinner.
- [ ] **[High] Google Tasks (`todoList`) & CLI `connect-google` (`connect-google.ts:74`, `SetupWindow.swift:725-732`, `cli.ts:315-329`):** OAuth enforces `tasks` scope, yet setup never sets `todoList: { backend: "google", account }` (and CLI `connect-google` writes nothing to `settings.json`).

**Server Pipeline & Plugin Isolation (`apps/server/src/`):**
- [ ] **[Blocker] Historical backfill crashes on Gmail-only installs (`historical-zones.ts:199-209`):** Checks `s.kind === "mail"` (true for `gmail`) and unconditionally opens Apple Mail's `Envelope Index`, throwing when Apple Mail is off.
- [ ] **[High] Voice-off skips live reindexing (`watch.ts:314-360, 386-396`):** `readStaleness()` only runs inside `listen()`, so corrections, deletions, and `truth/` edits stay stale in search up to 24 h when `voice` is off.
- [ ] **[High] `writePersonPictures()` crashes hourly without FDA or with unstarted WhatsApp bridge (`person-pictures.ts:94-106`, `contacts.ts:303-329`, `whatsapp.ts:265-275`):** Unisolated per-source errors abort all avatar writes every hour.
- [ ] **[Medium] Cross-plugin leaks & gaps:** Short-circuit `readMailAccountsOrNone()` when `mail` is off (`sources/mail.ts:115-147`); avoid spurious Apple Contacts errors every 10 min (`snapshot.ts:65, 196-206`); guard `naming-day.ts` Screen Time read on `screen` being enabled; hide `web_search` on `pi` when no search key is set (`web-tools.ts:50-62`); support Gmail attachment bytes in `message-files.ts`.

**iOS Onboarding & Post-Pairing (`apps/voice/apps/ios/`):**
- [ ] **[Blocker] Pairing infinite spinner (`#1685`, `MacLinkURLProtocol.swift:296-306, 361-372`, `OnboardingFlowView.swift:512-518`):** `MacLinkDialer.prove()` has no overall timeout and `.pairing` hides Cancel.
- [ ] **[Blocker] Pendant step Bluetooth-denied dead end (`OnboardingFlowView.swift:668-695`, `Onboarding.swift:198-202`):** Denied Bluetooth ignores `"I don't have one"` and traps the user on `"Open Settings"`.
- [ ] **[High] Premature onboarding teardown (`OnboardingStore.swift:52-54`, `RootView.swift:69-71`):** Answering/skipping last permission unmounts `OnboardingFlowView` before `"You're all set"` and leaves `hasCompletedFlow == false`.
- [ ] **[High] TestFlight APNs entitlement (`project.yml:155`, `Life.entitlements:5-6`):** `aps-environment` is hardcoded to `development` instead of `production` for Release/TestFlight.
- [ ] **[High] Non-pendant UX (`RootView.swift:429-453`, `LiveSettingsBlock.swift:77, 149`):** Top-bar button is an unlabeled Pendant circle with Settings buried inside; Pendant controls and `"Server is not paired"` nag show even when user has no pendant.
- [ ] **[High] iroh pairing polish (`OnboardingFlowView.swift:309-326`, `MacLinkURLProtocol.swift:346-359`):** Pairing confirmation and Connection page show raw `127.0.0.1:46200`; re-pairing across relays fails until force-quit.
- [ ] **[High] Multi-device pendant pairing (`#1944`, `ConnectionMachine.swift:105-110`):** Ignores Omi vs Limitless pick and auto-connects to first BLE pendant seen *(required if pilots use pendants)*.

**In-Flight PRs & Triage:**
- [ ] Land in-flight desk & push safety PRs (`#2364` instant card push trigger, `#2366` desk send guards + Matrix resend after Undo, `#2367` instant desk tick triggers).
- [ ] Triage Gmail-first & health-alert edge cases before pilots: `#2138` (Gmail older mail gap / Send-As accounts), `#2269` (broken source alert lost in mail), `#1661` (duplicate mail if both Mail and Gmail enabled), `#2159`/`#2160` (LINE sign-back-in, if any pilot uses LINE).

---

## 2. Release Pipeline & Distribution

### 2.1 Mac Release (`Life.app` DMG + Sparkle `appcast.xml`)
- [ ] Run `.github/workflows/release.yml` via `workflow_dispatch` (dry run, e.g. `0.1.0-rc1`) to verify CI signing, ASC API key notarization, stapling, Sparkle `generate_appcast`, and bundled `LIFE_GOOGLE_CLIENT_JSON`, `gog`, `git`, `uv`, `restic`, bridges, and voice server.
- [ ] Run `bun run check` (including `scripts/what-leaves.test.ts` and `scrub`) on the release commit.
- [ ] Run the **fresh-agent security & privacy audit** (`README.md` "Security and privacy" / `docs/releasing.md`) on the exact release commit; confirm `"safe"` verdict and include it in the release notes.
- [ ] Tag and push `v0.1.0` → verify GitHub Release publishes `Life-0.1.0.dmg`, `Life-0.1.0.zip`, `appcast.xml`, and build provenance attestations (`gh attestation verify Life-0.1.0.dmg --repo eric-edouard/life`).

### 2.2 iOS Internal TestFlight (`com.ericedouard.life`)
- [ ] Create an **Internal TestFlight group** for `Life: Your Memory` (App ID `6840245695`) in App Store Connect (currently 0 groups; `scripts/testflight.ts` requires an internal group).
- [ ] Add both pilot users as App Store Connect users with minimal role (`CUSTOMER_SUPPORT`, scoped to `Life: Your Memory` only) and add them to the internal group.
- [ ] Run `bun scripts/testflight.ts --notes "Pilot v0.1.0"` and confirm upload processes with zero `ITMS-91053` or export-compliance warnings.
- [ ] Confirm both pilots receive and accept their TestFlight invitations.

---

## 3. Clean-Install Rehearsal (Fresh macOS Account + Clean iPhone)

Never skip before handing `v0.1.0` to pilots (replaces retired `#1582`):
- [ ] Create a fresh macOS user account on an Apple Silicon Mac (no dev tools, no Homebrew, no `~/.zshrc` secrets).
- [ ] Download `Life-0.1.0.dmg` from GitHub Releases, drag to `/Applications`, verify Gatekeeper opens cleanly without warnings.
- [ ] Walk all 9 Mac setup steps end-to-end:
  - [ ] Full Disk Access grant + Quit & Reopen preserves entered name/email/phone.
  - [ ] AI provider sign-in (Claude and/or OpenRouter) without Terminal; `$20/mo` default cap set for OpenRouter.
  - [ ] Speech languages: confirm local-speech Mac proceeds without requiring an ElevenLabs key.
  - [ ] Connect Google (`gog`): confirm unverified-app click-through works and enables Gmail + `appointmentsCalendar`.
  - [ ] Messaging: confirm WhatsApp reader works (and optional bridge QR connect/cancel works after `#1949`).
  - [ ] How far back: confirm cost/time estimate renders and selection sticks.
  - [ ] Backup: confirm encrypted backup setup (or clean skip) and recovery key display.
  - [ ] Phone QR code: confirm QR renders over iroh with no Tailscale/tunnel required.
- [ ] Install `Life` from TestFlight on a clean iPhone:
  - [ ] Scan Mac QR code and verify pairing succeeds on both Wi-Fi and cellular.
  - [ ] Walk iOS permissions (Notifications, Health, Bluetooth/Pendant if used) and Getting to Know You interview.
  - [ ] Send an Ask Life message and verify streaming reply + card interaction.
  - [ ] Verify a real push notification arrives via `life-push.fly.dev`.
- [ ] Let one full night run complete and inspect the morning output (episodes, matters, inbox/cards, no runaway spend).
- [ ] Verify Sparkle update check works against the published GitHub Release `appcast.xml`.

---

## 4. Pilot Mac mini Go-Live Runbook (Per Pilot)

Each pilot runs a dedicated Apple Silicon Mac mini as an always-on home server:
- [ ] **Hardware & power:** Confirm 16 GB RAM (or note 8 GB fallback limits for local transcription); disable sleep (`sudo pmset -a sleep 0 displaysleep 10 autorestart 1`).
- [ ] **Headless reboot caveat:** Note whether FileVault is enabled (FileVault pauses boot at the pre-boot unlock screen after power loss until unlocked locally or via `fdesetup authrestart`).
- [ ] **Local GUI access for setup:** Confirm monitor/keyboard or Screen Sharing for initial Full Disk Access grant and `Life.app` setup window.
- [ ] **Pilot credentials ready (owned by pilot, never shared with maintainer):**
  - [ ] Claude Pro/Max login and/or OpenRouter API key.
  - [ ] Optional ElevenLabs API key (only if transcribing languages not handled locally).
  - [ ] Google account(s) for Gmail/Calendar (`gog` — walk them through Google's unverified-app *Advanced → Go to hostedbyme.app* screen).
  - [ ] WhatsApp Mac app installed, opened, and linked to their phone (note WhatsApp's 14-day linked-device activity rule).
- [ ] **Optional remote support:** Agree on how to troubleshoot if needed (screen share call; Life never sends user data to the maintainer).
- [ ] **Day-1 & Day-2 check-in:** Confirm sources syncing (Gmail, WhatsApp, voice if pendant), iPhone connected over cellular, push notifications arriving, and first night's spend within budget.

---

## 5. Fast Follow-Ups (Post-Pilot Day 1 → Wider Beta & Public App Store)

- [ ] **O3 (`#1953`)** — History export drop zone & file picker in Mac/Windows setup (WhatsApp `.txt`, Instagram, ChatGPT, Claude).
- [ ] **O5 (`#1954`)** — Post-onboarding Ask Life / Mac menu bar doors (`todoList` switcher, `pastCalendar`, `voiceNaming`, personal add-ons, backup recovery key re-show, export/restore, Mac Contacts/Calendars/Automation prompts, pendant first-sentence quote box `#1676`).
- [ ] **Hostedbyme Web Relay (`#1747`: `#1743`, `#1744`, `#1745`, `#1746`)** — Automatic `<name>.hostedbyme.app` public HTTPS origin via iroh + App Attest; required for remote Claude.ai / ChatGPT web MCP connectors and Windows QR pairing.
- [ ] **Reliability & privacy P1s:**
  - [ ] `#1732` (P1) — Warn when voice stops reaching the Mac (never for an intentional pause).
  - [ ] `#1384` (P1) — Deleted means gone everywhere (purge every copy, keep only `deleted` mark).
  - [ ] `#1852` (P1) — Episode rereads across prompt versions (deleted episodes returning, trips splitting, empty replies).
- [ ] **Public App Store submission — O4b (`#1955`)** — Synthetic demo Life host + reusable reviewer pairing link + ~60 s hardware demo video + App Store Connect Privacy Nutrition Labels.
- [ ] **Windows pilots — O6 (`#1956`)** — Relay-backed Windows QR pairing, voice-note backfill cost cap (`#1715`), real Windows 11 rehearsal.
