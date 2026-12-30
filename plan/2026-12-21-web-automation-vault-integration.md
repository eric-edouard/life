# Web Automation + Life Vault Sign-In Integration [DONE]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/web-automation-vault
Work-Outcome: Unify Life's default `web-automation` skill with Life's native Vault & Sign-In card system (`signin` cards, Face ID saved logins, 1Password, iOS AutoFill, `read_signed_in_site`), verify Google Chrome's publisher before handing over credentials across macOS (`/Applications` + `~/Applications`) and Windows bridge sign-in, safely fast-forward untouched seeded skills without overwriting edits or resurrecting deletions, and polish + regression-test the iPhone `signin` card saved-login interaction under `life-design`.

## Proposed Changes

### 1. Verified Desktop Chrome Discovery & Windows Guard (`apps/server/src/core/chrome.ts`)
- Add a pure helper `apps/server/src/core/chrome.ts` (in `core/`, respecting one-way import boundaries) exporting:
  - `findChrome(options?)`: checks genuine desktop Google Chrome locations only (never unsigned `~/.Stagehand browser/browsers/`):
    - **macOS:** `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, then `<HOME>/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.
    - **Windows:** `%ProgramFiles%\Google\Chrome\Application\chrome.exe`, `%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe`, `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`.
  - `verifyChrome(chromePath, options?)`: verifies publisher authenticity **before** spawning Chrome with credentials (used by BOTH `site-sign-in.ts` and `sign-in-browser.ts`!):
    - **macOS:** `codesign --verify -R '=anchor apple generic and identifier "com.google.Chrome" and certificate leaf[subject.OU] = EQHXZ8M8AV' <chromePath>` (verified live: `exit 0` on `/Applications/Google Chrome.app`, `exit 3` on `/bin/sh`; rejects unsigned copies and non-Google binaries).
    - **Windows:** PowerShell `Get-AuthenticodeSignature -LiteralPath <chromePath>` requiring `Status -eq 'Valid'` and `SignerCertificate.Subject` matching Google LLC (`O=Google LLC` / `CN=Google LLC`) (passed via `-File` / env variable, never shell interpolation).
    - Fails closed with a clear non-secret error if verification fails.
  - `chromeEnvOf(windows?)`: minimal non-secret environment for launching Chrome:
    - POSIX: `{ HOME, TMPDIR }`.
    - Windows: `{ LOCALAPPDATA, PATHEXT, SystemRoot, TEMP, TMP, USERPROFILE, WINDIR }` (omitting undefined entries; zero Life secrets).
- Update callers (delete hardcoded `CHROME` from `platform.ts`, no shims):
  - `apps/server/src/memory/asks/sign-in-ready.ts`: `canSignInNow()` returns `!WINDOWS && findChrome() !== undefined` (Windows stays `false` until `--remote-debugging-pipe` is proven on a real Windows runner).
  - `apps/server/src/host/owner-requests/site-sign-in.ts`:
    - Enforce `!WINDOWS` at `launch()` too (`"Life can't sign in to websites on Windows yet"`), keeping `--remote-debugging-pipe` strictly intact (never a TCP port).
    - Verify Chrome with `verifyChrome(chrome)` right before `spawnChrome(...)`!
    - Accept optional `chromePath` + `verify` in `SiteSignIn` (defaulting to `findChrome()` and `verifyChrome`) so E2E and unit tests can exercise fallback paths and unsigned-binary rejection directly.
    - Use `chromeEnvOf()` and platform-accurate copy (`"Chrome is not installed on this computer"`).
  - `apps/server/src/host/messaging/sign-in-browser.ts`: use `findChrome()`, `verifyChrome()`, and `chromeEnvOf()` for bridge cookie sign-in (`hasChrome()` + `signInWithChrome()`).
  - `apps/server/src/memory/owner-requests/owner-request-problems.ts:356`: platform-accurate copy (`"Life can't sign in to websites on this computer yet..."`).
  - `scripts/e2e/site-sign-in.ts`: use `findChrome()` and support `LIFE_E2E_CHROME` override so we prove the `~/Applications` fallback path directly on this Mac without `/Applications` masking it.
- Tests:
  - `apps/server/src/core/chrome.test.ts`: macOS `/Applications` vs `~/Applications` priority, Windows install priority, ignoring `~/.Stagehand browser/browsers/`, `chromeEnvOf()` excluding Life secrets, real macOS `verifyChrome()` rejecting an unsigned temp binary and a non-Chrome binary (`/bin/sh`), and Windows Authenticode verifier stub accepting valid Google LLC and rejecting unsigned/wrong-publisher.
  - `apps/server/src/host/owner-requests/site-sign-in.test.ts`: `launch()` refuses on Windows, and refuses an unsigned substitute before spawning.
  - `apps/server/src/host/messaging/sign-in-browser.test.ts`: `signInWithChrome()` refuses an unverified/unsigned substitute before spawning.

### 2. Per-File Hash-Safe Skill Fast-Forward + Unhobbled `web-automation/SKILL.md`
- **`apps/server/src/agent-service/runtimes/t3/default-skills.ts`:**
  - Extend `SeedState` in `MACHINE_DIR/default-skills.json` with `hashes: z.record(z.string(), z.record(z.string(), z.string())).default({})` storing per-skill, per-file SHA-256 hex digests (`SKILL.md`, `LICENSE`).
  - Maintain a compact `SHIPPED_HASHES` table of previously shipped untouched file digests (PR #4369's `SKILL.md` `3d4dc3ed...` and `LICENSE` `db5cfe32...`) so already-seeded hosts from PR #4369 (whose `default-skills.json` has no `hashes` yet) safely upgrade **only** files whose on-disk SHA-256 matches an exact known shipped digest!
  - Exact rules on startup:
    - **First seed (neither `~/.agents` nor `~/.claude` exists):** copy bundled `SKILL.md` + `LICENSE`, link `~/.claude`, record `seeded` + `hashes[skill] = { "SKILL.md": ..., "LICENSE": ... }`.
    - **Pre-existing user skill on first seed (ambiguous ownership):** link the opposite side, record `seeded`, do **not** record `hashes[skill]` (and never overwrite unless on-disk bytes literally match an exact known shipped digest — or even safer: if `hashes[skill]` is absent AND `SKILL.md` does not match a known shipped digest, leave every file untouched!).
    - **Already seeded (`seeded.includes(skill)`):**
      - If `SKILL.md` is missing on disk (user deleted the skill): do nothing (never resurrect!).
      - For each file (`SKILL.md`, `LICENSE`) **independently**: only overwrite that file when it exists on disk, its on-disk SHA-256 matches either `hashes[skill]?.[file]` or `SHIPPED_HASHES[skill]?.[file]`, AND differs from the current bundled SHA-256. An independently edited `SKILL.md` or independently edited `LICENSE` is **never** overwritten; ambiguous user-owned files are **never** overwritten.
  - Unit tests in `default-skills.test.ts`: untouched seeded skill fast-forwards on bundle update; pre-hash PR #4369 install (no `hashes` in JSON, matching shipped digest) upgrades cleanly; user-edited `SKILL.md` is untouched; independently edited `LICENSE` is untouched while untouched `SKILL.md` upgrades; deleted skill is never resurrected; ambiguous pre-existing user skill is never overwritten.
- **`assets/default-skills/web-automation/SKILL.md`:**
  - Add a concise, unhobbled **Authentication & Life Vault** section:
    - **Already logged in on Chrome or Safari:** use that session directly (zero prompts).
    - **Needs login to read/check/download (invoices, receipts, bookings, portals — especially from iPhone or without Chrome extension):** use **Life's native Vault `signin` card** (`fetch("ask/signin")` → `submit_request_for_owner` with `needs: [{ kind: "signin", url, account? }]` + `{ signsIn: true }` → `read_signed_in_site`):
      - `read_signed_in_site` is **read-only** on the card's **exact HTTPS origin** for **30 minutes** (GET pages + one file ≤10 MiB at a time; no clicking, typing, or submitting).
      - **Verify actual login success** on the returned page: Life only saw the login form disappear—a lockout, CAPTCHA, or error page means sign-in failed.
      - **Ask Life vs Worker rule:** `signin` cards are worker-only (`read_signed_in_site` wakes the asking worker's assignment). From Ask Life (main session), hand the task to a worker via `forward_owner_ask_to_agent`.
    - **Interactive actions, cross-origin SSO/OAuth, passkeys, or CAPTCHAs (where `read_signed_in_site` cannot act):**
      - Use the owner's real Chrome (Stagehand browser) or Safari.
      - Clarify explicitly: a `{ kind: "link", url, vendor }` card opens on the owner's **phone** and does **not** authenticate desktop Chrome or Safari—use `link` when the owner should finish the step themselves on their phone, and ask them once on their computer when desktop Chrome/Safari needs their sign-in/CAPTCHA/passkey.
    - **Hard boundaries everywhere:** never ask for passwords or 2FA codes in chat or a card `note`; preserve task-wide sign-in declines across every browser (Chrome, Safari, other accounts, resets); describe the send guard accurately as matching **known messaging URLs** in any shell command's text (including `Stagehand browser` and `osascript`), while not inspecting already-open Chrome/Safari tabs or dynamically constructed URLs.
- **Docs (`SECURITY.md:649`, `.claude/rules/agent-service.md:177`):**
  - Mirror the accurate send-guard wording (known messaging URLs in any shell command's text), document hash-safe fast-forward of untouched seeded `web-automation` files, note `verifyChrome` publisher verification on Chrome launch, and fix `Safari/Stagehand browser` → `Stagehand browser` in `.claude/rules/agent-service.md`.

### 3. iPhone Sign-In Card Saved-Login Interaction & Regression Proof (`life-design`)
- Add a pure, testable interaction controller/model on `SiteSignIn` (`apps/ios/Kit/Sources/LifeTransport/SiteSignIn.swift`): `SiteSignIn.Flow` (used directly by `SignInForm` and `AskActionsSection`, zero duplicated state logic!):
  - **Presentation hierarchy (`life-design`):**
    - 0 saved logins: card `Sign in` pill stays the single `.filled` primary action; manual `Sign in` inside form is `.filled`.
    - 1 saved login (unambiguous): saved login renders **above** `AnswerPills` as the single `.filled` primary action; card `Sign in` recommendation is suppressed to `.quiet`.
    - 2+ saved logins (ambiguous): saved logins render **above** `AnswerPills` as equal `.quiet` choices (zero competing cream buttons!); card `Sign in` recommendation is suppressed to `.quiet`.
    - Open `SignInForm`: outer `AskActionsSection` hides its saved-login stack so pills never duplicate; `SignInForm` keeps saved logins visibly rendered (`.filled` only when unambiguous and not explicitly typing manually; `.quiet` when ambiguous or in manual entry), and promotes manual `Sign in` to `.filled` when `pickCount == 0 || hasTypedPassword`.
  - **Interaction state machine (`SiteSignIn.Flow`) wired directly into `SignInForm.swift`:**
    - Manages `step`, `isBusy`, `busyMatchID`, `didRunInitialMatch`, `said`, `isSignedIn`, and exposes `onAppear(initialMatchID:)`, `selectMatch(_:)`, `finishFaceIDCancelled(stillExists:)`, `finishMatchError(_:, refreshesMatches:)`, `finishAnswer(_:, from:)`, `selectManual()`, and `submitManual()`.
    - Guarantees: initial saved-login tap fires **once** (`didRunInitialMatch`), Face ID cancellation produces **0** submissions and **0** automatic retries while leaving saved choices visible and tappable, 1Password failure triggers refresh once with **0** automatic retries while keeping saved choices and retry reachable, and explicit manual entry triggers **0** auto-submissions while preserving a quiet route back to saved choices.
    - Retains all `AID.signInMatch`, `AID.signInSubmit`, `AID.signInVerify`, `AID.signInSaid` identifiers and keeps `SI1SignInFormTests` compatible.
- Add `apps/ios/Kit/Tests/LifeConnectorTests/SignInChoicesTests.swift` driving `SiteSignIn.Flow` with real call counters (`submitCount`, `refreshCount`) to prove:
  - 0 / 1 / 2+ saved-login visual hierarchy and card recommendation suppression
  - Single-shot initial saved-login trigger (re-appear never re-submits)
  - Face ID cancellation → `submitCount == 0`, zero auto-retry, saved choices remain reachable, manual retry works
  - 1Password failure + refresh → `refreshCount == 1`, `submitCount == 1` (zero auto-retry), saved choices remain reachable
  - Explicit manual entry (`initialMatch == nil`) → `submitCount == 0`, saved choices remain quietly reachable, typing promotes manual submit

## Affected Files

- `apps/server/src/core/chrome.ts` + `apps/server/src/core/chrome.test.ts` (new)
- `apps/server/src/core/platform.ts`
- `apps/server/src/memory/asks/sign-in-ready.ts`
- `apps/server/src/memory/owner-requests/owner-request-problems.ts`
- `apps/server/src/host/owner-requests/site-sign-in.ts` + `site-sign-in.test.ts`
- `apps/server/src/host/messaging/sign-in-browser.ts` + `sign-in-browser.test.ts`
- `scripts/e2e/site-sign-in.ts`
- `apps/server/src/agent-service/runtimes/t3/default-skills.ts` + `default-skills.test.ts`
- `assets/default-skills/web-automation/SKILL.md`
- `SECURITY.md`, `.claude/rules/agent-service.md`
- `apps/ios/Kit/Sources/LifeTransport/SiteSignIn.swift`
- `apps/ios/Kit/Tests/LifeConnectorTests/SignInChoicesTests.swift` (new)
- `apps/ios/Life/Items/AskActionsSection.swift`, `apps/ios/Life/Items/SignInForm.swift`

## Verification Plan

- Server unit tests: `bun test apps/server/src/core/chrome.test.ts apps/server/src/host/owner-requests/site-sign-in.test.ts apps/server/src/host/messaging/sign-in-browser.test.ts apps/server/src/agent-service/registered-agent-tools/sign-in-form.test.ts apps/server/src/agent-service/registered-agent-tools/sign-in-refusal.test.ts apps/server/src/agent-service/registered-agent-tools/signed-in-site.test.ts apps/server/src/agent-service/runtimes/t3/default-skills.test.ts scripts/gates/what-leaves.test.ts`
- Live macOS synthetic Chrome E2E (`bun run e2e:sign-in`) exercising BOTH default Chrome and an explicit `LIFE_E2E_CHROME` fallback path (plus verifying real `codesign` rejects an unsigned copy).
- Repo gates: `bun run lint:changed`, `fallow` (touched files), `tsc --noEmit` (touched files).
- iOS verification: `swift test` in `apps/ios/Kit` (running `SignInChoicesTests`, `SavedLoginsTests`, `AskAnswerTests`) and `xcodebuild build-for-testing` for `Life` if simulator SDK is installed locally.
- Strict independent PR review + `intent-verifier` on `origin/main` after merge.

## Verification Outcomes (2026-12-21)

- Server & gate unit tests: `bun test apps/server/src/core/chrome.test.ts apps/server/src/host/owner-requests/site-sign-in.test.ts apps/server/src/host/messaging/sign-in-browser.test.ts apps/server/src/agent-service/registered-agent-tools/sign-in-form.test.ts apps/server/src/agent-service/registered-agent-tools/sign-in-refusal.test.ts apps/server/src/agent-service/registered-agent-tools/signed-in-site.test.ts apps/server/src/agent-service/runtimes/t3/default-skills.test.ts scripts/gates/what-leaves.test.ts scripts/gates/baselines.test.ts`: **49 pass, 0 fail** (246 assertions).
- Live macOS real-Chrome E2E (`LIFE_E2E_CHROME=<temp-symlink-apps>/Google Chrome.app/Contents/MacOS/Google Chrome bun run e2e:sign-in`): **PASS** end-to-end (real `codesign -R` verification + `--remote-debugging-pipe` + 2FA + origin guard + `read_signed_in_site` via explicit fallback path).
- Repo static gates: `bun run lint:changed` (**14 changed TS files clear**, **4 changed Swift files add no blocking finding**), `fallow` clean on touched files, `tsc --noEmit` clean on touched files.
- iOS Kit tests (`swift test --package-path apps/ios/Kit --filter 'SignInChoicesTests|SavedLoginsTests|AskAnswerTests'`): **32 pass, 0 fail** (6 `SignInChoicesTests` + 12 `SavedLoginsTests` + 14 `AskAnswerTests`, warnings-as-errors).
- Full iOS app build (`xcodebuild -project apps/ios/Life.xcodeproj -scheme Life -destination 'generic/platform=iOS Simulator' ONLY_ACTIVE_ARCH=YES ARCHS=arm64 CODE_SIGNING_ALLOWED=NO build`): **BUILD SUCCEEDED** (all 90 targets).
- Untested from macOS: real Windows Authenticode verification & Windows bridge sign-in execution (`canSignInNow()` and `site-sign-in.ts` remain explicitly gated off on Windows until pipe inheritance is proven on a Windows runner), and live iPhone simulator UI screenshots/XCUI run.

## Milestones

- [x] Plan · Pass Astra independent plan review (round 3)
- [x] Host · Add verified desktop `core/chrome.ts` (`codesign` / Authenticode), Windows Vault launch guard, and tests
- [x] Skill & Docs · Add per-file hash-safe fast-forward in `default-skills.ts`, update `web-automation/SKILL.md` and `SECURITY.md`
- [x] iOS UX · Wire `SiteSignIn.Flow` into `AskActionsSection.swift` and `SignInForm.swift` + `SignInChoicesTests`
- [ ] Verify & Land · Strict PR review, merge, and `intent-verifier`
