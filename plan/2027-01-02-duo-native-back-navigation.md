# iPhone Duo Native Sidebar Back & Close Navigation [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/duo-native-back-navigation, t3/duo-native-back-navigation-pr2, t3/duo-nav-computerscreen-e2e-fix
PRs: #7076 (merged), #7102 (merged), E2E test fix pending

Work-Outcome: Every screen on iPhone Duo with a right vertical sidebar (`foldedDuo` and `openSideways`) places its Back and Close controls in the native right vertical rail with zero on-screen duplicates, while standard iPhone, unfolded Duo portrait (`openUpright`), and Mac keep their existing patterns with zero layout shifts.
Work-Outcome: A single shared navigation-chrome abstraction and structural gate prevent future screens from drawing on-screen Back/Close controls on iPhone Duo.

## Goal

Audit every screen, sheet, and full-screen cover in `apps/ios/Life` for Back or Close controls that appear on-screen instead of in the iPhone Duo's native right vertical sidebar (`hasTrailingSideBar == true`, i.e., `foldedDuo` and `openSideways`), unify them under one small shared abstraction, and enforce it with a structural gate so future agents cannot reintroduce the mistake.

Standard iPhone (`phone`), unfolded Duo portrait (`openUpright`), and Mac (`desktop`) keep their current visual patterns with zero layout shifts.

## Exhaustive Screen Audit

### Already native on iPhone Duo right sidebar (no bug)
- Pushed `PageShell` screens: `CardFullScreenView`, `MatterFullScreenView`, `MatterHistoryView`, `ProfileFullScreenView`, `ChatInfoSheet`, `ProjectPage`
- Pushed system-bar screens: `FilePage`, `ArtifactPreviewPage`, `ArchivedChats`, `DraftLandingPage`, `PendantView` / `CapturePendantScreen`, `HeyLifePage` (pushed), `SettingsScreen` (pushed), `SettingsPageView`
- Modal sheets already using `CloseItem` in a `NavigationStack`: `SettingsScreen` (modal), `MessageVersionsSheet`, `PluginAnnotationSheet`, `LiveVoiceVoicesPage` (sheet), `CatalogGallery`
- `ChatPage` (`ChatPageBar`): already toggles `.toolbar(hasTrailingSideBar ? .visible : .hidden, for: .navigationBar)` and hides its inline Back button on rail; will adopt the shared abstraction to remove duplication.

### Broken on iPhone Duo (on-screen Back/Close instead of right vertical sidebar)
1. **`PluginChatPage`** (`apps/ios/Life/Thread/PluginChatPage.swift`): pushed on `lifePath`, yet unconditionally calls `.toolbar(.hidden, for: .navigationBar)` + `.navigationBarBackButtonHidden()`, draws a custom on-screen `Glyph(.back)` button, and defines a local `hasTrailingSideBar` (`phoneLayout == .foldedDuo && rail == .trailing`) that misses `.openSideways`.
2. **`SheetHeader` & ~38 modal sheets** (`apps/ios/Life/DesignSystem/Sheets.swift` + 40 caller files): `SheetHeader` unconditionally calls `.toolbar(.hidden, for: .navigationBar)` and draws an inline `clearClose(close)` button on-screen; most callers are also not wrapped in a `NavigationStack` (`SheetRouter`).
3. **`OwnerVoiceClipsSheet`** (`apps/ios/Life/Settings/OwnerVoiceClipsSheet.swift`): has a redundant `.toolbar(.hidden, for: .navigationBar)` on top of `SheetHeader`.
4. **`OpenRouterModelPickerSheet` / `OpenRouterModelDetailView`** (`apps/ios/Life/Settings/Areas/OpenRouterModelPickerSheet.swift`): simulates detail navigation with `if let detail = inspected`, hides the nav bar, and draws custom on-screen `Glyph(.back)` and `Glyph(.close)` buttons.
5. **`VoiceNamePickerSheet`** (`apps/ios/Life/Items/VoicesFullScreenContent.swift`): draws a custom on-screen `Glyph(.close)` button inside an `HStack` with no `NavigationStack` or `CloseItem`.
6. **`PairOtherOptionsSheet`** (`apps/ios/Life/Onboarding/PairOtherOptionsSheet.swift`): places `SheetHeader` directly inside a `VStack` with no `NavigationStack` or `sheetBars`.
7. **`OnboardingFlowView`** (`apps/ios/Life/Onboarding/OnboardingFlowView.swift`): draws a custom on-screen `Glyph(.back)` button (acting as Back or Close when reopened from Settings) in `topBar` with no `NavigationStack` or rail toolbar item.
8. **`ComputerScreenPage`** (`apps/ios/Life/ComputerScreen/ComputerScreenPage.swift`): `.fullScreenCover` with no `NavigationStack`, draws an on-screen `ComputerScreenKey(label: GlanceCopy.close)` in `.safeAreaBar(edge: .top)`. *(Overlaps PR #7027 — deferred to PR 2 until PR #7027 lands.)*
9. **`BrowserTurnPage`** (`apps/ios/Life/ComputerScreen/BrowserTurnPage.swift`, incoming in PR #7027): `.fullScreenCover` with no `NavigationStack`, draws on-screen `Back` and `Close` buttons in its top `HStack`. *(Deferred to PR 2 once PR #7027 merges.)*

## Proposed Abstraction & Changes

Keep the abstraction minimal and hard to misuse in `apps/ios/Shared/SheetRouter.swift`, `apps/ios/Shared/PageRouter.swift`, and `apps/ios/Life/DesignSystem/Sheets.swift`:

1. **`isInNavigationStack` + `ensuringNavigationStack()`**:
   - `SheetRouter` and `PageRouter` set `.environment(\.isInNavigationStack, true)`.
   - `ensuringNavigationStack()` wraps a view in `SheetRouter` only when `!isInNavigationStack` (prevents double-nested `NavigationStack`s and ensures callers cannot forget `.sheetStack()`).
   - **Modal boundary reset:** In PR 1, `OutsideThreadDoor` (`ModalLevel`) is mounted outside `TabView`/`PageRouter` and nested `ModalLevel(level: level + 1)` sits outside `sheetPage`'s `SheetRouter`, and `Mac/SheetEnvironment.swift` does not forward `isInNavigationStack`, so no sheet can inherit `true`. In PR 2 (when `OutsideThread.swift` is unlocked after PR #7027), explicitly attach `.environment(\.isInNavigationStack, false)` at the root of `.sheet` and `.fullScreenCover` in `ModalLevel` as permanent defense-in-depth against any future modal presented from inside a `NavigationStack`.
   - Note on `FittedSheet`: `.sheetScroll`/`.sheetBars` sit *inside* `.fittedSheet()` (same nesting order already proven by `MessageVersionsSheet` and `PluginAnnotationSheet`), so `onScrollGeometryChange` continues to drive fitted detents cleanly.

2. **Compile-time safe `SheetHeader` + `sheetBars` / `sheetScroll`**:
   - Remove `.toolbar(.hidden, for: .navigationBar)` from `SheetHeader.body` so `sheetBars` is the single owner of navigation bar visibility. Keep `SheetHeader` `View`-conforming (hiding `clearClose` when `hasTrailingSideBar` is true) so `CatalogAdditionalSamples.swift` continues to compile and preview cleanly.
   - Replace the generic `<Head: View>` overloads of `sheetBars` and `sheetScroll` with concrete `head: () -> SheetHeader?` overloads so no caller can pass a custom `HStack` with hand-rolled Back/Close buttons.
   - **Keep bottom `safeAreaBar` inside `NavigationStack`:** `sheetBars(head:buttons:)` attaches both the bottom bar (when provided) and the top bar / `.toolbar` *before* wrapping once in `ensuringNavigationStack()` (never chaining `.safeAreaBar(edge: .bottom)` outside `ensuringNavigationStack()`).
   - Update `UnlockSheet.swift` and `SettingsAskScreen.swift` (the only two callers that chained `.safeAreaBar(edge: .bottom)` after `.sheetBars`) to attach their bottom `.safeAreaBar(edge: .bottom)` *before* `.sheetBars { SheetHeader(close: close) }`, keeping their bottom composer/field inside the `NavigationStack` and preserving soft scroll-edge blur and `FittedSheet` detent measurement.
   - Inside `sheetBars`:
     - `.toolbar(hasTrailingSideBar && header != nil ? .visible : .hidden, for: .navigationBar)` — guarantees `OwnerVoiceClipsSheet` hides the bar cleanly when `topBar` returns `nil` in `.finishing` / `.finished`.
     - When `hasTrailingSideBar == true` and `let header`: attaches `.toolbar { CloseItem(close: header.close) }` on the `NavigationStack`'s root view (native `Button(role: .close)` on Duo's right vertical sidebar), and only emits `.safeAreaBar(edge: .top)` if `header.title != nil` (title text only, zero empty top space when `title == nil`).
     - When `hasTrailingSideBar == false` and `let header`: draws the existing `SheetHeader` in `.safeAreaBar(edge: .top)` (pixel-identical on standard iPhone, unfolded Duo portrait, and Mac).
   - Extend `CloseItem` with optional `accessibilityID: String? = nil` for covers/tests that assert a specific `AID.*`.
   - Add sibling `RailBackItem` (`ToolbarContent`) for non-stack Back actions (`OnboardingFlowView` step-back, `BrowserTurnPage` history-back) that places a `.prefersVerticalRail()` Back button on Duo's right sidebar when `hasTrailingSideBar == true`.

3. **Shared custom-header pushed-page back navigation (`customHeaderBackNavigation` + `InlineBackButton`)**:
   - One `ViewModifier` + one `InlineBackButton` view in `DesignSystem/Sheets.swift` shared by `ChatPageBar` and `PluginChatPage`.
   - On `hasTrailingSideBar == true`: `.toolbar(.visible, for: .navigationBar)`, never calls `.navigationBarBackButtonHidden()`, `InlineBackButton` renders `EmptyView()`, and system swipe-back handles popping.
   - On `hasTrailingSideBar == false`: `.toolbar(.hidden, for: .navigationBar)`, optionally attaches `SwipesBackWithoutBar(onWillDisappear:)` (when `handlesSwipe: true`, used by `ChatPageBar`), and `InlineBackButton` renders the single shared `Glass.bar` circular `Glyph(.back)` button.
   - For `PluginChatPage`: reads `@Environment(\.hasTrailingSideBar)` (fixing `.openSideways` too), removes `.navigationBarBackButtonHidden()` and custom inline Back button, passes `handlesSwipe: false` so its existing off-rail edge `DragGesture` still routes through `back()` -> `door.keepPages(...)` -> `askToLeavePluginChat()` (not `MidScreenPop`'s direct `popViewController`), and only enables that `DragGesture` when `!hasTrailingSideBar`. On-rail, both native Back tap AND interactive system swipe-back with `asksBeforeLeaving == true` must be tested in the iPhone Duo simulator (if interactive swipe-back desyncs `UINavigationController` when `lifePath` rejects the pop, we handle it deterministically and verify in simulator!).

4. **Individual screen migrations**:
   - **PR 1 (non-overlapping with PR #7027):**
     - `Sheets.swift`, `SheetRouter.swift`, `PageRouter.swift` (fixes all ~38 `SheetHeader` sheets automatically)
     - `UnlockSheet.swift`, `SettingsAskScreen.swift` (move `.safeAreaBar(edge: .bottom)` before `.sheetBars` so it stays inside `NavigationStack`)
     - `PluginChatPage.swift` (adopts `customHeaderBackNavigation(handlesSwipe: false)` + `InlineBackButton`, reads `@Environment(\.hasTrailingSideBar)`)
     - `ChatPageBar.swift` (adopts `customHeaderBackNavigation(onWillDisappear:)` + `InlineBackButton`, drops duplicate code)
     - `OwnerVoiceClipsSheet.swift` (drops redundant `.toolbar(.hidden, for: .navigationBar)`, returns `SheetHeader?`)
     - `OpenRouterModelPickerSheet.swift`:
       - Replace `if let detail = inspected` with `PageRouter(path: $path)` where `@State private var path: [String]` is seeded from `initialInspected.map { [$0.id] } ?? []` (preserving `AIPreviews.swift` / `OpenRouterPickerDemo` with no list flash).
       - Root list uses `.sheetScroll { SheetHeader(title: job.title, close: close) }`; pushed detail (`navigationDestination(for: String.self)`) uses native navigation bar Back + `.toolbar { CloseItem(close: close) }` + `.sheetScroll { nil } buttons: { ... }` (or native ScrollView + bottom bar), with `onSelectAlternative` replacing the top element (`path[path.count - 1] = alt.id`) so Back always returns cleanly to the list.
       - Verify `.fittedSheet()` resizes smoothly on push/pop in simulator.
     - `VoicesFullScreenContent.swift` (`VoiceNamePickerSheet` adopts `.sheetBars { SheetHeader(title: "Who is this?", font: .header, close: close) }`)
     - `PairOtherOptionsSheet.swift` (adopts `.sheetBars { SheetHeader(title: PhoneCopy.pairWhereTitle, font: .header, close: onClose) }`)
     - `OnboardingFlowView.swift`:
       - Wrap body in `ensuringNavigationStack()` with `Palette.bg.ignoresSafeArea()` and `OnboardingAmbientGlow()` **inside** the root view so the stack background never obscures the glow.
       - Apply `.toolbar(hasTrailingSideBar ? .visible : .hidden, for: .navigationBar)` so off-rail (`phone`, `openUpright`, `desktop`) has zero navigation bar inset shift on `DayTrack` and `Later`.
       - On `hasTrailingSideBar == true`: when `canGoBack`, show `CloseItem(close: goBack)` (when `canClose`) or `RailBackItem(action: goBack)` on the right vertical sidebar, and hide the inline Back button in `topBar`; off-rail, render `InlineBackButton(label: canClose ? "Close" : GlanceCopy.back, action: goBack)` (preserving exact `.glassEffect(.bar.interactive(), in: .circle)`).
     - Structural gate in `scripts/gates/design-decisions.test.ts` + 1-line rule in `apps/ios/AGENTS.md`:
       - Forbid direct `.toolbar(.hidden, for: .navigationBar)`, `.toolbarVisibility(.hidden, for: .navigationBar)`, `.navigationBarHidden(`, `.navigationBarBackButtonHidden`, or hand-rolled `Glyph(.back)` navigation buttons outside `DesignSystem/Sheets.swift` (allowlisting only `MacShell.swift` `hidesFirstBack`, non-nav chevrons `QuestionsBlock`/`VoicesFullScreenContent`, and temporary PR 2 items if any).
       - Update `soft-glass-composer` (which currently checks `OnboardingFlowView` for `.glassEffect(.bar.interactive(), in: .circle)`) to verify `OnboardingFlowView` uses `InlineBackButton` (whose `.glassEffect(.bar.interactive(), in: .circle)` is checked in `Sheets.swift`), and keep `clear-nav-glass` and `chat-header-in-page` green.
   - **PR 2 (after PR #7027 lands on `main`):**
     - `OutsideThread.swift`: add `.environment(\.isInNavigationStack, false)` at the root of `.sheet` and `.fullScreenCover` in `ModalLevel`.
     - `ComputerScreenPage.swift`: wrap in `ensuringNavigationStack()`, `.toolbar(hasTrailingSideBar && outcome == nil ? .visible : .hidden, for: .navigationBar)`, `CloseItem(close: close, accessibilityID: AID.computerScreenClose)` when `hasTrailingSideBar && outcome == nil`, hide inline Close button and empty top bar on rail.
     - `BrowserTurnPage.swift`: wrap in `ensuringNavigationStack()`, `.toolbar(hasTrailingSideBar && outcome == nil && !isOver ? .visible : .hidden, for: .navigationBar)`, `RailBackItem` (when `canGoBack`) + `CloseItem(close: close, accessibilityID: AID.browserTurnClose)` on right sidebar when `hasTrailingSideBar`, hide inline Back/Close buttons while keeping centered `address` pill.
     - Tighten structural gate to cover both covers cleanly.

## Verification Plan

1. **Empirical simulator check (`iPhone Duo` & `iPhone 18 Pro`)**:
   - Verify on `iPhone Duo` in all three poses (`folded`, `open sideways`, `open upright`) AND on `iPhone 18 Pro` (standard iPhone):
     - `PluginChatPage`: native Back on right sidebar in `folded`/`open sideways`, top-left off-rail; test BOTH Back tap AND on-rail interactive system swipe-back with `asksBeforeLeaving == true` (confirming `LeavePluginChat` opens without desyncing `UINavigationController`/`lifePath`) and `asksBeforeLeaving == false` (immediate pop); check model/budget pill alignment.
     - `ChatPage`: no regression in all poses.
     - Full-height `SheetHeader` sheet (`PairPendantSheet` / `UnlockSheet`) AND `.fittedSheet()` sheet (`OpenRouterModelPickerSheet` list + pushed detail + `onSelectAlternative` + `FittedSheet` resizing, plus `VoiceNamePickerSheet` / Settings sheet) — verify iOS 27 places `CloseItem` in the right vertical sidebar, bottom bars keep soft scroll edge blur, and fitted heights stay accurate.
     - `OnboardingFlowView`: verify Back/Close sits on right sidebar in `folded`/`open sideways`, zero top shift on `DayTrack`/`Later` off-rail, and `OnboardingAmbientGlow` stays full-bleed.
     - In PR 2: `ComputerScreenPage` (from Settings + from a card) and `BrowserTurnPage` (`BT1CheckoutTests` including `FlowTest.nothingMoves`).
   - Add automated E2E UI test assertions (`DN1DuoNavigationTests`) verifying button frames sit in the right sidebar on `folded` / `open sideways` and keep their existing top positions on `open upright` / `iPhone 18 Pro`, plus inspect captured screenshots for zero layout shifts.
2. **Static & CI checks**:
   - `bun test scripts/gates/design-decisions.test.ts scripts/gates/design-system.test.ts scripts/gates/ios-destinations.test.ts scripts/gates/thread-covers.test.ts`
   - Simulator Debug + Release build (`xcodebuild`) and `swift test --package-path apps/ios/Kit`
   - Hosted CI `group=static` on PR head before merge.
3. **Delivery & reporting**:
   - Land PR 1 as soon as verified and reviewed; land PR 2 once PR #7027 is on `main`.
   - Wait until the build containing the fixes is installed on the owner's iPhone (`tools/release-main.sh status`) before reporting back in Life with the complete list of screens found, which are fixed, and the version containing them.

## Milestones

- [x] Plan review · M01
- [x] PR 1: Shared Duo navigation abstraction, non-overlapping screens & gate · M02
- [x] PR 1: Simulator verification on iPhone Duo (folded/unfolded) & iPhone 18 Pro · M03
- [x] PR 1: Review, CI & merge to main · M04
- [x] PR 2: ComputerScreenPage & BrowserTurnPage after PR #7027 lands · M05
- [x] PR 2: Simulator verification, review, CI & merge to main · M06
- [ ] Verify installed iPhone version & report back in Life · M07
