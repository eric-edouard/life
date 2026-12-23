# Plan: Persisted Height Cache + Native Deep Links + Verbatim Proof & Pendant Audio [DONE: #4592]

**Goal:** Make Life's generative UI feel 100% native, zero-shift, and two-way blended with deterministic ground truth across three cohesive, minimal tracks (`ponytail` ultra + `$unhobble`).

---

## Track 1 — Persisted Per-Width Height Cache (Zero Scroll Shift + iPhone Duo)

**Problem:** `RichVisualHeightCache` is memory-only, `RichVisualView.containerWidth` hardcodes `350` on frame 1, and `measuredHeight` can pin a stale fallback height across width/Dynamic Type changes.

**Design:**
1. Add `RichVisualHeightStore` in `apps/ios/Kit/Sources/LifeNavigation/Navigation/RichVisualWebKit.swift` (`@MainActor`, pure, testable under `swift test`):
   - Persists a bounded LRU list (`maxEntries = 300`) of `{ key, digest, height }` to `Caches/rich-visual-heights.json` (atomic write, ~500 ms debounce, injectable `fileURL` for tests). Zero HTML or PII on disk; `Caches/` is backup-excluded.
   - Keys entries by `"\(digest):\(widthBucket):\(dynamicType)"` (16-char SHA-256 hex digest + 16 pt width bucket + Dynamic Type). Fallback lookup derives from the same bounded 300-entry LRU (no unbounded secondary dictionary).
   - Tracks `lastKnownWidth: CGFloat` (default `350`, updated on every positive `.onGeometryChange`) as an initial hint for `LazyVStack` remounts.
   - Exposes `exactHeight(for key: String) -> CGFloat?` separately from `height(for key: String, digest: String) -> CGFloat?` (exact first, then bounded fallback).
2. Wire `RichVisualView` (`apps/ios/Life/Blocks/RichVisualView.swift`) to `RichVisualHeightStore.shared`:
   - Initialize `containerWidth` from `RichVisualHeightStore.shared.lastKnownWidth`.
   - Never copy a cross-width fallback into `measuredHeight`: initialize `measuredHeight = store.exactHeight(for: cacheKey)`.
   - Reconcile `measuredHeight = store.exactHeight(for: cacheKey)` whenever `widthBucket` or `dynamicTypeSize` changes (so folding/unfolding on iPhone Duo or changing Dynamic Type immediately switches to that posture's exact cached height — or `nil` to re-measure — instead of keeping the old posture's height pinned).
3. Unit tests in `RichVisualWebKitTests.swift`: cold-launch persistence round-trip, 300-entry LRU eviction (including fallback eviction), folded vs unfolded width-bucket separation + posture-change reconciliation, and corrupt-file resilience.

---

## Track 2 — Standardized In-HTML Deep Links (`.ref` / `.ref-row`) + `person:` Refs

**Problem:** Trusted `<a href="life:...">` routing already works end-to-end (`RichVisualWebKit` → `URL.lifeOpen` → `RootView.open` / `AnswerView.handleLink`), but `brandCSS` only styles bare `<a>`, and `allowedMatterRefsOf` omits canonical `person:<id>` refs from the Matter.

**Design:**
1. **`RichVisualWebKit.brandCSS` (`RichVisualWebKit.swift`):** Add two minimal zero-border link primitives (preserving trusted-click `.defaultClient` + server `allowedRefs` validation untouched):
   - `.ref` — inline pill chip (`background: var(--tint)`, `color: var(--fg)`, `border-radius: 999px`, subtle `↗` suffix, `:active` opacity feedback).
   - `.ref-row` — full-width `min-height: 44px` tappable list row (`background: var(--tile)`, `border-radius: var(--control-radius)`, flex space-between, `:active` opacity feedback).
2. **Expose canonical `person:` refs in Matter visuals (`apps/server/src/memory/matters/matter-visual-cache.ts`):**
   - Reuse `matterPeopleOf` from `apps/server/src/memory/matters/matter-steps.ts` on `MatterView`'s top-level `owedTo`, `waitingOn`, `with` (and fix `MatterVisualView` + `sampleView` in `matter-visual.test.ts` to match real `MatterView` fields instead of a nonexistent `people` field).
   - Filter to canonical `person:<id>` refs that pass `!isGone(ref, d)`, add them to `allowedMatterRefsOf`, and include `people: string[]` (canonical `person:<id>` refs) in `matterVisualInputOf` (naturally refreshing `inputHash` with zero migration).
3. **No prompt edits in this PR:** omit `prompts/*.md` changes to avoid unapproved prompt-version bumps and recheck churn; the model already receives `allowedRefs` containing the `life:person:<id>` refs.
4. Unit test in `matter-visual.test.ts`: verifies canonical `person:<id>` from `owedTo`/`waitingOn`/`with` appears in `allowedMatterRefsOf` and is excluded when deleted via `isGone`.

---

## Track 3 — Native Verbatim Proof & Pendant Audio Play Button on Matter Pages

**Problem:** `MatterEvidenceRow` is buried inside `Details`, isn't tappable to open `source.ref`, and cannot play pendant audio clips. Furthermore, raw `deletionsNow().refs.has(...)` misses equivalent turn spellings, cuts, and scoped voice deletions.

**Design:**
1. **Shared privacy-safe evidence filter in `memory/matters/` (`apps/server/src/memory/matters/matter-visual-cache.ts` or dedicated helper imported by both `matter-visual-cache.ts` and `host/matters/matter-talk-read.ts`):**
   - Filter every Matter source against:
     - `isGone(s.ref, d)` (handles equivalent ref spellings, not just raw set membership),
     - `isCut(s.ref, d)` (excludes cut voice turns),
     - `hiddenFilterOf(hidden)` (channel, sourced ref, and hidden observations/episodes/units), **plus** when `hidden.includes("voice")`, explicitly rejecting every `parseTurnRef(s.ref) !== null` match *before* any clip fetch (since `RawRef.channel` is optional on stored voice turns).
   - For voice turn refs (`parseTurnRef(s.ref)`): resolve clip metadata via `readTurnClip(turn.jobId, turn.turnIndex)` and check `isVoiceTurnDeleted({ at, conversationId, jobId, turnIndex }, d, voiceDeletionScopeOf(d))` — **failing closed** (dropping both quote and audio) whenever a voice turn cannot be verified against an active voice deletion scope or when the voice service is unavailable while voice deletions exist (and returning no `audio` whenever voice service is unavailable).
   - Apply this exact same filter to **both** Matter visual generation/cache validation (`matter-visual-cache.ts`) AND `read_matter` (`readMatterTalk` / `matter-tools.ts`), enriching up to the 5 newest visible voice-turn sources on `read_matter` with optional `audio?: { jobId: string; start: number; end: number }` (Category A additive optional field, zero migration).
2. **iOS Wire (`apps/ios/LifeWire/Sources/LifeWire/Models/Matter.swift`):**
   - Add `public let audio: RequestForOwner.Clip.Audio?` (default `nil`) to `Matter.EvidenceSource`.
3. **iOS UI (`apps/ios/Life/Items/MatterEvidenceRow.swift` & `apps/ios/Life/Items/MatterFullScreenView.swift`):**
   - Make `MatterEvidenceRow` tappable via `openURL(URL.lifeOpen(source.ref))` with channel glyph (`.mail` / `.wave` / `.bubble`), verbatim quote, formatted timestamp, and `↗` indicator.
   - When `source.audio != nil`, render a native **44 pt inline Play/Pause disc** reusing the existing `PlaybackStore` → `ClipAudio` → `client.jobAudio` pipeline (exact same pattern as `VoicesList.swift`; plays strictly on tap, pauses/resumes, stops on disappear).
   - In `MatterFullScreenView`, when `matter.activeVisual != nil`, sort visible quoted sources newest-first by `at`, surface the **top 2** natively right below `RichVisualView` ("Sources"), put only the **remaining** sources inside `Details`, and omit the `Details` `DisclosureGroup` completely when both `steps` and remaining sources are empty.
4. **Tests:**
   - Server tests covering alternate ref spellings (`isGone`), voice cuts (`isCut`), conversation-level voice deletion (`isVoiceTurnDeleted`), unavailable voice service (fail-closed behavior), and a **channel-less** voice-turn ref when `voice` is hidden (covering visual input, cache invalidation, and `read_matter` quotes & audio).
   - Swift tests in `RichVisualWebKitTests.swift` verifying `Matter.EvidenceSource` decodes optional `audio` cleanly (both present and omitted).

---

## Verification Plan
- Bun: `bun test apps/server/src/memory/matters/matter-visual.test.ts scripts/gates/imports.test.ts` + new voice-source privacy test.
- Swift: `cd apps/ios/Kit && swift test --filter "RichVisual|LifeThreadTests"`.
- Full iOS `Life` app `xcodebuild` (`** BUILD SUCCEEDED **`).
- Independent Astra Strict review before merging to `main` and swapping live.
