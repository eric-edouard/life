# Codebase Architecture & Modularization to >= B Everywhere [DONE]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/audit-architecture-modularization

## Objective

Raise every audited slice and dimension of Life (Separation of Concerns, Modularization & Cohesion, Folder & File Architecture, Dependency Hygiene) to **at least B** with zero behavior regressions, verified by tests and static gates, then rerun the identical 12-slice Helium architecture audit in a loop until every slice and dimension grades >= B.

## Plan Review Resolutions (Independent Neon Review — Reshaped)

1. **Dropped `host/open-requests/` -> `host/owner-requests/` merge:** `open-requests/` is intentionally at index 2 of `HOST_FOLDERS` so lower folders (`acts`, `site-sign-in`, `agents`) can read it without upward Fallow imports.
2. **Sequenced Apple SwiftPM target moves out of Wave 1:** Track B (`Kit`, `LifeWire`, `LifeUI`) and Track C (`apps/ios/Life`, `apps/mac`) run in parallel on strictly internal splits/subfolder grouping without touching `apps/ios/project.yml` or `apps/android/app/build.gradle.kts:147` (`RichVisualWebKit.swift`). Target extractions (`LifeSettingsCore`, `LifeWebPreview`, `MessageVault`) happen in Wave 2 if needed.
3. **Orchestrator-keeps-entry pattern everywhere:** Every split file keeps its original path as the thin orchestrator holding gated calls (`sendDraft`, `changeSetting`, `memory-writers.json` writes, `SLICE_DAY_CEILING`, `INSTANT_STRING_COMPARE_CEILING`), respecting `MAX_EXPORTS = 38`, unique server filenames & exported function names, and `MEMORY_ROOT` (`layer-homes.test.ts:154`).
4. **Android (`ponytail` ultra):** Break `answers -> messaging` inversion, decompose the 5 god files + worst `(root) <-> *` cycles, and keep `scripts/gates/android-layers.test.ts` green. Defer Gradle multi-module carving to Wave 2 only if Android re-audit is still < B.
5. **`.fallowrc.json` is generated:** Never hand-edit `.fallowrc.json`; Wave 2 updates `scripts/gen/fallowrc.ts` + runs `bun scripts/gen/fallowrc.ts` (`fallowrc-sync.test.ts`).
6. **Dropped high-churn low-value moves:** Keep `plotly-4.0.0.min.js` and `tools/life-naming.py` in place (Voice is already B+).

## Wave 1 — 10 Disjoint Conflict-Free Tracks (6 Neon + 4 Helium)

- **Track A (Neon)** `apps/android/` — Break `answers -> messaging`, split `Store.kt`, `App.kt`, `ThreadModel.kt`, `VoicesPage.kt`, `ChatFormatting.kt`, reduce `(root)` cycles, verify `android-layers.test.ts`.
- **Track B (Neon)** `apps/ios/{Kit,LifeWire,LifeUI}/` — Split `LifeThread.swift`, `ThreadRequests.swift`, `DrainCoordinator.swift`, `SpokenAsks.swift`, `MCPClient.swift`, `ChatPageStore.swift`, `HostUpdates.swift`, `LifeAPI.swift`, `SourceStore.swift`, `RequestForOwner.swift`, `SettingsView.swift`, `ChatFormatting.swift`, `DraftView.swift`; organize `LifeWire/Models/` and `LifeUI/` (keeping `UICopy.swift` and `MarkdownView.swift` at root).
- **Track C (Neon)** `apps/ios/Life/`, `apps/mac/` — Split `RootView.swift`, `ThreadView.swift` (keeping `var body`), `LifeStore.swift` (preserving `ios-life-store.test.ts` block), `E2ELife.swift`, `CardFullScreenView.swift`, `CaptureStore.swift`, `UpdatesPage.swift`, `OutsideThread.swift`, `VoicesFullScreenContent.swift`, `MacShell.swift`; group `Settings/Areas/` if XcodeGen-safe; `#if DEBUG` wrap `DesignSystem/Catalog/`; split `apps/mac` `Setup.swift`, `SetupPermissions.swift`, `Supervisor.swift`.
- **Track D (Neon)** `apps/server/src/host/{windows,status,platform,commands,integrations,bridges,settings,backups}/` — Add `tsconfig.ui.json` (`checkJs: true`), fix `isValidBcp47Tag` & `satellite-command.ts` `launchctl` leaks, split all >=800 LOC TS files below 800 LOC (do not rename `overview/*.js`), group `platform/` subfolders cleanly.
- **Track E (Neon)** `apps/server/src/host/{http,connector,watcher,messaging,life-thread,owner-requests,night}/` — Split all >=800 LOC TS files below 800 LOC (do not touch `open-requests/` or move `live-voice-routes.ts`), extract FS I/O out of HTTP route handlers.
- **Track F (Neon)** `apps/server/src/agent-service/`, `apps/server/src/agent-service-reads/` — Split all >=800 LOC TS files below 800 LOC; move `askKeySpentAt` / `requestCloseOf` read helpers out of `store/thread-writes.ts`.
- **Track G (Neon)** `apps/server/src/memory/{owner-requests,needs-owner,matters,observer,reads,lookups,asks}/` — Move `answer-owner-request-helpers.ts` -> `needs-owner/` (updating `owner-requests/README.md`), split all >=800 LOC TS files below 800 LOC.
- **Track H1 (Helium)** `apps/server/src/memory/{(root),search,observations,index,people}/`, `personal/`, `events/` — Split `screen-words-index.ts`, `delete-from-memory.ts` (extracted helper in existing subfolder, NOT `memory/` root), `events.ts`, `histories.ts`, `extract.ts`.
- **Track H2 (Helium)** `apps/server/src/{wire,models,plugins,todo-list,sources}/` — Split `main-session-wire.ts`, `answer-blocks.ts`, `openrouter-catalog.ts`, `plugin-process.ts`, `archive-store.ts`, `bridged-chats.ts`, `whatsapp-bridge-copy.ts`, `photos.ts`, `whatsapp-chats.ts`, `imessage-chats.ts`, extract HTML quote stripper from `mail-mime.ts`.
- **Track I (Helium)** `apps/voice-identity/`, `packages/voice-db/`, `apps/web-relay/`, `scripts/{release,doors}/` — Split `app.py` (preserving `test_contract.py` monkey-patching + reconciling `AGENTS.md`), extract `voice-db` one-time migrations, split `android-attest.ts`, `release-cut.ts`, `merge-pr.ts`, `speculative-manifest.ts`, `promotion-repair.ts`, `promotion-candidate.ts`.

## Wave 2 — Coordinator Integration, Boundaries & Verification

1. Update `scripts/gen/fallowrc.ts` & regenerate `.fallowrc.json` (`bun scripts/gen/fallowrc.ts`) for `core-io` (`cli-env.ts`, `env-secret.ts`), `core/developer-reporting.ts` split if needed, and any new zones.
2. Run local static & unit gates (`scripts/gates/imports.test.ts`, `layer-homes.test.ts`, `memory-writers.test.ts`, `folder-pages.test.ts`, `fallowrc-sync.test.ts`, `android-layers.test.ts`, `ios-life-store.test.ts`, `swift-toolchain.test.ts`, `tsc`, `tsconfig.ui.json`, `oxlint`, `python3 -m unittest` on `voice-identity`).
3. Verify Swift/Android/Linux builds via hosted CI or Mac mini.
4. Rerun the exact 12-slice Helium architecture audit from `audit-prompt.md` and loop until every slice and dimension is >= B.

## Milestones

- [x] Plan approved (reshaped after independent Neon review) · M01
- [x] Wave 1 parallel refactors complete across all 10 tracks · M02
- [x] Wave 2 boundary config, tests, and static gates green · M03
- [x] Re-audit Round 1 complete (9/12 >= B) · M04
- [x] Round 2 + Round 3 targeted passes & re-audits complete (12/12 >= B: 2 A-, 9 B+, 1 B) · M05
