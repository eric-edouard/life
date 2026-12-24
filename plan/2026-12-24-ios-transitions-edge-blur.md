# Default Native iOS Zoom Transitions, Scroll Edge Blur & Fixed Headers [DONE]

Created: 2026-12-24
Updated: 2026-12-24
Branch: `t3/ios-zoom-origin-repair`
Outcome: Landed across PR #5447 (edge blur defaults, opaque SheetFill removal, inline headers, fullScreenCover/ForwardSheet zoom, 3 `ast-grep` rules), PR #5454 (`ZoomOrigin` compile-time requirement across `OutsideThreadDoor` and Settings/Messaging/Root zoom sources), and this follow-up repair (removing the last `= .system` default on `door.fix` and wiring remaining direct buttons on `SettingsAlertCard`, `HeyLifePage`, `PairPage`, `AILimits`, and `SettingsSectionPage`).
Work-Outcome: Every user-tapped iOS screen transition uses native `.navigationTransition(.zoom)` (enforced at compile time via `ZoomOrigin`), every vertical `ScrollView`/`List` screen has native `.scrollEdgeEffectStyle(.soft, for: .vertical)` (including sheets without an opaque top bar), and `ast-grep` guards block regressions to hard/disabled scroll edges, bare `NavigationLink`, `.large` collapsible titles, or `hidesBarsOnSwipe`.

## Objective

Make native zoom transitions, native soft scroll edge blur, and non-disappearing inline headers the enforced defaults across `apps/ios/`, and fix every existing offender found in the audit.

## Delivery Plan (2 PRs)

### PR 1 (`t3/ios-transitions-edge-blur`): Edge blur defaults, sheet top bar, inline headers, fullScreenCover/ForwardSheet zoom, and `ast-grep` guards

1. **Default soft scroll edge blur & remove opaque sheet top bar:**
   - Apply `.scrollEdgeEffectStyle(.soft, for: .vertical)` at the top-level containers (`OverlayPage` and `ModalLevel` `.sheet`/`.fullScreenCover` content in `apps/ios/Life/Root/OutsideThread.swift`) so every hosted `ScrollView`/`List` inherits it without per-screen duplication.
   - Explicitly add `.scrollEdgeEffectStyle(.soft, for: .vertical)` on vertical `ScrollView` screens rendered *outside* `OverlayPage`/`ModalLevel`:
     - `apps/ios/Life/Onboarding/Day/DayPage.swift` (`DayPage`)
     - `apps/ios/Life/Field/DictationPreview.swift` (`DictationPreview`)
     - `apps/ios/Life/Messaging/MessageFocus.swift` (`MessageFocus`)
     - `apps/ios/Life/Messaging/TranslationReview.swift` (`TranslationReviewOverlay`)
     - `apps/ios/LifeUI/DraftView.swift` (`Recipient` mini-chat)
     - `apps/ios/NotificationContent/NotificationCardView.swift` (`NotificationCardView`)
   - In `apps/ios/Life/DesignSystem/Sheets.swift`, remove `.background { SheetFill() }` from `sheetBars` top `safeAreaBar` so content softens natively under sheet headers, and delete the now-unused `SheetFill`, `EnvironmentValues.sheetFill`, and `.environment(\.sheetFill, Palette.raised)` (keeps `swift-periphery` green).
2. **Fix the 2 screens missing `.navigationBarTitleDisplayMode(.inline)`:**
   - `apps/ios/Life/DesignSystem/Catalog/CatalogGallery.swift:47` (`Component gallery` root `List`)
   - `apps/ios/Life/Settings/DiagnosticsView.swift:171` (`CaptureDump`)
3. **Zoom on `.fullScreenCover` & `ForwardSheet`:**
   - In `apps/ios/Life/Root/OutsideThread.swift` (`ModalLevel`), apply `.navigationTransition(.zoom(sourceID: id, in: zoom))` on `.fullScreenCover` when `shown.zoomFrom` is present (matching `.sheet`).
   - In `apps/ios/Life/Messaging/ForwardSheet.swift`, declare a local `@Namespace private var zoom` (since its `PageRouter` lives inside a `.sheet`), attach `.matchedTransitionSource(id: chat.into, in: zoom)` on each `NavigationLink` row, and `.navigationTransition(.zoom(sourceID: into, in: zoom))` on `ForwardStep`.
4. **Regression guards in `rules/swift/` (+ tests & snapshots in `rules/swift-tests/`):**
   - All new rule IDs use the `swift-` prefix (`swift-gates.test.ts` requirement) and include generated snapshots under `rules/swift-tests/__snapshots__/` (`ast-grep test -U`).
   - `no-hard-or-disabled-scroll-edge.yml` (`swift-no-hard-or-disabled-scroll-edge`): reject `.scrollEdgeEffectDisabled(true)` and `.scrollEdgeEffectStyle(.hard, ...)`.
   - `no-collapsible-or-hiding-header.yml` (`swift-no-collapsible-or-hiding-header`): reject `.navigationBarTitleDisplayMode(.large)` and `hidesBarsOnSwipe`.
   - `no-bare-navigation-link.yml` (`swift-no-bare-navigation-link`): reject `NavigationLink(` outside `ForwardSheet.swift` and `CatalogGallery.swift`.

### PR 2 (`t3/ios-zoom-origin-sweep`): Compile-time `ZoomOrigin` + fix all missing `zoomFrom:` tap sites

1. **Compile-time enforcement (reusing existing `pageZoomSource(zoomID(zoomScope, ...))` — no new wrapper):**
   - Introduce `ZoomOrigin` (`.from(String)` vs `.system` for non-tapped opens: push notifications, deep links, confirmations, pickers, programmatic redirects) and make `zoom:` required (no `= nil` default) on `door.open`, `door.openAsk`, `door.openFix`, `door.openSettings`, `door.openPage`, `door.openSetting`, and `door.openAISetting`.
   - Fix `openPage` (`SettingsRouting.swift:26`) and `openSettings(_ found:)` (`SettingsRouting.swift:63`) where `zoomFrom` was previously dropped on `.reconnectNetwork`, fallback `.settings(place)`, and `.computerScreen`.
   - Keep `SettingsRowButton`'s plain `open:` overload for non-navigation rows (`TodoListPage`, `ProfilePages` pickers, `PrivacyPage` `openURL`, `BackupKeyRows`, callback-forwarding rows); the compiler enforces `ZoomOrigin` on every navigation row.
2. **Sweep all remaining tap sites** (~115 sites across Messaging, Items/Cards/Profile, Thread/Root, Pendant/HeyLife, Onboarding, Settings) respecting SwiftUI & module rules:
   - `LifeUI` boundary (`DraftView.swift` `openChat`): pass `zoomFrom: String` via `@Environment(\.draftFileOpening)` (`opening?.namespace`), matching how `DraftView` already zooms files.
   - `ToolbarItem` (`ChatPageHeading.swift` / `ChatPageBar.swift:77`): attach `.matchedTransitionSource` on the `ToolbarItem` itself (matching `PhoneControls.swift:27`), never inside `ChatPageHead`.
   - `GlassEffectContainer` (`MainSessionPill.swift:53, 104`): pass `.system` (per `apps/ios/AGENTS.md`, no `.pageZoomSource` inside `GlassEffectContainer`).
   - Non-tapped opens (confirmations, pickers, deep links, push notifications, programmatic redirects), context-menu items, and callback-forwarded sub-views (`AnswerPills`, `OwnWordsList`, `NetworkList`, `ChatFilterRows`, `AboutYouProfile`, `MessageCaption`, `DayButton`) use `.system` explicitly, enforced by compile-time `ZoomOrigin`.

## Verification

- `ast-grep test` on `rules/swift-tests/` and `bun run check:sg` (`scripts/gates/swift-ast.ts`) + `bun test scripts/gates/swift-gates.test.ts`.
- Full iOS build (`bun run ios:project && xcodebuild ... build`) on the Mac mini via `~/.agents/skills/mini/mini.sh` for each PR.
- Independent PR review (`ponytail-review` + `review.md`) before each merge via `tools/merge-pr.sh`.
- Independent `intent-verifier` check on `origin/main` after both PRs land.

## Milestones

- [x] Independent plan review passes · P01
- [x] PR 1: edge blur defaults, Sheets.swift cleanup, inline headers, fullScreenCover/ForwardSheet zoom, ast-grep rules · P02
- [x] PR 1: Mac mini build, independent PR review, merge to main · P03
- [x] PR 2: compile-time ZoomOrigin + sweep all tap sites · P04
- [ ] PR 2: Mac mini build, independent PR review, merge to main · P05
- [ ] Independent intent verification on origin/main · P06
