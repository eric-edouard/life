# Pilot Go-Live Master Checklist (6 Dec 2026)

Master tracker for the Windows and macOS hosts paired with iPhones through TestFlight, tracked on GitHub at `#2370` and consolidating the packaging plan ([2026-11-28-packaging/tracker.md](2026-11-28-packaging/tracker.md)), onboarding & App Store plan ([2026-12-02-onboarding-and-app-store.md](2026-12-02-onboarding-and-app-store.md)), web relay plan ([2026-11-30-hostedbyme-relay.md](2026-11-30-hostedbyme-relay.md)), and a live codebase + infrastructure sweep on 6 Dec 2026.

Update checkboxes here as each item lands. Nothing personal (names, emails, handles, locations) goes in this file.

## Current host checks (18 Dec 2026)

Windows and macOS are first-class hosts. Record results for each installer and PC or Mac separately.
A CI run or a standalone model test cannot establish that the installed host works end to end.

- [ ] On a fresh standard Windows account, follow [Windows setup](../use/windows.md). Test the tray, browser setup,
      provider install, sign-in, cancellation, retry and continuing to pairing after a failed sign-in.
- [ ] On a fresh Mac account, follow [Mac setup](../use/install.md#on-your-mac) and check the permission prompts below.
- [ ] On each host, pair an iPhone over the encrypted phone link, restart the host and verify reconnection.
- [ ] On Windows, verify [offline transcription](../../plan/2026-12-18-windows-local-speech.md) and
      [a synthetic Ask Life turn](../../plan/2026-12-18-windows-t3-pilot.md) in the installed build when available.
- [ ] Verify manual Windows updates preserve setup. Check signing and the feed separately before public release.

## Historical snapshot (6 Dec 2026)

- **Foundation & infra:** 12/12 packaging bundles merged, onboarding O1 (`#1933`) + O2 (`#1946`) + `#1993` merged, push relay (`life-push.fly.dev`) live, `hostedbyme.app` + `/privacy` live, all 7 GitHub Actions release secrets configured, App Store Connect record `com.ericedouard.life` created.
- **Blocking Day-1 pilot go-live:**
  1. iOS TestFlight/App Store compliance bundle **O4a** (`#1952`, P1) — `PrivacyInfo.xcprivacy` missing across all 6 targets, `kern.boottime` still uploaded, `ITSAppUsesNonExemptEncryption` unset, `audio` background mode and unused Photos keys still present, HealthKit AI disclosure & Privacy Policy link missing.
  2. Pilot-facing setup/pairing bugs (`#1949` WhatsApp cancelled bridge link, `#1685` pairing flow recovery, `#1944` multi-device pendant pairing if pendants are used) + merging in-flight desk/send safety PRs (`#2364`, `#2366`, `#2367`).
  3. First-ever signed/notarized GitHub Release (`v0.1.0`) + fresh-agent security audit (`docs/releasing.md`).
  4. App Store Connect Internal TestFlight group, pilot user invites, and first `bun scripts/testflight.ts` upload (currently 0 groups, 0 builds).
  5. Clean-install end-to-end rehearsal on a fresh macOS user account + clean iPhone.
- **Not blocking Day-1 Mac mini + iPhone pilots** (can follow right after): Web Relay (`#1747`, only needed for remote Claude.ai/ChatGPT web connectors), O3 (`#1953`), O5 (`#1954`), O4b (`#1955` public App Store review).

---

## 0. Already Done & Verified Live (6 Dec 2026)

- [x] **Packaging core bundles (12/12)** — D (`#1594`), D2 (`#1614`), R (`#1646`, `#1649`), A1 (`#1613`), A2 (`#1633`, `#1639`), G (`#1640`), H (`#1644`), T (`#1637`), M (`#1682`), I (`#1692`), I2 (`#1697`), W (`#1705`, `#1709`), iOS bundle ID → `com.ericedouard.life` (`#1652`).
- [x] **Onboarding O1 (`#1933`)** — Host setup step transitions fixed, local-speech Macs work without ElevenLabs key, `init` enables `told-life` + `agent` + default `$20/mo` OpenRouter cap + Google primary calendar, Photos enables local describer, Apple Health auto-enables on first phone upload.
- [x] **Onboarding O2 (`#1946`) & `#1993`** — Messaging bridge setup and single-stage iOS onboarding live.
- [x] **Push relay live** — `https://life-push.fly.dev/health` verified `200 ok` (Fly `sin`, ids-only).
- [x] **Consent & privacy site live** — `https://hostedbyme.app` (`200`) and `https://hostedbyme.app/privacy/` (`200`) live on GitHub Pages.
- [x] **Google OAuth client configured** — Project `life-oauth-261128` consent screen published (In production, unverified — works up to 100 users with Google's *Advanced → Go to hostedbyme.app* click-through); Desktop client stored in 1Password and GitHub secret `LIFE_GOOGLE_CLIENT_JSON`.
- [x] **GitHub Actions release secrets set** — All 7 secrets present on `eric-edouard/life`: `ASC_ISSUER_ID`, `ASC_KEY_ID`, `ASC_KEY_P8`, `DEVELOPER_ID_P12_BASE64`, `DEVELOPER_ID_P12_PASSWORD`, `LIFE_GOOGLE_CLIENT_JSON`, `SPARKLE_ED_PRIVATE_KEY`.
- [x] **App Store Connect app record created** — `Life: Your Memory` (`com.ericedouard.life`, App ID `6840245695`).
- [x] **Desk runtime decision settled** — Keep Life's built-in runtimes (`docs/plans/2026-12-05-t3-as-desk-engine.md`); T3 stays owner-only opt-in (`desk.t3Seat` / `desk.asksAnsweredBy` off for pilots).

---

## 1. Code & Compliance Blockers (Before Cutting `v0.1.0`)

**Order (confirmed 6 Dec 2026):** Ship plugin-isolation & onboarding blockers (**P1 `#2381` → P2 `#2382` + P3 `#2383`**) **first**, then TestFlight compliance (**O4a `#1952`**).
Full golden-rule reviewed plan: [2026-12-06-plugin-isolation-and-onboarding.md](2026-12-06-plugin-isolation-and-onboarding.md).

### 1.1 Plugin-Isolation & Onboarding Blockers (First — 3 Batched PRs)

- [ ] **P1 (`#2381`, Strict) — Server plugin isolation & setup backend** *(closes `#1949`)*:
  - Gmail-only backfill crash (`historical-zones.ts:199-209`: `s.name === "mail"`).
  - One-place `connect-google` defaults in `cli.ts:315` (`gmail` + `appointmentsCalendar`; `todoList` gated on owner yes) + delete `setup.js:584` copy.
  - Voice-off live reindexing in `watch.ts:386-396` (`!listening() && readStaleness() !== null`).
  - Per-source carry-over in `person-pictures.ts:94-138` (never wipe saved avatars on transient error).
  - Apple Contacts snapshot guard (`snapshot.ts:65, 196-206`) & `naming-day.ts` Screen Time guard.
  - WhatsApp `never-linked` bridge not marked broken (`#1949`); `holdingOf` no 60-min `null` cache + omit `"Everything"` while `earliest` is unknown; OpenRouter `zero` vs `unknown` credits + cache bypass + `"Both"` mode Claude check in `integrations.ts`.
- [ ] **P2 (`#2382`, Default) — Mac setup dead-end fixes** *(needs P1; keeps `SetupWindow.swift` ≤ 1068 lines)*:
  - Step 5 Sources dead end (allow Continue on `.connecting`/`.waitingOnUser`, allow unticking unfinished sources, hide unimported `claude`/`chatgpt` rows).
  - Step 5 Google dead end (editable Google email input before first connect, always show `rowWhy`, drop duplicated `appointmentsCalendar` patch).
  - Step 4 Voice / No-pendant Skip on 16 GB+ Macs + loading spinner during `startVoice()`.
  - Reset `askedFullDiskAccess` on `.messaging` transition.
- [ ] **P3 (`#2383`, Default) — iOS onboarding dead ends & non-pendant UX** *(closes `#1685`, `#1944`; parallel with P1/P2; keeps `OnboardingFlowView.swift` ≤ 1090 lines)*:
  - Pairing timeout reusing `dialFor` + Cancel button during `.pairing`.
  - Pendant Bluetooth-denied dead end (`isNoPendantSelected` before `needsSettings`; `hasNone` before `bluetooth == .off`).
  - Premature onboarding teardown fix (`hasCompletedFlow`), `.half` Location polish, `"One thing"` pluralization.
  - Mask `127.0.0.1:46200` on iroh links, rebind `MacLinkDialer` endpoint on relay change, inline QR scan in `Settings -> Pair`.
  - Non-pendant top-bar Settings entry & hide Pendant controls / `"Server is not paired"` nag.
  - Multi-device pendant filter (`Omi` vs `Limitless Pendant`).
- [ ] **In-flight PRs & triage:** Land `#2364`, `#2366`, `#2367`; triage `#2138` (Gmail older mail gap / Send-As), `#2269` (broken source alert), `#1661` (duplicate Mail+Gmail), `#2159`/`#2160` (LINE).

### 1.2 iOS TestFlight / App Store Compliance — O4a (`#1952`, P1 — After P1–P3)
Confirmed 2 Dec 2026 as required before pilot Internal TestFlight; verified still missing on `main` (6 Dec):
- [ ] Add `PrivacyInfo.xcprivacy` to all 6 iOS/watchOS targets in `apps/ios/project.yml` (`Life`, `LifeWidgets`, `LifeNotificationService`, `LifeNotificationContent`, `LifeWatch`, `LifeWatchWidgets`) declaring `UserDefaults` (`CA92.1`, `1C8F.1`), `SystemBootTime` (`35F9.1`), `DiskSpace` (`E174.1`), `FileTimestamp` (`C617.1`), and audit `IrohLib`.
- [x] Remove `sysctlbyname("kern.boottime", ...)` and `"bootedAt"` telemetry from `apps/ios/Life/LifeApp.swift`.
- [x] Set `ITSAppUsesNonExemptEncryption` in `apps/ios/Life/Info.plist` / `project.yml`.
- [ ] Remove `audio` from `UIBackgroundModes` in `project.yml` (keep `bluetooth-central`, `processing`, `remote-notification`).
- [ ] Remove unused `NSPhotoLibraryUsageDescription` / `NSPhotoLibraryAddUsageDescription` keys from `project.yml` / `Info.plist`.
- [ ] Update `INFOPLIST_KEY_NSHealthShareUsageDescription` and `PhoneAccess.health.why` to explicitly disclose that sleep/workout summaries go to the user's computer and chosen AI provider.
- [ ] Add visible **Privacy Policy** link (`https://hostedbyme.app/privacy`) in iOS Settings / Pairing and verify the iPhone pairing instructions work for both hosts. Check that iOS strings contain no external credit purchase links.
- [ ] Verify `INFocusStatusCenter` builds and uploads cleanly without `ITMS-90894` (or gate/remove until verified), and verify signed TestFlight `aps-environment: production` + server `APNS_ENVIRONMENT` (`apns.ts:42`, `push-relay.ts:6`).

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

## 4. Pilot installation

For a Windows PC, use the [Windows setup guide](../use/windows.md) and the [current host checks](#current-host-checks-18-dec-2026).
For a dedicated Apple silicon Mac mini, also check the following.

- [ ] **Hardware & power:** Confirm 16 GB RAM (or note 8 GB fallback limits for local transcription); disable sleep (`sudo pmset -a sleep 0 displaysleep 10 autorestart 1`).
- [ ] **Headless reboot caveat:** Note whether FileVault is enabled (FileVault pauses boot at the pre-boot unlock screen after power loss until unlocked locally or via `fdesetup authrestart`).
- [ ] **Local GUI access for setup:** Confirm monitor/keyboard or Screen Sharing for initial Full Disk Access grant and `Life.app` setup window.
For either host, the pilot enters credentials directly and keeps them private.

- [ ] **Pilot credentials ready:**
  - [ ] Claude Pro/Max login and/or OpenRouter API key.
  - [ ] Review the [Windows speech options and costs](../use/windows.md) before enabling cloud transcription on a PC.
  - [ ] Google account(s) for Gmail/Calendar (`gog` — walk them through Google's unverified-app *Advanced → Go to hostedbyme.app* screen).
  - [ ] On Mac, when selected, WhatsApp Mac app installed, opened, and linked to their phone (note WhatsApp's 14-day linked-device activity rule).
- [ ] **Optional remote support:** Agree on how to troubleshoot if needed (screen share call; Life never sends user data to the maintainer).
- [ ] **Day-1 & Day-2 check-in:** Confirm the sources enabled on that host are syncing, iPhone connected over cellular, push notifications arriving, and first night's spend within budget.

---

## 5. Fast Follow-Ups (Post-Pilot Day 1 → Wider Beta & Public App Store)

- [ ] **O3 (`#1953`)** — History export drop zone & file picker in Mac/Windows setup (WhatsApp `.txt`, Instagram, ChatGPT, Claude).
- [ ] **Text-only semantic search (`#2384`)** — Decouple local embedder from the `voice` source so pendant-free installs also get vector search.
- [ ] **O5 (`#1954`)** — Post-onboarding Ask Life / Mac menu bar doors (`todoList` switcher, `pastCalendar`, `voiceNaming`, personal add-ons, backup recovery key re-show, export/restore, Mac Contacts/Calendars/Automation prompts, pendant first-sentence quote box `#1676`).
- [ ] **Hostedbyme Web Relay (`#1747`: `#1743`, `#1744`, `#1745`, `#1746`)** — Automatic `<name>.hostedbyme.app` public HTTPS origin via iroh + App Attest; required for remote Claude.ai / ChatGPT web MCP connectors. Both desktop hosts can pair over iroh.
- [ ] **Reliability & privacy P1s:**
  - [ ] `#1732` (P1) — Warn when voice stops reaching the Mac (never for an intentional pause).
  - [ ] `#1384` (P1) — Deleted means gone everywhere (purge every copy, keep only `deleted` mark).
  - [ ] `#1852` (P1) — Episode rereads across prompt versions (deleted episodes returning, trips splitting, empty replies).
- [ ] **Public App Store submission — O4b (`#1955`)** — Synthetic demo Life host + reusable reviewer pairing link + ~60 s hardware demo video + App Store Connect Privacy Nutrition Labels.
- [ ] Check the voice-note backfill cost cap (`#1715`) on Windows (`#1956`).
