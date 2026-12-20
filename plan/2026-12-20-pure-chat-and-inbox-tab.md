# Pure Chat Thread, Inbox Tab, and Liquid Glass Toasts [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/simplify-chat-scrolling-1
Work-Outcome: Life's main chat view is a pure, continuous bottom-anchored chat with automatic scroll-up history pagination; pending asks live in a dedicated non-sticky Inbox tab with full Undo/detail continuity; and toasts float cleanly as a single modular Liquid Glass overlay without pushing content or adding black/gradient masks.

## Goal

1. **Pure, smooth chat on the Life tab (`ThreadView`):**
   - Remove the "Hi" opening briefing block, sticky section headers, "Show N more" / "Show less", inline `brought` cards, 5-minute clean-opening reset, clock-visit marks, inline setup/voice prompts for returning users, and the manual `"Show earlier"` button.
   - Replace the competing scroll controllers with `ChatPage`'s proven SwiftUI scroll architecture: constant `.bottom` initial/alignment anchoring, `keepsBottomOnGrowth` for `.sizeChanges` (`.bottom` when at bottom or loading older history above; `.top` when scrolled up so streaming words below never shift the viewport), automatic scroll-up pagination via `read_life_conversation(before:beforeId:)`, and tokenized `position.scrollTo(id:anchor:.center)` for notification/quote jumps (so repeat taps to the same entry UUID still scroll).
2. **Dedicated, dead-simple Inbox tab (`AppTab.inbox` / `InboxTab`):**
   - Move pending asks (`now`, `questions`, `done`) and returning-user phone/voice setup prompts into a 3rd tab (`Life`, `Inbox`, `Messaging`) with Life's brand tokens, zero sticky section headers, badge count (`life.cards.waitingCount`), pull-to-refresh, and its own `NavigationStack` (`inboxPath`).
   - Retain recently settled/answered rows in place in Inbox for the current visit so the owner never loses access to **Undo**, **Rate**, or queued-answer states after answering a card.
3. **Modular Liquid Glass Toast overlay (no content pushing / no black strip / no gradient masks):**
   - Remove `shownHeight`, `shownBottom`, `clearance(above:)`, `toastClearance`, `threadTopY`, `pageTopY`, `.padding(.top, toastClearance)`, and `.fadesBelowToast(...)` everywhere (`Toasts.swift`, `ToastHost.swift`, `ThreadView.swift`, `PageShell.swift`).
   - Polish the single `Toasts` / `ToastHost` / `ToastView` engine so toasts are a pure, stackable, interactive Liquid Glass overlay (`.glassEffect(.regular.interactive(), ...)`, swipe up/sideways to dismiss, tap to expand `more`, inline action buttons, zero touch-blocking on empty space, general `.notice(String)` subject so any screen can post through one engine).

## Affected Callers & Modules

- **Wire & Transport (`apps/ios/LifeWire`, `apps/ios/Kit/Sources/LifeTransport`):**
  - `RequestThreadItem.swift` (`ThreadRead`): decode `nextEntries` (`struct NextEntries: Decodable, Equatable, Sendable { let before: String; let beforeId: Int }`) alongside `earlier`.
  - `LifeAPI.swift`: change `readLifeConversation(before:beforeId:ifNot:)` to accept `beforeId: Int? = nil` and encode arguments with a typed `Encodable` struct (so `beforeId` encodes as JSON integer, never string). Update `MCPLifeAPI` and test mocks.
- **Thread State (`apps/ios/Kit/Sources/LifeThreadState`):**
  - Replace `OpeningScreen.swift` with:
    - `CardRow.swift` (holding `CardRow` and `InboxDoneGroup` / `doneGroups`).
    - `InboxState.swift` (~50 lines): tracks the current visit's live Inbox parts (`now`, `questions`, `done`) from `ThreadRead.opening`, merging newly arriving open asks while **retaining previously shown rows that have since settled** (keeping them reopenable for Undo/Rate until `startOver()` or explicit refresh cleanup of settled items without Undo). No 5-minute clock, no `shownFrom`, no `brought`.
  - Simplify `ThreadTimeline.swift`: pure chronological turns (preserving `lateReplies`, `replyEntry` steering/shared answers, travel-day `timeZone` day boundaries) + day marks (`Today`, `Yesterday`, formatted date). No `.showEarlier`, `.opening`, `.brought`, or `.mark(.clock)`.
  - Update `LifeThread.swift`:
    - Remove `opening`, `came()`, `left()`, `takeOpening()`, `showMore()`, `showLess()`, `showEarlier()`, `reveal()`.
    - Add independent backward pagination state (`HistoryCursor(before: String, beforeId: Int?)`, `hasSeededHistoryCursor`, `hasEarlier`, `isLoadingEarlier`), seeded **once per pairing** from the first successful latest-page read (preferring `nextEntries`, else `earlier`), advanced **only** by matching-pairing history page responses, reset on `startOver()`, and **never** derived from `wire.first` (so `adoptFocusedExchange` inserting a distant old turn never corrupts the contiguous cursor).
    - Keep `keepsBottomOnGrowth = true` (set `true` during earlier-page prepend and when at bottom; `false` when user is scrolled up reading history).
    - Replace complex `ThreadScroll` with a minimal tokenized jump request (`ScrollJump(token: UUID, target: Target)` where `Target` is `.bottom` or `.entry(UUID)`) so repeat taps to the same entry UUID always trigger a jump, and remove obsolete `scroll: inout ThreadScroll` from `PushedCards.reconcile` / `ThreadRequests.reconcile` (preserving all withdrawn/held reconciliation logic).
    - In `save()`: trim only the persisted `Kept` copy (`Array(wire.suffix(Self.kept))` plus pinned exchange and matching `rowIDs`), **never** mutating in-memory `wire` or `rowIDs` so scrolled-back history remains intact.
- **Store Pagination (`apps/ios/Life/Connector/LifeStore.swift`):**
  - `refreshItemsChecked`: seed `thread.seedHistoryCursor(from: read)` once per pairing without overwriting an already-seeded/advanced cursor on subsequent foreground refreshes.
  - Add `loadEarlierThread()`: guards `hasEarlier && !isLoadingEarlier`, captures pairing generation, calls `api.readLifeConversation(before: cursor.before, beforeId: cursor.beforeId, ifNot: nil)` (omitting `ifNot`, bypassing `cards.reconcile`, never overwriting `keptRead`), adopts entries into `thread` while `keepsBottomOnGrowth = true`, advances `historyCursor`, and loops up to 10 empty 3-day windows per pull until at least one older entry is added or cursor becomes `nil` (leaving `hasEarlier = true` if cursor remains non-nil after 10 empty windows so subsequent scroll-up continues seamlessly).
- **Navigation & Messaging (`apps/ios/Kit/Sources/LifeNavigation`, `apps/ios/Kit/Sources/LifeMessaging`, `apps/ios/Life/Root/`):**
  - `AppTab.swift`: `case life, inbox, messaging`.
  - `TabbedPages.swift`: add `inboxPath`; make `fieldPages` / `askPages` / `topField` read `selectedTab == .inbox ? inboxPath : lifePath` (and keep `launchTab`'s 5-minute navigation rule intact).
  - `MessagingStore.swift`: update **both** badge checks (`follow` line 401 and `cardPushed` line 431) from `tab == .life` to `tab != .messaging` so Messaging's unread badge stays fresh on Inbox too.
  - `OutsideThread.swift`, `CompactTabBar.swift`, `CompactTabs.swift`, `RootView.swift`, `AccessibilityIDs.swift`, `Marks.xcassets`:
    - Add `tab.inbox` + `tab.inbox.outline` template SVGs matching `tab.messaging`, `AID.inboxTab`, and Inbox count badge (`life.cards.waitingCount ?? 0`) alongside Messaging's unread badge (`unreadChats`). Verify 3 compact targets (`3 * 72 = 216 pt` + badges) fit cleanly across narrow iPhone widths and Dynamic Type.
    - Contextual sends from `AskField` on an Inbox-pushed Ask/Matter/Profile call `thread.tell(...)` and `door.closeAll(in: .life)` so the user lands on the Life chat root even if `lifePath` had an existing pushed page. Preserve draft editing in place (`commitDraftEdit`), unresolved-overlay guards (`ComposerOwner`), independent back stacks, and existing push/link precedence.
- **UI Views (delegated to Opus builder after Kit groundwork lands):**
  - `ThreadView.swift`: pure chat `ScrollView` + `LazyVStack` with `.scrollTargetLayout()`, top pagination sentinel + spinner, day headers + turns + `pendingSpokenWake` + `Notices()`, calm empty state (preserving first-run `.setupInterview` prompt + `isInterviewShown` visibility + `"Later"` dismissal ONLY when `onboarding.record.isBegun && onboarding.next == .setupInterview && thread.entries.isEmpty`), constant `.bottom` initial/alignment anchoring, `keepsBottomOnGrowth` `.sizeChanges`, interactive keyboard dismissal, zero `toastClearance` / `fadesBelowToast`.
  - `InboxTab.swift`: new tab with `PageRouter(path: Bindable(door).inboxPath)`, large `.navigationTitle("Inbox")`, pull-to-refresh, plain non-sticky `ScrollView` + `VStack` showing optional `OwnerVoiceInvitation` and returning-user compact `OnboardingView(isCompactByDefault: true, isInterviewShown: .constant(false))`, then Inbox parts (`"Waiting on you"`, `"Questions"`, `"Done, or still on?"`) via `CardList` (with `"Looks done"` / `"Still open"` subsections and simple inline `"Show N more"` / `"Show less"` when >5 rows, zero sticky headers), `isInThread = false` (so Inbox row visibility never leaks into Life asks), calm `"Nothing’s waiting on you."` empty state, and `AskField` on pushed pages.
  - `Toasts.swift`, `ToastHost.swift`, `ToastView.swift`, `PageShell.swift`: remove all clearance/fade-mask pushing (`shownHeight`, `shownBottom`, `clearance(above:)`, `toastClearance`, `threadTopY`, `pageTopY`, `fadesBelowToast`, and `PageShell`'s split-pane fade + unused `isScrolled` parameter while preserving `containerSize.height` for Duo `splitHeight`), add `.notice(String)` general subject, keep `.glassEffect(.bar.interactive(), ...)` native Liquid Glass, clean hit-testing pass-through, swipe/tap/action interactions.
- **Gates, Tests, E2E & Docs:**
  - `scripts/gates/thread-covers.test.ts`: allow `Items/InboxTab.swift` in `STACKS` and `COMPACT_TABS`, update `ThreadView` children check for pure chat turns, and keep overlay/toast-host restrictions intact.
  - `scripts/gates/design-decisions.test.ts`: update `"native-soft-edges"` (remove obsolete pinned-header checks on `ThreadView`, include `Items/InboxTab`), `"home-three-parts"` (point at `Items/InboxTab`), `"chatgpt-tabs"` (include `Items/InboxTab` `CompactTabsSlot()`), and `"stacking-toasts"` (keep `.glassEffect(.bar` and assert zero `fadesBelowToast`/`toastClearance` content pushing).
  - `apps/ios/Kit/Tests/LifeConnectorTests/`: replace `OpeningScreenTests` with tests for pure `ThreadTimeline` (late replies, shared answers, travel-day boundaries), `CardRow` + `doneGroups`, `InboxState` (settled row retention for Undo/Rate), backward pagination (cursor seeded once, unaffected by foreground refresh or isolated notification `adoptFocusedExchange`, `beforeId` integer encoding, 10 empty windows keeping continuation, non-destructive disk trim preserving pinned exchange & row IDs), `TabbedPages` 3-tab paths + `fieldPages` on `.inbox`, `MessagingStore` badge on `.inbox`, and `ThreadNotificationRevealTests` (including repeat jumps to the same entry UUID).
  - `apps/ios/LifeE2E/`: update `FlowTest.swift` and affected flows (`U1`, `U2`, `KeyboardTests`, `C10`, `C11`, `C20`, etc.) for pure chat + Inbox tab and run affected E2E flows (including send + Undo).
  - `apps/ios/AGENTS.md` & `.claude/skills/life-design/SKILL.md`: update tab, thread, and toast overlay rules.

## Verification & Checks

- `swift test --package-path apps/ios/Kit --scratch-path .build/kit`
- `bun test scripts/gates/thread-covers.test.ts scripts/gates/design-decisions.test.ts scripts/gates/brand.test.ts scripts/gates/design-system.test.ts`
- Debug & Release simulator builds (`xcodebuild` Debug + Release `generic/platform=iOS Simulator`)
- Affected E2E flows (`bun run e2e:phone ...` including send + Undo, keyboard, and notification reveal)
- Live iOS Simulator visual verification (light + dark, via `device_open` + `device_screenshot`):
  - Pure chat thread: no "Hi" block, no "Show earlier", bottom-anchored, scroll-up pagination + streaming + foreground refresh + isolated notification turn without losing visible row or intervening history.
  - Inbox tab: clean non-sticky sections, badge counts, opening/answering an Ask, Undo path preserved, calm empty state.
  - Toasts: floating Liquid Glass overlay over content (zero black strip, zero content shift, zero gradient mask, stackable & dismissible).

## Milestones

- [x] Plan review passes · M1
- [x] Kit groundwork: wire pagination, pure `ThreadTimeline`, `InboxState`, `LifeNavigation` 3-tab state, `MessagingStore` badge · M2
- [x] UI build (Opus): `ThreadView`, `InboxTab`, `RootView`/`CompactTabBar`, Liquid Glass `ToastHost`/`ToastView`/`PageShell` · M3
- [x] Gates, Kit tests, E2E updates & runs, docs · M4
- [x] Simulator visual verification (light + dark) & independent PR review · M5

## Outcome

- **Delivered on PR #4025:** pure continuous bottom-anchored chat (`ThreadView`) with automatic backward pagination (`read_life_conversation(before:beforeId:)`), dedicated non-sticky `Inbox` tab (`AppTab.inbox` / `InboxTab`) with Undo/Rate continuity and tab-preserved draft edits + Matter holds, and pure-overlay Liquid Glass toasts with all content-pushing clearance and fade masks removed.
- **Verification:** 88/88 design & cover gates passing (`thread-covers`, `design-decisions`, `brand`, `design-system`), 60/60 targeted Kit unit tests passing (including pagination cursor continuity, stale-response discard, actionable Undo/Rate retention, concurrent streaming scroll anchor, and draft/hold tab-switch survival), Debug & Release iOS Simulator builds passing, Dark & Light simulator visual checks verified on iPhone 18 Pro, and independent PR review (`codex:gpt-6.3-astra`) PASS on `4d1b2e9051`.
- **Inherited failures noted (pre-existing on `main`, untouched):** 2 `ThreadAdoptTests` (`activityID`) failures in full `swift test`; E2E harness fixture collisions in `C1`/`KeyboardTests`.
