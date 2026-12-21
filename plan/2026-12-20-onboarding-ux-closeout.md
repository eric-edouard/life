# Onboarding UX & Reliability Full Closeout [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-21
Branch: t3/onboarding-ux-closeout
PRs: #4142, #4144, #4146, #4147, #4151

Work-Outcome: Close every in-scope Mac, Windows, and iOS onboarding UX and first-use reliability gap from the 54-issue transcript audit, with verified screenshots and walkthrough videos of every onboarding flow delivered by email and certified on `origin/main` by independent intent verification.

## Objective

Close the actionable UX and first-use reliability gaps from the 54-issue uncompacted transcript audit (base `origin/main` `44c0aa6b1f`, public release `v0.14.0`) so a brand-new user on macOS, Windows, or iOS is spoon-fed through every step: Life handles what it can automatically, preserves choices across restarts, shows calm live loading/progress states whenever anything is running, avoids cryptic errors or false dead-ends, and mirrors Life's existing onboarding look and motion (pure black canvas, cream type, zero borders, staggered rises, calm semantic colors).

## Scrubbed 54-Issue Audit Ledger (Baseline `origin/main` `44c0aa6b1f`)

Zero personal pilot names, emails, phones, handles, or secrets. Counts at audit baseline: **3 OPEN**, **18 PARTIAL**, **6 RELEASE_PENDING**, **27 FIXED**.

| ID | Short Title | Baseline Verdict | Disposition in This Plan |
|---|---|---|---|
| `ISS-01` | Mac Git init fails (`commit.gpgSign`) | `FIXED` | Already on `main` |
| `ISS-02` | Lean Mac DMG & on-demand download UI progress | `PARTIAL` | **U1** (filesystem-derived live progress + Cancel/Retry in Mac Menu Bar; Waves M6–M8 already on `main`) |
| `ISS-03` | iOS TestFlight ONNX stub rejection | `FIXED` | Already on `main` |
| `ISS-04` | Public TestFlight ("Friends") gated to iOS 27 | `OPEN` | Separated (external App Store Connect beta group/review) |
| `ISS-05` | Versioned Windows assets, parallel CI, auto Pilots TF | `RELEASE_PENDING` | On `main`; awaits next release tag |
| `ISS-06` | Public Windows/Mac releases (`v0.14.0`) lag `main` | `RELEASE_PENDING` | Owned by sibling thread (`t3/pilot-setup-telemetry` promotion) |
| `ISS-07` | Mac setup Dock icon & post-OAuth autofocus | `FIXED` (minor gap) | **U1** (add `host.activate()` to post-setup Codex/Agents OAuth) |
| `ISS-08` | Windows speech accuracy test blocking onboarding | `FIXED` | Already on `main` |
| `ISS-09` | Windows `hostedbyme.app` picker & address change UI | `FIXED` | Already on `main` |
| `ISS-10` | Mac step order (`pair` before `address`) & stale wait | `PARTIAL` | **U1** (`backup -> address -> pair` across catalog, `AddressStep`, `SetupPair`, `Setup.canGoBack`, and drop Windows reorder shim) |
| `ISS-11` | Windows tray `Pair an app…` & `Agent accounts…` | `FIXED` | Already on `main` |
| `ISS-12` | `Skip for now` hidden while sources ticked | `FIXED` (Windows gap) | **U2** (Windows persistent `Skip for now` parity) |
| `ISS-13` | Mac `Connect 6` stalls without progress | `FIXED` | Already on `main` |
| `ISS-14` | Backup screen false no-drives & missing nudges | `FIXED` (Windows gap) | **U2** (Windows backup drive scanning/refresh state parity) |
| `ISS-15` | FDA forced `"Quit & Reopen"` loses unsaved source ticks | `PARTIAL` | **U1** (persist `Setup.ticked` across Quit & Reopen) |
| `ISS-16` | Spoon-fed FDA drag-and-drop help outside setup | `PARTIAL` | **U1** (menu bar `IntegrationRow` inline FDA help + `askForFullDiskAccess` copy) |
| `ISS-17` | Windows sources screen lists only Google | `FIXED` | Already on `main` |
| `ISS-18` | Mac Google Workspace error & Google stuck ticked | `PARTIAL` | **U1** (actionable Workspace guidance on failure/timeout + untick `"google"`) |
| `ISS-19` | LINE, Instagram, Messenger, LinkedIn local icons | `RELEASE_PENDING` | On `main`; awaits next release cut |
| `ISS-20` | Mac WhatsApp `Enable` & `Link QR` live progress/Cancel | `RELEASE_PENDING` | On `main`; awaits next release cut |
| `ISS-21` | Mac `TCC.db` probe error preempts absent Photos DB | `PARTIAL` | **U1** (typed `storeAbsent` checked before unmet FDA in `integrationHealthOf`) |
| `ISS-22` | Claude OAuth paste resilience & sanitized phone error | `FIXED` | Already on `main` |
| `ISS-23` | Windows first-run Codex failure shows uncollapsed controls | `PARTIAL` | **U2** (gate `codexControls` on `done && !running` + `<details>` fold) |
| `ISS-24` | Provider order/icons (Claude, ChatGPT, Grok; Windows icons) | `PARTIAL` | **U2** (Windows embedded SVGs + `"More options"` fold); **Grok engine separated** (new provider touches `SECURITY.md`, needs owner sign-off) |
| `ISS-25` | Onboarding provider pick -> default agent | `RELEASE_PENDING` | On `main`; awaits next release cut |
| `ISS-26` | iPhone `Settings -> Agents` `Unknown argument` | `RELEASE_PENDING` | On `main`; awaits next release cut |
| `ISS-27` | Unified AI accounts (`AI accounts…`, Windows split) | `PARTIAL` | **U2** (Windows tray label `"AI accounts…"`, done-page link, unified status) |
| `ISS-28` | Desktop auto-updaters prompt with release notes | `FIXED` | Already on `main` |
| `ISS-29` | Phone-initiated host update + rollback gates OFF | `PARTIAL` | Separated (requires signed release-pair rehearsal before flipping `pairs`/`recoveryProven`) |
| `ISS-30` | Agent host-update trigger gated on computer confirm | `PARTIAL` | Separated (depends on `ISS-29` production gates) |
| `ISS-31` | iPhone `"Your voice"` treats `403` as generic error | `FIXED` | Already on `main` |
| `ISS-32` | Limitless vs Omi LED pairing copy separation | `FIXED` | Already on `main` |
| `ISS-33` | Bluetooth OFF detection & Settings nudge | `FIXED` | Already on `main` |
| `ISS-34` | Replace / `"Try again"` Omi pairing loop | `FIXED` | Already on `main` |
| `ISS-35` | Unprompted `"Did the light change?"` LED popup | `FIXED` | Already on `main` |
| `ISS-36` | Omi OTA consent, battery deadlock & `3.0.21` guidance | `PARTIAL` | **U3** (verify frictionless progress & non-blocking `3.0.21` continuation while preserving explicit consent) |
| `ISS-37` | Omi `3.0.21` BLE sync loops, 4s timeout & status | `FIXED` | Already on `main` |
| `ISS-38` | North Star: don't block first use on old audio backlog | `PARTIAL` | **U3** (surface live preflight/drain readiness + instant `"Record on iPhone instead"` escape without breaking `PendantVoiceSample` contiguity) |
| `ISS-39` | Pendant-first voice enrollment & dismissal scoping | `FIXED` | Already on `main` |
| `ISS-40` | Extra tap / opaque spinner in pendant voice setup | `PARTIAL` | **U3** (keep explicit tap so timed clip never auto-starts; show live readiness on `.prompt` + live sync status on `.starting` so preflight-ready tap is immediate) |
| `ISS-41` | Stale voice-setup banners across Pendant & Main Chat | `FIXED` | Already on `main` |
| `ISS-42` | `"Teach Hey Life"` 3-turn-by-turn guided UX | `FIXED` | Already on `main` |
| `ISS-43` | Fresh PCs lack ~4 GB LiveKit `.venv`/assets for retrain | `PARTIAL` | Separated (standalone ~4 GB local ML toolchain download/install project) |
| `ISS-44` | Instant `"Hey Life"` activation + notif check + live test | `PARTIAL` | **U3** (inline notification permission check/prompt + non-blocking live `"Try saying Hey Life"` check on `.ready`) |
| `ISS-45` | Omi `3.0.20+` live streaming / instant `"On it"` | `FIXED` | Already on `main` |
| `ISS-46` | Fresh Windows host missed migration flag -> zero uploads | `FIXED` | Already on `main` |
| `ISS-47` | Low Power Mode mismatch & false `Uploads: Fine` | `FIXED` | Already on `main` |
| `ISS-48` | Dictation (`quiet_range.stored`) killed later Omi uploads | `FIXED` | Already on `main` |
| `ISS-49` | Oldest-first upload delays `"Hey Life"` behind backlog | `OPEN` | Separated as dedicated cross-contract Strict PR (requires measuring drain/analysis/upload bottleneck + voice-server `cutter.ts` close-proof/OpenAPI + `upload.sqlite` migration) |
| `ISS-50` | Transcript timestamps jump ~34–45 min into future | `FIXED` (recurred) | Actively owned by sibling thread (`t3/pilot-setup-telemetry`) |
| `ISS-51` | `"Writing down"` duration vs ETA & empty `"Just heard"` | `FIXED` | Already on `main` |
| `ISS-52` | No in-product selective voice-identity sharing | `OPEN` | Separated (standalone privacy/sharing feature) |
| `ISS-53` | PostHog blind spots on STT stalls/wake/enrollment | `PARTIAL` | Actively owned by sibling thread (`t3/pilot-setup-telemetry`) |
| `ISS-54` | M2c iOS app-level E2E coverage unchecked | `PARTIAL` | **U4** (add missing `LifeE2E` onboarding/pendant/voice scenarios; keep M2c's checklist honest about any remaining non-E2E/hardware-only items) |

## Exposure & Invariants

- **Exposure:** **Strict** (touches Mac Full Disk Access recovery UX, Google OAuth guidance, host status reads for on-demand `embedder-model` download, `docs/status-reads.md`, and iOS notification permission checks).
- **Invariants preserved:**
  - Zero personal data, pilot names, emails, handles, or screenshots committed to the repo.
  - Nothing leaves the computer beyond what `SECURITY.md` already names (no Grok/xAI provider added without explicit owner approval).
  - `PendantVoiceSample`'s receipt contiguity and settled-flush invariants (`apps/ios/Kit/Sources/AudioPipeline/PendantVoiceSample.swift`) stay strictly intact; the timed recording clip never starts without an explicit user tap.
  - Eligible Omi firmware updates keep explicit user consent and post-restart verification.
  - Embedder model Cancel/Retry goes strictly through `settings-gate.ts` (`search.semanticModel`), never a second write door.
  - Zero file/branch overlap with the active sibling thread (`t3/pilot-setup-telemetry`).

## Milestones

- [x] U1 · Mac first-run & menu bar spoon-feeding (`ISS-15`, `ISS-16`, `ISS-18`, `ISS-21`, `ISS-10`, `ISS-07`, `ISS-02`)
  - **`ISS-15` (Persist ticked sources across FDA Quit & Reopen):** `apps/mac/Sources/LifeAppCore/Setup.swift`, `apps/mac/Sources/LifeAppCore/SetupSources.swift` — store unsaved `Setup.ticked` in `host.defaults` (`setupTickedSources`) on toggle and inside `openFullDiskAccess()`, restore on `Setup.init`, and clear on successful `connect()` or `finish()`.
  - **`ISS-16` (Menu bar & setup FDA drag-and-drop help):** `apps/mac/Sources/LifeApp/IntegrationRow.swift`, `apps/mac/Sources/LifeApp/MenuBar.swift`, `apps/mac/Sources/LifeAppCore/SetupSources.swift` — when `integration.menuOpensDiskAccess` is true, allow expanding/showing inline spoon-fed drag-and-drop guidance with `"Open Full Disk Access"` + `"Show Life in Finder"` matching `DiskAccessHelp`, and add drag-from-Finder to `askForFullDiskAccess` `say` lines.
  - **`ISS-18` (Actionable Google Workspace error + untick on failure):** `apps/server/src/host/setup/connect-google.ts`, `apps/mac/Sources/LifeAppCore/SetupSources.swift` — include clear Google Workspace admin guidance both for explicit Workspace refusal text (`not authorized`, `admin_policy_enforced`, `org_internal`) AND in `SIGN_IN_NOT_FINISHED` / `googleSignInWhy` fallback copy (since Google blocks inside the browser and `gog` often exits by timeout/cancel); remove `"google"` from `ticked` on failure while keeping the entered email and inline `rowWhy["google"]` visible so `"Connect N"` never loops.
  - **`ISS-21` (Typed absent store before FDA complaint):** `apps/server/src/sources/photos/photos.ts`, `apps/server/src/host/integrations/integration-health.ts`, and callers building `IntegrationFacts` — carry `unreadable()`'s typed `"absent"` vs `"unreadable"` distinction (`apps/server/src/core/file-access.ts:21-37`) as a boolean `storeAbsent?: boolean` on source `IntegrationFacts`, and check `f.storeAbsent === true` before unmet `full_disk_access` requirements in `integrationHealthOf` so a missing Photos library never falsely asks for Full Disk Access.
  - **`ISS-10` (Align Mac `backup -> address -> pair` across all call sites):**
    - `apps/server/src/wire/settings/mac-step-catalog.ts`: reorder `SETUP_ORDER` to `backup`, `address`, `pair`.
    - `apps/server/src/host/windows/setup/setup-state.js`: drop only the address reorder shim (`:8-12`) while keeping the `messaging` filter.
    - `apps/mac/Sources/LifeAppCore/Setup.swift`: trigger `await address.read()` automatically inside `refresh()` once `supervisor.info?.started == true` while `address.shown == nil` and `address.phase == .picking` (and before advancing past `.backup` if still nil), so `.address` becomes live on a fresh install where the host starts mid-window (`Setup.isKnown(.address)`).
    - `apps/mac/Sources/LifeApp/SetupSteps/AddressStep.swift` (`:22`): when `setup.live.contains(.pair)` and `!setup.paired` (first-run setup before pairing), ALL non-picking phases (`.waiting`, `.later`, `.ready`) show `"Continue"` calling `setup.advance()` instead of `"Done"` calling `setup.finish()`. Show `"Done"` calling `setup.finish()` only when `.pair` is not ahead (e.g. reopened post-setup).
    - `apps/mac/Sources/LifeAppCore/SetupPair.swift` (`:99`, `:132`): after pairing succeeds, only advance via `keep(.address)` if `.address` appears *after* `.pair` in `live`; otherwise finish setup cleanly (`finish()`) without bouncing back to `.address` even when a picked name kept `shown` non-nil (`Setup.swift:369`).
    - `apps/mac/Sources/LifeAppCore/Setup.swift` (`:333`): remove the hardcoded `guard step != .address` in `canGoBack`, and guard `!(step == .pair && paired)` so users can go back from `.address` to `.backup` and cannot go back out of a completed pairing.
  - **`ISS-07` (Post-setup OAuth autofocus):** `apps/mac/Sources/LifeAppCore/Setup+Codex.swift` (`signInForVoice`) and `apps/mac/Sources/LifeAppCore/Setup+Agents.swift` — call `host.activate()` when browser sign-in finishes.
  - **`ISS-02` (Cross-process filesystem-derived embedder download progress in Mac Menu Bar):**
    - `apps/server/src/host/processes/embedder-model.ts`: add `readEmbedderModelStatus(modelsDir, file, settingValue)` deriving exact cross-process state from disk (`.part` byte length vs `EMBEDDER_DOWNLOAD.bytes`, verified stamp, cancel marker, lock presence, and `search.semanticModel` setting) — no reliance on in-process memory.
    - `apps/server/src/host/http/status-reads.ts`, `docs/status-reads.md`, `apps/mac/Sources/LifeAppWire/Status.swift`, `apps/mac/Sources/LifeApp/MenuBar.swift`, `apps/mac/Sources/LifeAppCore/Supervisor.swift`: expose read-only `embedderModel` status on host status and render a calm inline progress row in Mac Menu Bar when downloading/verifying/paused/failed, routing Cancel/Retry strictly through `settings-gate.ts` (`search.semanticModel`).
  - **Checks:** Focused Bun tests (`integration-health`, `connect-google`, `mac-step-catalog`, `embedder-model` disk-state + status read, `setup-state` Windows order) + Swift `HelperTests` covering persisted `ticked` across relaunch, Workspace hint + untick, a fresh-install run where `started` flips mid-window proving `.address` shows before `.pair`, `AddressStep` `.waiting`/`.later`/`.ready` -> `.pair`, `SetupPair` with pending `shown` -> `finish()`, `canGoBack`, and menu bar FDA + embedder progress rows.

- [x] U2 · Windows setup UX parity (`ISS-23`, `ISS-24` Windows, `ISS-12` Windows, `ISS-14` Windows, `ISS-27` Windows)
  - **Callers & files:** `apps/server/src/host/windows/setup-server.ts` (`STATIC` map + `with { type: "file" }` imports), `apps/server/src/host/windows/embedded.d.ts` (if needed for `.svg` imports), `apps/server/src/host/windows/setup/setup-steps.js`, `apps/server/src/host/windows/setup/setup.js`, `apps/server/src/host/windows/setup/setup.css`, `apps/server/src/host/windows/tray.ps1`.
  - Gate `codexControls(S)` on `S.flows.ai?.done === true && S.flows.ai?.running !== true` and fold advanced Update/Remove/Model controls inside a clean `<details>` disclosure (`ISS-23`).
  - Embed and serve local provider SVGs (`assets/marks/providers/{claude,openai,deepseek}.svg`) via `setup-server.ts` `STATIC`, render them on Windows `optionCard`s, and fold secondary options past index 2 under a `"More options"` disclosure matching Mac (`ISS-24`).
  - Keep `"Skip for now"` visible on Windows sources even when Google is ticked (`ISS-12`).
  - Add live loading/refresh feedback (`Checking cloud folders…` + `"Check again"` action) on the Windows backup step (`ISS-14`).
  - Rename Windows tray item at `tray.ps1:406` from `"Agent accounts…"` to `"AI accounts…"` and update the done page link at `setup-steps.js:1085` to match, showing unified AI/agent account status (`ISS-27`).
  - **Checks:** Focused Bun tests in `apps/server/src/host/windows/setup-page.test.ts` verifying `STATIC` serves every provider SVG (and embedded build asset list includes them), `codexControls` hidden on failed first sign-in & collapsed when done, `"More options"` fold, persistent `"Skip for now"`, backup loading state, and `"AI accounts…"` copy.

- [x] U3 · iOS frictionless pendant/voice setup & `"Hey Life"` readiness (`ISS-38`, `ISS-40`, `ISS-44`, `ISS-36`)
  - **Callers & files:** `apps/ios/Life/Settings/OwnerVoicePage.swift`, `apps/ios/Kit/Sources/CaptureTypes/VoiceExercise.swift`, `apps/ios/Life/Pendant/OmiUpdateCard.swift`.
  - **Keep explicit tap & `PendantVoiceSample` invariants intact (`ISS-38`, `ISS-40`):** keep `VoicePreflight` warm-up on appear and keep the explicit `"Start with pendant"` tap so the timed clip never auto-starts before the user is ready. Surface live preflight/pendant readiness right on `.prompt` (calm `"Your pendant is ready"` vs live `"Syncing earlier audio…"` status with immediate `"Record on iPhone instead"` escape), and during `.starting` display live sync/connection progress from `pendant.status` instead of an opaque spinner.
  - **Post-training notification check & non-blocking live `"Hey Life"` test (`ISS-44`):** on `.ready` when `feedbackEnabled == true`, check notification authorization via an injectable provider (`UNUserNotificationCenter` in production) and surface a one-tap `"Turn on notifications"` button (`.notDetermined`) or `"Open Settings"` button (`.denied`) inline so `"On it."` feedback is never silently swallowed; add a calm, non-blocking `"Try saying “Hey Life”"` live confirmation strip (observing wake events while on `.ready`) alongside immediate `"Done"`.
  - **Omi OTA clarity (`ISS-36`):** verify `OmiUpdateCard` keeps explicit consent + post-restart verification while keeping clear progress and non-blocking continuation for `3.0.21` hardware.
  - **Checks:** Swift tests in `apps/ios/Kit/Tests/` (`CaptureTests`, `FieldDictationTests`) proving preflight readiness copy/states, live sync status formatting, notification authorization states (`.notDetermined`, `.denied`, `.authorized`), and live wake confirmation state transitions without blocking `"Done"`.

- [x] U4 · iOS `LifeE2E` onboarding & pendant flows (`ISS-54` / M2c progress)
  - **Callers & files:** `apps/ios/LifeE2E/Flows.swift`, `apps/ios/Life/Pendant/FakeScenario.swift`, `plan/2026-12-20-installation-onboarding-reliability.md`.
  - Add app-level `LifeE2E` coverage for the missing UI-consumer flows: Bluetooth off vs permission denied guidance, unknown accessory neutral LED copy, Omi update consent + progress, voice setup with pending backlog + `"Record on iPhone instead"` escape + notification prompt, and replacement retry recovery.
  - Update `plan/2026-12-20-installation-onboarding-reliability.md` honestly: record every newly verified `LifeE2E` flow and leave M2c `[ ]` (naming any remaining unexercised items like real-hardware/live-clock clauses) unless every clause in M2c is genuinely proven.
  - **Checks:** `swift test` in `apps/ios/Kit` + simulator build & execution of the targeted `LifeE2E` tests.

- [x] U5 · Full onboarding screenshots, walkthrough videos, independent visual review & email delivery
  - **Delivered:** Visual polish landed via `#4151` (`7b156cf316`) after independent visual review Rounds 1–2 and PR review (Windows provider icon/radio flex alignment, `.tile .field input` contrast & placeholder, en-dash removal `"$5 to $20"`, Mac Menu Bar stacked FDA chips, Mac `PairStep` `"Try again"` recovery & `addressFollowsPair` copy, iOS `PairMenuBarInstruction` `"menu bar or taskbar"`, iOS `OwnerVoicePage` prominent `"Done"` above optional live practice).
  - **Captures (synthetic data only, stored locally outside repo, never committed):**
    - **Mac:** 9 Retina PNGs (`01-computer.png` .. `09-menubar-fda-embedder.png`) + `mac-onboarding-walkthrough.mp4`.
    - **Windows:** 15 Retina PNGs (`01-welcome.png` .. `15-done-ai-accounts.png`) driven on `127.0.0.1` synthetic server + `windows-onboarding-walkthrough.mp4`.
    - **iOS:** 9 Retina PNGs (including light & dark captures) + `ios-onboarding-walkthrough.mp4` on **iPhone 18 Pro (iOS 27.2)** via `device_open` + `agent-device`. Disclosed limitation: no `iPhone Duo` simulator runtime existed in the host `device_list`, and persistent simulator Keychain state caused the first pair-frame recapture to open on the paired pendant screen (while `"in your menu bar or taskbar,"` is verified in `PairMenuBarInstruction.swift` and compiled cleanly into `Life.app`).
  - **Email delivery:** Delivered to the owner's notification address via personal Resend (delivery ID `01a296e6-4e12-7b4d-aa70-18e7abac05fe`) with all 3 walkthrough videos, 10 key Retina PNGs, all landed PRs, local capture paths, and the separated-items / owner-decisions ledger.

- [ ] U6 · Land all PRs on `origin/main` & independent `intent-verifier` closeout
  - **Landed on `origin/main`:**
    - `U1`: `#4142` (`3162b4a6de`) — Strict review passed R2
    - `U2`: `#4144` (`40697a0411`) — Independent review passed R2
    - `U3`: `#4146` (`7641f51a50`) — Strict review passed R2
    - `U4`: `#4147` (`4e8b20fd4f`) — Independent review passed R2; 7/7 simulator `LifeE2E` flows passed
    - `U5`: `#4151` (`7b156cf316`) — Independent visual review + PR review passed
  - **Remaining gate:** Independent blind `intent-verifier` against delivered `origin/main` (runs immediately after this PR merges) plus simulator cleanup.

## Review History

- **Round 1 (`84789a7e10`, Claude Fable 5.2):** `Plan: reshape` — 8 blockers (`B1`–`B8`) + 5 non-blocking notes. All folded in this revision: separated `ISS-49` (`B1`–`B3`) as a dedicated cross-contract Strict PR; preserved `PendantVoiceSample` invariants and explicit recording tap (`B4`–`B5`); enumerated all `address -> pair` Mac/Windows call sites (`B6`); prevented false-closing M2c (`B7`); embedded the scrubbed 54-issue audit ledger directly in this plan (`B8`); and folded all 5 notes (`ISS-18` Workspace hint in timeout fallback, `ISS-21` typed `storeAbsent`, `ISS-02` disk-derived status + `settings-gate` + `docs/status-reads.md`, `U2` `setup-server.ts` + `embedded.d.ts` + done-page copy, `U5` iPhone 18 + Duo + separated-items email section).

- **Round 2 (`d1069f2bf9`, Claude Fable 5.2):** `Plan: reshape` — 2 remaining blockers (`B6` fresh-install `address.read()` trigger when `started` flips mid-window; `B8` remove personal email/first name from committed plan) + 2 non-blocking notes (`setup-state.js` keep `messaging` filter; full path for `PendantVoiceSample.swift`). All folded and local unpushed history squashed clean.

- **Round 3 (`4e916957ef`, Claude Fable 5.2):** `Plan: passes` — both remaining blockers resolved.

## Next Safe Action

Merge this plan update, run fresh blind `intent-verifier` against delivered `origin/main` (including the 5 landed PRs, capture artifacts, and email delivery), and shut down any idle simulator cleanly. Separated items (`ISS-49`, `ISS-04`, `ISS-24` Grok engine, `ISS-29`/`ISS-30`, `ISS-43`, `ISS-52`) and sibling-thread items (`ISS-06`, `ISS-50`, `ISS-53`) remain tracked in the ledger above for owner decision / independent execution.
