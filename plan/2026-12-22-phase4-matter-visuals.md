# Phase 4: Generative Rich UI for Matter Pages (`Matter.visual`) [DONE: #4587]

Created: 2026-12-22
Updated: 2026-12-22
Branch: t3/phase4-matter-visuals (off `f42902c4d6`)
Thread: 6330e6aa-930d-4456-83ad-d99e8fb973ca

## Objective

Bring Life's shared isolated `RichVisualView` engine into **Matter Pages (`MatterFullScreenView`)** using the exact host-local `LIFE_STATE_DIR/visuals/` cache pattern proven in Phase 2.

- **Catching up on a Matter** (goal, current status, timeline/blockers, numbers/quotes, open questions) → bespoke HTML/CSS/SVG/local-JS briefing in `RichVisualView`.
- **Ownership, live actions, waiting status, conversation & audit trail** (Status pill, Title, `MatterControlBar`, `MatterProof`, open `CardList`, active `DraftCard`, `Mark matter done` / `Drop matter`, **`MatterWaitStrip`** with authoritative who/when Life looks again, `MatterCodingStrip`, `HowLifeHandles`, **`MatterConversationList`**, plus collapsed native **Details** holding Steps and Evidence) → 100% native SwiftUI & deterministic code.
- **Instant open:** `read_matter` serves cached HTML synchronously from `LIFE_STATE_DIR/visuals/matters/<matterId>.json` (never blocks open on model inference).
- **Phase 3 (Inbox Tab) parked** by owner decision (2026-12-22).

## Scope & Design

### 1. Shared Path, Host-Local Cache, Privacy & Freshness
- **`apps/server/src/core/paths.ts`**:
  - Move `VISUALS_STATE_DIR = join(LIFE_STATE_DIR, "visuals")` into `core/paths.ts` (shared lower layer; `ask-visual-cache.ts`, `matter-visual-cache.ts`, and `host/backups/export.ts` all import from `core/paths.ts`, zero cross-imports between `matters/` and `owner-requests/`).
  - Document `visuals/matters/<id>.json` alongside `visuals/asks/<id>.json` in `.claude/rules/derived.md` (already excluded from backups via `VISUALS_STATE_DIR` in `KEPT_OUT`).
- **`apps/server/src/memory/matters/matter-visual-cache.ts`**:
  - Store under `MATTER_VISUALS_DIR = join(VISUALS_STATE_DIR, "matters")` (`<matterId>.json`).
  - Shape: `{ schemaVersion: 1, inputHash: string, visual: VisualBody | null, generatedAt: string }`.
  - **No `previousHtml`:** every refresh generates fresh from the canonical visible Matter so deleted prose can never survive across regenerations.
  - **One canonical visible input (`matterVisualInputOf(stored, view, gone)`):**
    - Filters hidden sources via `matter-hidden-sources.ts` and excludes all refs in `gone` (`deletionsNow().refs`).
    - Includes: `id`, `name`, `status`, `lifecycle`, `control`, `deadline`, `goal`, `nextStep` (`kind`, `text`, `waitsOn`, `context`), `body` (only when `!bodySuppressed`), `watch` (`expects`, `who`, `until`), `unknowns`, undeleted `steps` (with endings), undeleted visible `sources`, and owner corrections affecting the Matter. (Excludes `told` — conversation stays 100% native!)
    - Fingerprint: `inputsOf(MATTER_VISUAL_PROMPT, matterVisualInputOf(...))`.
  - **Eligibility (`isMatterVisualEligible`):** `lifecycle !== "closed"` && `!bodySuppressed` && project is not parked/done && non-trivial (`body`, `watch`, `unknowns`, or `>= 2` visible steps/sources).
  - **Read seam:** `readCachedMatterVisual(stored, view, gone)` rechecks eligibility (`lifecycle !== "closed"`, `!bodySuppressed`), validates `inputHash` against fresh visible state + current deletions, validates `visual` via `BLOCKS.visual.body`, and verifies no ref in `visual.refs` is in `gone` (fail-closed `null` on any mismatch or deleted ref).

### 2. Background Generation & Watch Hook (Fallow-clean)
- **`prompts/matter-visual.v1.md`**:
  - Uses `{{owner}}` naming rule (zero pronouns), restraint rule (`{"visual": null}` for simple matters where plain text is clearer), separation of powers (never duplicate active `DraftCard`, never draw fake `Mark done` / `I'm handling it` buttons), no invented facts or refs (`refs` strictly from `allowedRefs`), CSS tokens & helpers, plain-text `fallback` (`<= 1,000` UTF-8 bytes).
- **`apps/server/src/memory/matters/matter-visual-backfill.ts`**:
  - Uses `begin("matter-visual", "fast", {})` + `run.ask({ dir: join(run.dir, matter.id), input, prompt: MATTER_VISUAL_PROMPT, reads: readsOf([{ source: "memory", unit: matter.id }]) })` + `BackfillReply.parse(raw)` (100% compliant with `scripts/gates/imports.test.ts`).
  - **Layer-clean ref verification:** accepts an injected `canOpenRef: (bareRef: string) => Promise<boolean>` callback from `watch.ts` (so `memory/matters/` never imports `memory/reads/find-refs.ts` — 100% Fallow-compliant!).
  - Restricts `visual.refs` strictly to `allowedMatterRefsOf(stored, view, gone)` (undeleted visible sources, steps, people, project, `matter.id`) that pass `canOpenRef`.
  - Rechecks eligibility & `inputHash` against fresh `readMatterById` + fresh `deletionsNow().refs` before writing cache atomically (catches deletions during inference!).
  - Bounded `MAX_PER_PASS = 25`, `CONCURRENCY = 2`, `MAX_CONSECUTIVE_FAILURES = 3`, plus a module-level overlapping-run guard (`let inFlight = false`), never holding memory locks across inference.
- **`apps/server/src/host/watcher/watch.ts`**:
  - Trigger `backfillOpenMatterVisuals({ canOpenRef })` non-blockingly on `watch` startup after `hold("watch")` and `convertInstructionsAtStart()` (outside `listening()`, skipping `isMeasuredCopy()` — works on both macOS and Windows hosts) and after completed matter arrival runs.

### 3. Wire & iOS (`matter-list.ts` + `Matter.swift` + `MatterFullScreenView.swift`)
- **Server (`apps/server/src/memory/matters/matter-list.ts` → `oneMatter`):**
  - Attach `visual: readCachedMatterVisual(stored, v, deletionsNow().refs)` directly alongside `situation` (returns `null` when absent/ineligible/stale/suppressed).
- **Swift Wire (`apps/ios/LifeWire/Sources/LifeWire/Models/Matter.swift`):**
  - Add `@LifeBlock.LossyVisual public var visual: LifeBlock.Visual?` AND explicitly add `case visual` to `Matter.Key` and decode `_visual = try container.decode(LifeBlock.LossyVisual.self, forKey: .visual)` in `Matter`'s custom `init(from:)`!
  - Add `public var activeVisual: LifeBlock.Visual? { lifecycle == .closed ? nil : visual }`.
- **SwiftUI (`apps/ios/Life/Items/MatterFullScreenView.swift`):**
  - Keep 100% native & live: status pill, title, `MatterControlBar`, `MatterProof`, open `CardList`, `Mark matter done` / `Drop matter`, active `DraftCard`, **`MatterWaitStrip`** (who & when Life looks again), `MatterCodingStrip`, `HowLifeHandles`, **`MatterConversationList`**.
  - When `let visual = matter.activeVisual`:
    - Render `RichVisualView(visual: visual)` replacing the static "The goal", "Overview" (`SituationView`), and "Open questions" wall.
    - Wrap **Steps** and **Evidence** inside a collapsed native `DisclosureGroup("Details")` at the bottom so the full deterministic audit trail stays 1 tap away.
  - When `matter.activeVisual == nil`: render the exact existing native layout unchanged (zero regressions).
  - `RichVisualView` emits validated bare refs via `URL.lifeOpen(bareRef)` into `MatterFullScreenView`'s `openURL` environment (`RootView` handles all `life-open:` routes).

### 4. Deferred (Phase 4b — out of this PR)
- Retiring `SituationView` / nightly `situation` model calls for Matters once Matter visuals are proven live.

## Milestones

- [ ] Pass Astra independent plan review · M01
- [ ] Move `VISUALS_STATE_DIR` to `core/paths.ts`, build `matter-visual-cache.ts`, `matter-visual-backfill.ts`, `prompts/matter-visual.v1.md`, wire `watch.ts` + `matter-list.ts` + `.claude/rules/derived.md` + tests (including deletion during inference & after caching) · M02
- [ ] Wire `Matter.swift` custom decoder (`Key.visual`, `_visual`, `activeVisual`) + `MatterFullScreenView.swift` (`RichVisualView` + native `MatterWaitStrip` + native `MatterConversationList` + collapsed `Details` drawer) + Swift tests · M03
- [ ] Focused Bun + Swift tests + iOS `xcodebuild` · M04
- [ ] Independent PR review & land on `main` + swap `Life.app` (triggers live backfill on open Matters) · M05
