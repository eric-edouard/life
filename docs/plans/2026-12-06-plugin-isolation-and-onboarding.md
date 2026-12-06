# Plugin Isolation & Pilot Onboarding Fixes (6 Dec 2026)

Reviewed plan for developers: fix every plugin-coupling bug and onboarding dead end found by the 6 Dec 2026 3-way code audit before TestFlight compliance (O4a `#1952`) and pilot go-live (`#2370`).

**Plan review status:** Independently reviewed under `golden-rule` (`claude-opus-5-5` via `claude-overflow`, 6 Dec 2026); all reshape findings folded in below.

**Design principle:** Every source, output, and capability in Life is an independent plugin. A pilot on a dedicated Mac mini using `gog` (Gmail + Google Calendar + Google Tasks), WhatsApp (with or without send bridge), OpenRouter/DeepSeek or Claude, and an iPhone (with or without a pendant, Apple Health, or Bluetooth) must complete onboarding and run cleanly with zero dependence on Apple Mail, Apple Reminders, Apple Contacts, iMessage, or Voice.

## Execution Order & Batching (3 Issues = 3 PRs)

| Bundle | Scope | Track | Needs | Shared files owned |
|---|---|---|---|---|
| **P1. Server plugin isolation & setup backend** | Gmail-only backfill crash, voice-off live reindexing, per-source `writePersonPictures` carry-over, `connect-google` CLI defaults (and delete Mac/Windows copies), `holdingOf` / `howFarBack` fix, OpenRouter/`Both` AI checks, WhatsApp never-linked bridge (`#1949`), Apple Contacts snapshot guard, `naming-day` Screen Time guard | **Strict** (`host/`, `sources/`, `memory/`, `models/`) | – | `apps/server/src/memory/historical-zones.ts`, `person-pictures.ts`, `naming-day.ts`, `apps/server/src/host/watch.ts`, `cli.ts`, `connect-google.ts`, `integrations.ts`, `bridge-check.ts`, `status/snapshot.ts`, `apps/server/src/host/windows/setup/setup.js` |
| **P2. Mac setup & onboarding dead-end fixes** | Step 5 Sources dead end, Step 5 Google email/error dead end, Step 4 Voice/no-pendant Skip + loading spinner, Step 5/6 FDA transition, remove dead unimported export checkboxes — keeping `SetupWindow.swift` ≤ 1068 lines (line cap in `scripts/imports.test.ts:67`) | **Default** (Mac SwiftUI) | P1 | `apps/mac/Sources/LifeApp/SetupWindow.swift`, `SetupSteps.swift`, `SetupParts.swift` |
| **P3. iOS onboarding dead ends & non-pendant UX** | Pairing timeout reusing `dialFor` + Cancel (`#1685`), Pendant Bluetooth-denied dead end, premature onboarding teardown & `.half` Location, `127.0.0.1:46200` display & relay rebind, Settings QR scan, non-pendant top bar & Settings cleanup, multi-device pendant filter (`#1944`) — keeping `OnboardingFlowView.swift` ≤ 1090 lines (line cap in `scripts/imports.test.ts:77`) | **Default** (iOS SwiftUI / Kit) | – (parallel with P1/P2) | `apps/voice/apps/ios/Kit/Sources/MacLink/MacLinkURLProtocol.swift`, `Kit/Sources/LifeConnector/Onboarding.swift`, `Kit/Sources/Capture/`, `Life/Onboarding/OnboardingFlowView.swift`, `OnboardingStore.swift`, `Life/RootView.swift`, `Life/Settings/` |

*(Split to separate follow-up issue: decoupling `voice-embedder` from the voice launchd job for text-only semantic search — new feature, not a bug; search already falls back cleanly to words.)*

---

## Bundle P1 — Server Plugin Isolation & Setup Backend (Strict)

### 1. Gmail (`gog`) & Google independence
- **`memory/historical-zones.ts:199-209` [Blocker]:** Check `readySources().some((s) => s.name === "mail")` instead of `s.kind === "mail"` (which matches `gmail` and crashes opening Apple Mail's `Envelope Index`).
- **`host/cli.ts:315-329`, `host/connect-google.ts:18-20`, `host/windows/setup/setup.js:584`, `host/integrations.ts:333-341` [High]:**
  - Keep `connectGoogle()` itself pure auth; apply post-connect defaults in the `connect-google` CLI command (`cli.ts:315`) so Mac setup, Windows setup (`setup.js:584`), and headless SSH/CLI all share one source of truth (also closes `#1938` Google half):
    - Enable `"gmail"` in `settings.sources` if absent.
    - Set `appointmentsCalendar: { account: address, calendar: "primary" }` if unset.
    - **Owner-ruling gated (`acts-and-sends.md:38`):** Set `todoList: { backend: "google", account: address }` if unset and update `GOOGLE_TERMS.privacy` (`integrations.ts:335`) to name Google Tasks — only after owner confirms yes.
  - Delete the duplicated `appointmentsCalendar` patching in `host/windows/setup/setup.js:584` (and in `SetupWindow.swift:727-729` in P2).

### 2. Voice-off live reindexing
- **`host/watch.ts:386-396` [High]:** Inside `publishToday()`, check `if (!listening() && readStaleness() !== null) { isIndexOwed = true; }` before `reindexFor(...)`.
  - **Critical invariant:** Never run this under `listen()` — `settle()` (`watch.ts:319-321`) must still see `"truth"` staleness to rebuild voice units. Runs every 5 minutes (`TODAY_EVERY`), fixing the 24 h lag on corrections, deletions, and `truth/` edits when voice is off.

### 3. Per-source error isolation & Apple-only guards
- **`memory/person-pictures.ts:94-138` [High]:** Implement per-source carry-over when a source reader throws (do **not** simply catch and return `[]`, which would wipe that source's existing avatars when unreferenced files are pruned at `:128-138`):
  - Read the existing index before scanning; wrap `readContactPictures()` and each `s.pictures()` in `try/catch`.
  - On a failing source, log `run.error` (`step: "person-pictures.<source>"`) and preserve that source's previous index entries / JPEG files so one broken source (e.g., Mac Contacts without FDA, or an unstarted WhatsApp bridge DB) neither aborts all other sources nor deletes previously saved avatars.
- **`host/status/snapshot.ts:65, 196-206` [Medium]:** Avoid probing Apple Contacts / spamming `source.read` errors every 10 min when no Apple source or FDA is enabled.
- **`memory/naming-day.ts:115-126` [Low]:** Guard `readScreenForSpan` with `enabledSources().some((s) => s.name === "screen")` to eliminate log noise.

### 4. Setup backend fixes (WhatsApp `#1949`, How-far-back, OpenRouter / Both AI)
- **`host/bridge-check.ts:33-39`, `host/integrations.ts:210-211` [High, closes `#1949`]:** For `readByItsApp` networks (`whatsapp`), treat `signInOf(logins) === "never-linked"` as optional/unlinked rather than `bridgeDown` (`state: "broken"`). Only flag `broken` if a previously linked send bridge signed out.
- **`host/integrations.ts:355-362, 429-469` [High]:**
  - Do not cache `null` holdings in `holdingOf` for 60 minutes (cache only non-null holdings, or use a short 10 s TTL while empty).
  - Leave out the `"Everything"` choice in `howFarBackOf` while `earliest` is unknown (no magic far-past sentinel) so `backfillFrom` can never be written as `today`.
- **`host/integrations.ts:139-140, 544-583` [High]:**
  - Keep `"unknown"` (`e.credits === null`, e.g. offline/timeout) separate from `"zero credits"` (`e.credits === 0`) so offline Macs are not marked unfinished while `$0` credit keys never pass setup.
  - Bypass or shorten the 60 s `readEngineCheck` cache in `integrations.ts:548` when `credits === 0` or `credits === null` so setup detects newly added OpenRouter credits within 3 s.
  - When `settings().desk?.defaultRuntime === "claude"` and `engine !== "claude"` ("Both" mode), run the Claude Code install/sign-in check inside `integrations.ts` (not inside `models/llm.ts`, keeping layer responsibilities single-purpose).

### P1 Debt plan
- **Track:** strict (`apps/server/src/host/`, `apps/server/src/memory/`)
- **Signed:** antigravity/gemini-4-neon (effort: medium)
- **Inventory:** `memory/historical-zones.ts:199-209`, `memory/person-pictures.ts:94-138`, `memory/naming-day.ts:115-126`, `host/watch.ts:386-396`, `host/cli.ts:315-329`, `host/connect-google.ts:18-20`, `host/bridge-check.ts:33-39`, `host/integrations.ts:139-140,210-211,333-362,429-469,544-583`, `host/status/snapshot.ts:65,196-206`, `host/windows/setup/setup.js:584`.
- **Shape:** One source of truth for Google post-connect defaults in `cli.ts:315`; per-source carry-over in `person-pictures.ts`; explicit `s.name === "mail"` check in `historical-zones.ts`; `!listening()` staleness check in `publishToday`; omit `"Everything"` in `howFarBackOf` when `earliest` is unknown.
- **State:** none (reuses existing `settings.json` schema and `person-pictures` index).
- **Deletes:** removes `s.kind === "mail"` ambiguity in `historical-zones.ts`, removes duplicated `appointmentsCalendar` patching in `setup.js:584`, removes `earliest ?? o.today` fallback for `"Everything"` in `integrations.ts:449`.
- **Net lines:** expected ~+120 / −35 (tests included).
- **Regression cases:** `gmail-only-historical-zones`, `voice-off-staleness-reindex`, `person-pictures-carry-over-on-error`, `whatsapp-never-linked-not-broken`, `fresh-source-omits-everything-range`, `openrouter-zero-vs-unknown-credits`.

---

## Bundle P2 — Mac Setup & Onboarding Dead-End Fixes (Default)

**Line-cap constraint (`scripts/imports.test.ts:67`):** `SetupWindow.swift` is capped at **1068 lines**. Place new UI helpers in `SetupSteps.swift` / `SetupParts.swift` or extract pure state helpers so `SetupWindow.swift` stays **≤ 1068 lines** (strictly shrinking it is preferred).

- **Step 5 Sources dead end (`SetupWindow.swift:654-657, 672-680`) [Blocker]:**
  - Allow advancing from Step 5 even when enabled sources are `.connecting` or `.waitingOnUser` (show `"Continue"` / `"Continue, finish later"` instead of `return nil`).
  - Allow unticking an unfinished source (`.connecting` / `.waitingOnUser`) to remove it from `settings.sources`.
  - Hide unimported `claude`/`chatgpt` export rows from the one-click checkbox list (until O3 `#1953` adds the import drop zone).
- **Step 5 Google dead end (`SetupWindow.swift:196, 372, 705-715`, `SetupSteps.swift:211`, `SetupParts.swift:505`) [Blocker]:**
  - Always show an editable Google email field (pre-filled from `setup.email`) when Google is ticked or before first connect, so blank/`@icloud.com` Step 2 emails never dead-end.
  - Render `rowWhy` in `SourceRow` whenever `why != nil` (not only when `integration.state == .broken`).
  - Delete only the duplicated `appointmentsCalendar` patch in `SetupWindow.swift:727-729` (now owned by P1's `connect-google` CLI command); keep the `sources` and `describePhotos` patches intact.
- **Step 4 Voice / No-pendant (`SetupSteps.swift:113-114, 172, 183`, `SetupWindow.swift:578-586`) [High]:**
  - Always show `"Skip for now"` / `"I don't have a pendant"` on `LangsStep` even on 16 GB+ local-speech Macs.
  - Disable the Continue button and show a spinner while `startVoice()` runs `voice language-mode`.
- **Step 5/6 FDA transition (`SetupWindow.swift:149, 216, 757-769`) [Medium]:**
  - Reset `askedFullDiskAccess` when entering `.messaging` if FDA is still missing and needed for WhatsApp.

### P2 Debt plan
- **Track:** default (`apps/mac/Sources/LifeApp/`)
- **Signed:** antigravity/gemini-4-neon (effort: medium)
- **Inventory:** `SetupWindow.swift` (≤ 1068 lines), `SetupSteps.swift`, `SetupParts.swift`.
- **Shape:** Server `connect-google` owns Google post-connect defaults (P1); Mac setup never hides Continue on transient `.connecting`/`.waitingOnUser` states and always surfaces `rowWhy`; new views live in `SetupSteps.swift`/`SetupParts.swift` so `SetupWindow.swift` shrinks.
- **State:** `isStartingVoice: Bool` (in-memory UI state for Step 4 spinner); editable `googleEmail: String`.
- **Deletes:** removes duplicated `appointmentsCalendar` patch in `SetupWindow.swift:727-729`, removes `return nil` deadlock in `sourcesAnswer`, removes `state == .broken` gate hiding `rowWhy`.
- **Net lines:** expected ~+55 / −40 (`SetupWindow.swift` net negative).
- **Regression cases:** `mac-setup-sources-never-deadlocks` (`swift build` green; SwiftPM unit target remains `#1948`).

---

## Bundle P3 — iOS Onboarding Dead Ends & Non-Pendant UX (Default)

**Line-cap constraint (`scripts/imports.test.ts:77`):** `OnboardingFlowView.swift` is capped at **1090 lines**. Move helper views/sub-sections into `OnboardingFlowPrimitives.swift` or a new sibling file so `OnboardingFlowView.swift` stays **≤ 1090 lines** (strictly shrinking it is preferred).

- **Pairing timeout + Cancel (`#1685`) (`MacLinkURLProtocol.swift:204, 296-306, 361-372`, `OnboardingFlowView.swift:512-518`, `PairingCard.swift:259-260`) [Blocker]:**
  - Reuse existing `dialFor` (`MacLinkURLProtocol.swift:204`) to bound `endpoint.connect(...)` and stream read/write calls in `prove(code:to:)` and `dial()` so stalled connections throw `URLError(.timedOut)` instead of hanging indefinitely.
  - Store the active pairing `Task` on `PairOffer` and keep a working `Cancel` button visible during `.pairing`.
- **Pendant Bluetooth-denied dead end (`OnboardingFlowView.swift:668-695`, `Onboarding.swift:198-202`) [Blocker]:**
  - Check `if isNoPendantSelected` before `if needsSettings && state == .idle` in `accessFooter`.
  - Check `if hasNone { return .skipped }` before `if bluetooth == .off` in `PhoneAccess.pendant(...)`.
  - Allow switching to `"Continue without pendant"` while scanning (`stepStates[.pendant] == .loading`).
- **Premature onboarding teardown & `.half` Location (`OnboardingStore.swift:52-54`, `RootView.swift:69-71`, `Onboarding.swift:318`) [High]:**
  - Keep `OnboardingFlowView` mounted until `hasCompletedFlow == true` so `"You're all set"` displays and `completeFlow()` persists.
  - Treat `.half` Location as satisfied for the initial post-flow thread view so the inline setup card doesn't immediately reappear; fix `"One things"` → `"One thing"` at `Onboarding.swift:318`.
- **iroh UX & relay rebind (`OnboardingFlowView.swift:309-326`, `PairingCard.swift:39-41, 195-199`, `ConnectionPage.swift:35`, `MacLinkURLProtocol.swift:346-359`) [High]:**
  - Mask loopback `127.0.0.1:46200` on iroh links with a readable label (`"Your Mac (encrypted link)"` + short fingerprint in Connection details).
  - Rebind `MacLinkDialer`'s cached `Endpoint` whenever `relay != boundRelay`.
  - Add inline `"Scan QR code"` option (reusing `InlineQRPreview`) to `Settings -> Pair` (`PairingCard`).
- **Non-pendant UX (`RootView.swift:429-453`, `PendantView.swift`, `LiveSettingsBlock.swift:77, 149`) [High]:**
  - When `!capture.hasKnownPendant && onboarding.record.hasNoPendant`, show a clear Settings entry in the top bar (or open Settings directly) and hide Pendant controls and the `"Server is not paired"` nag in `LiveSettingsBlock`.
- **Multi-device pendant pairing (`#1944`) (`OnboardingFlowView.swift:650-658, 993-997`, `CoreBluetoothTransport.swift:76-80`, `ConnectionMachine.swift:105-110`) [High]:**
  - Pass the chosen `DeviceKind?` (`Omi` vs `Limitless Pendant`) into `discoverPendant` / `scan()` so onboarding filters to the selected device kind instead of blindly connecting to the first BLE peripheral seen.
- **APNs verification note (checked at TestFlight upload, not a blind entitlements edit):**
  - Xcode rewrites `aps-environment` to `production` when exporting with an App Store profile; verify signed entitlements on the first TestFlight archive and verify server-side `APNS_ENVIRONMENT` (`apps/voice/apps/server/src/apns.ts:42` and `push-relay.ts:6`).

### P3 Debt plan
- **Track:** default (`apps/voice/apps/ios/`)
- **Signed:** antigravity/gemini-4-neon (effort: medium)
- **Inventory:** `MacLinkURLProtocol.swift`, `Onboarding.swift`, `CoreBluetoothTransport.swift`, `ConnectionMachine.swift`, `OnboardingFlowView.swift` (≤ 1090 lines), `OnboardingFlowPrimitives.swift`, `OnboardingStore.swift`, `RootView.swift`, `PairingCard.swift`, `ConnectionPage.swift`, `LiveSettingsBlock.swift`.
- **Shape:** Reuse `dialFor` for bounded `MacLinkDialer` timeouts & relay-keyed endpoint; `hasNoPendant` cleanly hides pendant surfaces instead of gating Settings behind Pendant; `hasCompletedFlow` is the single truth for onboarding completion; move helper subviews out of `OnboardingFlowView.swift` so it stays under cap.
- **State:** `boundRelay: String?` on `MacLinkDialer`; active `pairingTask: Task<Void, Never>?` on `PairOffer`.
- **Deletes:** removes `!pendingAccesses.isEmpty` premature unmount hack in `shouldShowFlow`, removes raw `127.0.0.1` user-facing address string on iroh links.
- **Net lines:** expected ~+140 / −60 (`OnboardingFlowView.swift` net negative).
- **Regression cases:** `ios-pendant-bluetooth-denied-skip`, `ios-onboarding-completes-all-set`, `ios-iroh-address-masking` (Swift unit tests in `LifeConnectorTests` + `xcodebuild`).
