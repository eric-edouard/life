# Plan: Global Search (Version A — Morphing Composer, Detached Button, iPhone + Duo)

**Date:** 2026-12-25  
**Design:** [docs/design/2026-12-25-global-search/index.html](../design/2026-12-25-global-search/index.html) (Owner picked Version A: morphing composer + detached Liquid Glass search button, catering for both standard iPhone and iPhone Duo).

> **As built (25 Dec 2026):** the field is the system's own (`.searchable`), not `AskComposer`, over the app's own chat
> rows; the page takes its tab's place at once, a result zooms out of its row and Back finds the same results. The
> sections on the morphing composer below are superseded. Android has no global search yet.

## Goal

Give the owner instant, context-aware global search across Life from both the **Life** and **Messaging** tabs:
- **0 ms on-device (Tier 0):** People/Orgs (`PartyBook`), Chats (`ChatListStore`), active Matters (`ReadStore<Matter>`), loaded Life thread turns (`LifeThread`), and Settings (`SettingsFind`). Works offline / when Mac is unreachable.
- **~150 ms Mac fast FTS (Tier 1):** Structured owner-only server read (`search_phone`, `tier: "fast"`) over `chat-search.sqlite` (all messaging history, sharing `messaging-tools.ts`'s full hidden-chat/person/sender/message filter) and full Life conversation history (`readLifeConversation`, excluding deleted turns).
- **~1 s Mac deep search (Tier 2):** Structured server read (`search_phone`, `tier: "deep"`) over pendant spoken transcripts (`searchVoice`, skipped when `isSourceHidden("voice")`, filtered by `deletionsNow()`, bounded 5 s timeout) and memory/meaning hits via existing filtered search doors.
- **Tier 3 escalation:** Bottom row `"Ask Life about '<query>' ↗"` pops Search, switches to `.life`, and calls `LifeThread.tell`.

## Server Contract (`apps/server`)

Add one owner-only read tool `search_phone` in `apps/server/src/host/http/tools/memory-read-tools.ts`:
- `isHisOnly: true`, `surfaces: ["connector"]` (never `"reads"`).
- **Input:** `{ query: z.string().max(500), tier: z.enum(["fast", "deep"]), limit: z.int().min(1).max(30).optional() }`
- **Output:** `{ tier: "fast" | "deep", hits: PhoneSearchHit[], notices?: string[] }`
  - `kind: "message"`: `{ kind, id, source, chatId, chatTitle, sender?, snippet, at, messageId }` — uses shared filtered chat-search helper extracted from `messaging-tools.ts` (`readFold()`, `isEntryHiddenInLife`, `isGroupSenderHidden`, `fold.marks[ref]?.hidden`, `deletionsNow`).
  - `kind: "life_turn"`: `{ kind, id, title, snippet, at, turnId }` — matches over `readLifeConversation({ isHisPhone: true })` excluding deleted entries (`isGoneOf`).
  - `kind: "screen"`: `{ kind, id, title, snippet, at, appName, screenRef }` from the words seen on his computer's screen: exact in `fast`, by meaning in `deep`, one row per `id`. A tap asks Life about `screenRef`.
  - `kind: "transcript"`: `{ kind, id, conversationId, title, snippet, at, firstTurn, lastTurn }` — from `searchVoice` (skipped if `isSourceHidden("voice")`, filtered by `deletionsNow()`), degrades gracefully with a notice if voice server is unreachable/slow.
- **Gate registrations:**
  - `scripts/gates/tool-files.test.ts` (`TOOL_DOMAINS["memory-read-tools.ts"]`)
  - `apps/server/src/host/http/tools/reads-cannot-write.test.ts` (`EXAMPLES`: `["search_phone", { query: "dinner", tier: "fast" }]`)
  - `scripts/gates/wire-fixtures.test.ts` (`APPLE_CLIENT_TOOLS` + `expectWire("search_phone...", ...)` fixture)
  - `apps/server/src/agent-service/server-enums.test.ts` (`ENUMS` for `PhoneSearchKind`, `PhoneSearchTier` → `fixtures/wire/life/server_enums.json`)

## iOS Wire & Kit (`apps/ios/LifeWire`, `apps/ios/Kit`)

1. **`apps/ios/LifeWire/Sources/LifeWire/PhoneSearch.swift`:** `Codable`, `Sendable`, `Equatable` types (`PhoneSearchReply`, `PhoneSearchHit`, `PhoneSearchTier`, `PhoneSearchKind` with `UnknownTolerant` mirrored in `LifesEnumsTests.swift`).
2. **`apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift`:** `searchPhone(query:tier:limit:)`.
3. **`apps/ios/Kit/Sources/LifeNavigation/Navigation/GlobalSearch.swift`:** Pure Tier 0 matching, origin-biased section ordering (`.messaging` puts Chats & Messages first; `.life` puts People, Chats, Matters, Life, Transcripts, Settings), non-jumping progressive merge + dedupe, and unit tests in `KitTests`.

## iOS App (`apps/ios/Life`)

1. **Entry points (iPhone + iPhone Duo):**
   - **Standard iPhone (`CompactTabs.swift`):** Detached round Liquid Glass `🔍` button (`Glyph(.search)`) to the right of `CompactTabBar`, opening `door.open(.search(.init(origin: door.selectedTab)), zoom: .of("search.compact"))` (no zoom source inside `GlassEffectContainer`).
   - **iPhone Duo (`PhoneControls.swift`):** When `rail != nil`, add `SearchButton` below Settings (preserving Pendant above Settings) with `ToolbarSpacer(.fixed, placement: .topBarTrailing)`, `.matchedTransitionSource` on `ToolbarItem`, and `.prefersVerticalRail()`.
2. **Navigation (`OutsideThread.swift`, `MessagingTab.swift`):**
   - Add `case search(SearchPresentation)` (`origin: AppTab`, `isPushed = true`, `isFieldPage = false`, `hidesTabs = true`).
   - In `MessagingTab.swift`, skip `tabRoom` when `page.what.hidesTabs` is true while keeping the exact `destination.safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { tabRoom }` line for `thread-covers.test.ts`.
   - When tapping any hit, pop `.search` from its origin tab before `door.open` (or swap on same tab) so `.search` is never stranded on `lifePath` or `messagingPath`.
   - Destinations: People → `.profile`; Chats/Messages → `.chatPage` (with `messageId` highlight); Matters → `.matter`; Settings → `door.openSettings`; `life_turn` → pop to `.life` and scroll to loaded turn (or ask Life with context if older); `transcript` → pop to `.life` and open via Ask Life / evidence (no dead taps).
3. **Morphing Composer (`AskComposer.swift`, `Life/Search/`):**
   - Add minimal single-line search support to `AskComposer` (`isSearchMode: Bool = false`, `onCloseSearch: (() -> Void)? = nil`): stays single-line when focused (never drops the magnifying glass to a second row), uses `.submitLabel(.search)` + `.onSubmit`, keeps `FieldDictationRun` voice search, and shows a round `✕` clear/close key cleanly.
   - Add `apps/ios/Life/Search/` (`SearchPage.swift`, `SearchStore.swift`) and register `"Search"` in `scripts/gates/ios-folder-references.json` (and in `"Root"`).
   - Strict token discipline: one non-private `View` per file, zero raw spacing/opacity/color/`withAnimation`/`ProgressView` literals (`Metrics`, `Palette`, `Motion.animate`, `Spinner`).

## Verification

1. Server tests & gates: `phone-search-tools` tests + `reads-cannot-write.test.ts`, `server-enums.test.ts`, `tool-files.test.ts`, `tool-names.test.ts`, `wire-fixtures.test.ts`, `swift-enums.test.ts`, `hidden-sources.test.ts`, `thread-covers.test.ts`, `imports.test.ts`, `brand.test.ts`, `ios-folders.test.ts`, `LIFE_LISTED=1 bun test scripts/gates/design-system.test.ts`.
2. Kit tests + iOS Debug & Release Simulator build on **Mac mini** (`mini` skill).
3. Independent PR review via `model-router` (`--task review`) before landing on `main`.
