# Plan: A-Grade Cleanest Codebase, Folder Architecture & Deduplication (Revised per Plan Review)

- **Date:** 2027-01-02
- **Branch / PR:** `t3/audit-architecture-modularization` / PR [#6976](https://github.com/eric-edouard/life/pull/6976)
- **Plan Review Status:** Revised after independent Neon review (`REVISE` → all 4 required fixes incorporated: dropped A6 AppKit/Catalyst over-abstraction, replaced mass server/iOS file-shuffling with targeted structural splits + grouped navigation READMEs, assigned sole `apps/ios/project.yml` ownership to Lane 3, routed Android `settings.hub` via narrow callbacks instead of `App.openSettings`, and extended `capture-archive-handles` across all `ARCHIVE_WRITERS`).
- **Goal:** Push the codebase from B+ (89) to **A-grade cleanliness, deduplication, and navigability** with **0 remaining >800 LOC non-vendor prod files**, **Android Dependency Hygiene raised from C+ → B+/A-**, and **all hosted CI suites 100% green**.

## Single Conflict-Free Parallel Wave (8 Disjoint Lanes — Zero Overlapping Files)

1. **Lane 1 (`Neon`) — `apps/server/src/memory/search/` (FTS5 + CJK/Thai Dual-Table Dedup):**
   - Extract shared SQLite FTS5 + CJK/Thai dual-table helper (`fts-dual-table.ts`) used by both `chat-search-index.ts` and `screen-words-store.ts` + focused unit test.
2. **Lane 2 (`Neon`) — `apps/server/src/sources/` (Split `archive-store.ts` + Cross-Source Coupling):**
   - Split `sources/archive/archive-store.ts` (1,114 LOC) into cohesive <500 LOC modules under `sources/archive/`.
   - Update `ARCHIVE_WRITERS` AND `capture-archive-handles` in `scripts/gates/surfaces.test.ts` (checking every writer file) + any path refs in `screen-words.test.ts`.
   - Move cross-source constants (`SAME_WITHIN`, `MAX_CALL`) to `sources/shared/`.
3. **Lane 3 (`Neon`) — `apps/server/src/host/{design,status/overview,windows}/` + `apps/ios/project.yml` (Sole Owner):**
   - Extract shared brand-token / SVG / font asset embedding helper in `host/design/` used by `host/status/overview/overview-page.ts` and `host/windows/setup-server.ts`.
   - Split `overview.js` (1,327), `overview-settings.js` (1,054), and `setup-boot.js` (804) into clean <500 LOC modules, updating `overview-page.ts`, `setup-server.ts`, and `apps/ios/project.yml` in lockstep.
4. **Lane 4 (`Helium`) — `apps/server/src/host/cli.ts` Split + Navigation READMEs for Flat Mega-Dirs:**
   - Extract command dispatch/registration helpers from `host/cli.ts` (820 LOC) into `host/commands/` (keeping `HOST_ROOT` intact).
   - Add crisp, grouped navigation `README.md` maps inside the 9 flat mega-dirs (`host/platform/`, `host/http/`, `host/status/`, `memory/people/`, `memory/units/`, `memory/owner-requests/`, `memory/matters/`, `agent-service/main-session/`, `voice-server/src/store/`).
5. **Lane 5 (`Neon`) — `apps/voice-server/` & `apps/voice-identity/`:**
   - Split `transcribe/jobs.ts` (853), `store/jobs.ts` (849), `naming/naming-queue.ts` (811) into <500 LOC modules.
   - Replace the 75 `_app()` `sys.modules` back-references across `apps/voice-identity/*.py` with a clean shared state/config module; keep `test_contract.py` 100% green.
6. **Lane 6 (`Neon`) — Apple Packages (`LifeNavigation`, `Shared`, `LifeUI`):**
   - Move non-navigation items out of `LifeNavigation` (`SettingsMap`, `PrivacyFacts`, `SettingsReminders`, `SettingsAlert`, `PhoneBiometry`, `UnlockResult`, `Search/`) to their proper packages.
   - Remove the 3 `Shared/ -> LifeUI` upward imports (`BatteryGlyph`, `ChatNotificationPicture`, `GlanceCopy`) without changing their file paths.
   - Reconcile duplicate `Glyph.swift` vs `Design/Glyphs.swift` and `LifeIcons.swift` vs `Design/LifeIcon.swift` in `LifeUI/` (keep `LifeUI/UICopy.swift` path intact; do not edit `apps/ios/project.yml` or Lane 7's 5 files).
7. **Lane 7 (`Helium`) — `apps/ios/Life/` (Split Remaining 5 >800 LOC Prod Files):**
   - Split `DesignSystem/Catalog/Catalog.swift` (885), `Sync/SyncStore.swift` (862), `Root/LifeApp.swift` (828), `Blocks/RichVisualView.swift` (814), `Pendant/IncidentNotifier.swift` (803).
   - Keep `@State` `private` (`private_swiftui_state` <= 3) and preserve all `design-decisions.test.ts` invariants; do not edit `apps/ios/project.yml`.
8. **Lane 8 (`Neon`) — `apps/android/` (Break 2-Cycles + Sub-Group Mega-Dirs):**
   - Break top non-root `:app` 2-cycles (`cards <-> thread`, `cards <-> messaging`, `messaging <-> settings`, `pendant <-> settings.phone`, `settings <-> thread`, `blocks <-> thread`) and replace the 11 direct `settings.hub` refs using narrow callbacks/interfaces (NEVER `App.openSettings`, so `ROOT_IMPORT_CAPS` never rises).
   - Sub-group Android flat mega-dirs (`messaging/`, `pendant/`, `thread/`, `settings/`, `settings/phone/`) into clean sub-packages where helpful without adding cycles.
   - Update `scripts/gates/android-folder-references.json` and pass `bun test scripts/gates/android-layers.test.ts`.

## Verification
- Fast local gates via `tools/heavy.sh` (`fallowrc-sync`, `layer-homes`, `folder-pages`, `imports`, `surfaces`, `zones-and-cycles`, `android-layers`, `design-decisions`, `lint`, `types`, `voice-identity` tests).
- Push to PR #6976, dispatch hosted CI (`static`, `voice`, `application`, `apple`, and Android Kotlin compile) — confirm 100% green.
- Re-run saved 12-slice Helium architecture audit (`audit-prompt.md`) and run independent PR review before landing.
