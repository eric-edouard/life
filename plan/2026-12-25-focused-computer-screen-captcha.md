# Focused Computer Screen for CAPTCHAs & Desktop Steps [DONE]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/captcha-assistance-plan
PRs: https://github.com/eric-edouard/life/pull/5742
Work-Outcome: An agent stuck on a CAPTCHA or desktop browser check can open the owner's phone straight onto the zoomed-in widget in one tap, let the owner solve it with full multi-touch pan/zoom, and finish via 1-tap Done or automatic dismissal when the agent sees it clear.

## Goal & Observable Success

Upgrade Life's existing `showsComputer` card flow across server, iOS, Android, and the bundled `web-automation` skill so CAPTCHAs, 2FA prompts, passkeys, and desktop approvals feel native on a phone instead of cramped on a full desktop monitor:

1. **Focused viewport (`computerFocus`)**: A `showsComputer` option may carry an optional normalized screen rectangle (`{ x, y, width, height }`, `0..1` fractions of the active display, with `width > 0`, `height > 0`, `x + width <= 1`, `y + height <= 1`). Both iOS and Android raise their zoom cap from `6x` to `12x` and auto-zoom/center onto `computerFocus` as soon as the live stream starts, while keeping pinch-to-zoom, pan, drag, tap, and keyboard fully functional with zero changes to `life-screen` or `windows-screen`. Switching displays or entering `isPhoneScreen` clears/disables `computerFocus` and Refocus for that session.
2. **Direct launch from thread & push (with safe fallback)**: When an open card's sole interactive job is a `showsComputer` step (one `showsComputer` option + one plain completion option, no draft/signin/admin/multi-choice needing the card body), tapping the inline Life chat row (`ItemRow.swift` on iOS, `CardRow` in `ThreadScreen.kt` on Android) or its push notification (`RootView.swift` on iOS, `App.kt` / `CardRoute.kt` on Android) opens `ComputerScreenPage` directly in card-bound mode — **only** when the card is already loaded, `isAnswerable`, and reachable. Cold-launch push with `card == nil`, pairing mismatch, `isOutOfReach`, or already-handled cards fall back to the normal card page. Tapping the `showsComputer` button inside a card page also passes the full card-bound launch context.
3. **One-tap completion & automatic dismissal**:
   - In card-bound mode, `ComputerScreenPage` shows a compact floating Liquid Glass bar with the card's 1-line title, a **Refocus** pill (visible once panned/zoomed away from `computerFocus`), a subtle **Card** fallback button (to inspect full context if needed), and a primary **Done** pill.
   - **1-tap Done safety:** Submits through the existing `LifeStore` / `Answers` path (`cardVersion` + `answerKey`). Shows progress while in flight; on success, closes the stream, flashes calm sage `✓ Done` (~1 s), and dismisses. On error (stale `cardVersion`, out of reach, refused), stays open and surfaces the exact server reason with Retry / View Card instead of silently losing the confirmation.
   - **Live observation & close-state matrix:** While `ComputerScreenPage` is open in card-bound mode, a lightweight bounded poll (every 2 s, cancelled immediately on close/background/dismissal) refreshes the card alongside any foreground push/stream update. Behavior when the card leaves `open`:
     - `closed.withdrawn != null` (agent saw the challenge clear and withdrew its card): close stream, flash calm sage `✓ Solved` (with short `withdrawn.why` if present) for ~1.2 s, and auto-dismiss to thread.
     - `closed.answer != null` (answered elsewhere): close stream and dismiss cleanly **without** flashing `✓ Solved`.
     - `lapsed` (deadline passed): close stream and dismiss with a plain neutral notice ("Expired"), **never** `✓ Solved`.
4. **Headless boundary in `web-automation`**: Document that headless Stagehand browser is for public non-CAPTCHA reads; agents never attempt to solve or bypass CAPTCHAs themselves. When a CAPTCHA appears, reopen/use a visible Chrome window on the active display, bring it forward, optionally measure `computerFocus` with ~15% padding (never block if bounds can't be measured — submit `showsComputer: true` without it), submit the card, and watch for clearance to withdraw the card when practical.

## Consequential Decisions

- **Reuse `showsComputer` + `ComputerScreenPage` (no second streaming stack):** Tap coordinates in `ComputerScreenSurface` (iOS) and `ComputerScreenPage` (Android) are already normalized `0..1` against the whole display, so client-side auto-zoom onto `computerFocus` needs zero changes to `life-screen`, `windows-screen`, or the input wire protocol.
- **No `display` field in v1 (Ponytail ultra, resolved from plan review):** `ComputerScreen` uses platform `UInt32` (`CGDirectDisplayID` / Windows monitor ID) which a Stagehand browser browser agent cannot observe. Drop `display` in v1; assume the active/primary display where the browser window is brought forward. Switching display or `isPhoneScreen` clears focus + Refocus.
- **Raise zoom cap to `12x`:** A 300px CAPTCHA on a 2560px–3840px monitor (`width ≈ 0.08–0.12`) needs ~8–10x zoom in portrait mode; raising `maximumZoomScale` / `MAX_SCALE` from `6` to `12` frames it crisply.
- **Category A additive stored-shape change:** `computerFocus` is an optional field on `Option` (`request-submission.ts`), rejected unless `showsComputer: true` is set on the same option. `cardVersionOf` omits `computerFocus` when `undefined` so existing cards' digests stay bit-for-bit identical. Frozen v0.14 fixtures parse untouched; no migration step required.
- **Unhobbled auto-detection (agent-owned, no server CAPTCHA heuristics):** The agent knows what "solved" means for the specific page (SPA widget gone, URL changed, target visible). Reusing `withdraw` (with `why`) avoids brittle vendor-specific detectors on the server and requires zero new server endpoints.
- **Scope boundary (owner-approved 25 Dec 2026):** Desktop Chrome / Stagehand browser first; Vault `signin` headless sessions stay out of scope for this change. Direct launch from thread/push is enabled for single-step `showsComputer` cards.
- **UI/UX ownership (owner directive 25 Dec 2026):** All iOS and Android UI/UX pixel work is delegated to Claude Opus 5.6 using `.claude/skills/life-ui-ux-design/SKILL.md`; server, wire contracts, skill/docs, and integration are handled by the coordinator.

## Affected Callers & Files

- **Server & contracts:**
  - `apps/server/src/memory/owner-requests/request-submission.ts` (`ComputerFocus` schema, optional `computerFocus` on `Option`)
  - `apps/server/src/memory/owner-requests/owner-request-problems.ts` (validate `computerFocus` only on `showsComputer: true`, `x + width <= 1`, `y + height <= 1`)
  - `apps/server/src/memory/owner-requests/requests-for-owner.ts` (`OwnerAnswerOption.computerFocus` wire type + mapping)
  - `apps/server/src/memory/owner-requests/owner-request-version.ts` (include `computerFocus` in `cardVersion` digest only when present)
  - `apps/server/src/memory/owner-requests/owner-request-pages.ts` / `apps/server/prompts/ask-pages.v12.md` (`fetch("ask/options")` guidance for `computerFocus`)
  - `apps/server/src/host/http/tools/owner-request-tools.ts` (tool guidance for `computerFocus` + auto-withdraw)
  - `assets/default-skills/web-automation/SKILL.md` (headless vs visible CAPTCHA flow + optional `computerFocus` recipe + never bypass CAPTCHAs)
- **iOS (wire + UI/UX):**
  - `apps/ios/LifeWire/Sources/LifeWire/Models/RequestForOwner.swift` (`ComputerFocus` model on `Option`, direct-launch helper)
  - `apps/ios/Life/Root/OutsideThread.swift` (`.computerScreen(ComputerScreenPresentation?)` payload with optional `focus`, `cardRef`, `title`, `doneOptionId`)
  - `apps/ios/Life/ComputerScreen/ComputerScreenPage.swift`, `ComputerScreenSurface.swift` (`maximumZoomScale = 12`, auto-zoom/center onto `focus`, clear focus on display/`isPhoneScreen` switch), `ComputerScreenKeys.swift` (Refocus pill, floating card header + 1-tap Done with error handling, 2 s bounded live poll + close-state auto-dismiss)
  - `apps/ios/Life/Items/AskActionsSection.swift`, `apps/ios/Life/Items/ItemRow.swift`, `apps/ios/Life/Root/RootView.swift` (pass card context when opening `.computerScreen`; direct-launch single-step `showsComputer` cards with safe fallback when `card == nil` / unreachable / not answerable)
- **Android (wire + UI/UX):**
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/answers/RequestForOwner.kt` (`ComputerFocus` model on `Option`)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/cards/CardStanding.kt` (direct-launch helper + completion option lookup)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/screen/ComputerScreenPage.kt` (`data class ComputerScreenPage(val launch: ComputerScreenLaunch? = null) : Page`, auto-zoom/center, Refocus pill, 1-tap Done with error handling, 2 s bounded live poll + close-state auto-dismiss, clear focus on display/`isPhoneScreen` switch), `ComputerScreenHands.kt` (`MAX_SCALE = 12f`)
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/cards/RequestCard.kt`, `CardRoute.kt`, `CardExtras.kt`, `matters/MatterPage.kt`, `thread/ThreadScreen.kt`, `App.kt` (pass `ComputerScreenLaunch` + direct-launch with safe fallback)

## Milestones

- [x] Plan review · M1
- [x] Server contract, wire & web-automation skill · M2
- [x] iOS & Android wire models + UI/UX (Opus 5.6) · M3
- [x] Verification, independent PR review & landing · M4

## Checks That Would Expose a Wrong Result

1. **Server validation, digest & wire tests** (`shows-computer-option.test.ts`, `ask-kinds-wire.test.ts`, `data-migration-gate.test.ts`):
   - Rejects `computerFocus` on a non-`showsComputer` option and out-of-range coordinates (`< 0`, `> 1`, `x + width > 1`, `y + height > 1`, `width <= 0`, `height <= 0`).
   - Round-trips valid `computerFocus` through `submitOwnerRequest`, `cardVersion`, and wire JSON.
   - `cardVersionOf` backward-compatibility test: an option without `computerFocus` produces the exact same digest as before.
   - `data-migration-gate.test.ts` passes with frozen v0.14 fixtures untouched.
2. **iOS unit tests** (`LifeConnectorTests`):
   - Decodes `computerFocus` on `RequestForOwner.Option` (present and absent).
   - Pure focus-rect → `(zoomScale, contentOffset)` math frames target rect cleanly (including 12x cap, edge clamping, zero-size guard).
   - Direct-launch predicate allows single-step reachable `showsComputer` cards and falls back when `card == nil`, `isOutOfReach`, multi-choice, draft, or closed.
   - Auto-dismiss close-state mapping: `withdrawn` → `✓ Solved`, `answered` elsewhere → silent dismiss, `lapsed` → neutral notice (never `✓ Solved`).
3. **Android unit tests** (`ComputerScreenTest.kt` / `LifeWireTest.kt`):
   - Decodes `computerFocus` on `Option`.
   - Pure focus-rect → `(scale, offset)` framing math (12x cap, edge clamping, zero-size guard), direct-launch predicate + fallback, and close-state mapping (`withdrawn` vs `answered` vs `lapsed`).
   - Preserves `FLAG_SECURE` / `OutOfRecents` invariants in `ComputerScreenPage.kt`.
4. **Repo fast checks & independent PR review** before landing on `main`.
