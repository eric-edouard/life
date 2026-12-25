# Shared Settings UI Kit & Mac App Settings [IMPLEMENTING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: t3/shared-settings-mac-app
Thread: 005cdaf6-f4cc-4c4c-af19-c6414e20e5a0
Worktree: t3-637d3493-ab01be4aa6b11ddb
PRs: pending

## Objective

Move universal backend-driven settings primitives and reusable SwiftUI setting editors into a shared Apple Swift package (`apps/ios/LifeSettingsUI`, targeting iOS 18+ and macOS 14+), adopt it in both the iOS and Mac apps, and add a proper Settings screen to `Life.app` on macOS accessible via a gear icon button next to the `Activity` button in the Overview header.

## Scope & Decisions (Phase 1 — revised after plan review)

1. **Universal settings on Mac without duplicating `SettingsMap`:**
   - Backend already serves all settings and ordered sections via `readSettingsView()` (`SettingsView` in `LifeWire`, already shared with `apps/mac`).
   - Do **not** duplicate `SettingsMap`'s key-to-area mapping (`apps/ios/AGENTS.md:101`). Drive the shared sidebar/grouping directly from `SettingsView.sections` (ordered by `apps/server/src/wire/settings/setting-sections.ts`), plus `Changed by you` (`isChanged`) and `Developer` (`rules.contains(.developer)`), and search via `Setting.matches(_:)` already in `LifeWire`.
   - On Mac (`includePhoneOnly: false`), filter out device-local iPhone/Pendant keys (`key.hasPrefix("phone.")`, `needs == "pendant"`, `key == "host.unlockFromPhone"` since unlocking from iPhone requires iOS Face ID setup) and drop any section that has zero visible settings after filtering (so `appearance` drops automatically while Mac-relevant voice settings remain accessible). Every other backend section (including future sections) renders automatically.
2. **Local gateway HTTP endpoints (`apps/server/src/host/http/status-reads.ts`):**
   - `GET /status/settings`: calls `await readSettingsView()` (returns `SettingsView` with `info` included; `SettingsQuery` is `.strict()` and takes no `includeInfo`).
   - `POST /status/settings`:
     - Guarded by existing `localAdmission` + `isBeforeBoundary()` middleware (loopback `Host`, no browser `Origin`, local Bearer key).
     - Validates body with strict Zod schema:
       - `changes`: `.array(z.object({ key: z.string().min(1), value: z.unknown() }).strict().refine((c) => Object.prototype.hasOwnProperty.call(c, "value") && c.value !== undefined, { message: "value is required" })).min(1).max(20)`.
       - `confirmed`: `z.boolean().optional()`.
     - Calls `await changeSetting(changes, "Life on Mac", "tap", parsed.data.confirmed === true ? { by: "tap" } : undefined)` (`OwnerChangeFrom` is `"tap"`).
     - Response contract:
       - `200`: `{ ok: true, results }` (array returned by `changeSetting`).
       - `400`: `{ error: string }` on malformed JSON, Zod validation failure, or refusal.
     - Refusal propagation: return `e.message` with `400` whenever `e instanceof Refused` **or** `e instanceof Error && (refusalOfWords(e.message) !== undefined || e.message.startsWith("Only partly done:"))` (from `core/refused.ts`), so every `settings-gate.ts` refusal (unconfirmed guarded change, unknown key, invalid value, unknown scope, partial failure) reaches the UI intact; unexpected internal errors return a generic `"Life couldn't save this setting."` message.
   - Update `docs/status-reads.md` to list `GET /status/settings` and `POST /status/settings`.
3. **Shared Swift Package (`apps/ios/LifeSettingsUI`):**
   - Platforms: `.iOS(.v18), .macOS(.v14)`. Dependencies: `LifeWire` only.
   - Uses the exact same `kSettings` as `apps/mac` and `apps/ios/Kit` (`treatAllWarnings(as: .error)`, `ExistentialAny`, `InferIsolatedConformances`, `MemberImportVisibility`) with explicit `@MainActor` / `Sendable` annotations.
   - Add `apps/ios/LifeSettingsUI` to `.github/workflows/release.yml`'s `swift package dump-package` list.
   - Product `LifeSettingsCore` (pure Swift, no SwiftUI):
     - `SettingSaves` & `SettingSave` (moved from `LifeReadState`; `LifeReadState` depends on `LifeSettingsCore` and exposes `public typealias SettingSaves = LifeSettingsCore.SettingSaves` and `public typealias SettingSave = LifeSettingsCore.SettingSave` so zero iOS callers break under `MemberImportVisibility`).
     - `SettingConfirmation` (pure confirmation title/message/action/isDestructive builder extracted from `SettingWrites.swift`).
     - `SettingsFilter` (pure helper over `SettingsView`: filters visible settings for Mac vs all, builds visible non-empty sections, "Changed by you", Developer, and search results using `Setting.matches(_:)`).
   - Product `LifeSettingsUI` (cross-platform SwiftUI, zero UIKit/AppKit leaks, zero hex literals):
     - `SettingsTheme` (environment-injected colors/spacing/fonts defaulting strictly to SwiftUI semantic colors `.primary`, `.secondary`, `.red`, etc. — **zero hex literals** so `brand.test.ts` never drifts; Mac injects `Brand.*`, iOS injects `Palette.*`).
     - `SettingsTransport` protocol (`readSettings() async -> Result<SettingsView, SettingsReadError>`, `changeSettings(_ changes: [SettingChangeRequest.Change], confirmed: Bool) async -> String?`).
     - `@MainActor @Observable SettingsStore`:
       - Loads/refreshes `SettingsView`, tracks loading/error/busy/per-setting refusal, holds active `SettingConfirmation` prompt.
       - Whole-value writes (`.switch`, `.pills`, menu, `.stepper`, `.text`, `.number`, `.date`, `.page`, reset) go through `SettingSaves.pick(_:send:)`.
       - Partial writes (`.list`, `.multi`) go through `SettingSaves.change(_:read:by:send:)` with a fresh `readSettings()` call so rapid toggles never clobber each other.
     - Cross-platform SwiftUI views:
       - `SharedSettingRow` (every `Setting.Control`, default/reset line, info button/popover, inline failure in `theme.flag`).
       - `SharedStructuredSettingEditor` (recursive schema-driven editor for `.text`, `.number`, `.boolean`, `.choice`, `.object`, `.map`, `.list`, `.union`).
       - `SharedSettingDetailView` (full editor for `.text`, `.number`, `.date`, `.list`, `.multi`, `.page`/structured, plus info and Reset).
       - `SharedSettingsListView` (renders a section, search results, Changed by you, or Developer with confirmation alert handling).
4. **Mac App UI (`apps/mac/Sources/LifeApp` & `LifeAppWire`):**
   - `LifeAppWire/Status.swift`: add `settings() async -> Result<SettingsView, HelperReadFailure>` (`GET /status/settings`) and `changeSettings(_ changes: [SettingChangeRequest.Change], confirmed: Bool) async -> String?` (`POST /status/settings`, decoding `{ error }` on 400).
   - `OverviewModel.swift`: replace bare `showsActivity: Bool` with a single `enum Mode: Equatable { case overview, activity, settings }` (keeping `showsActivity` and `showsSettings` as computed getters/setters backed by `mode` so dual active states are impossible, and closing any open node panel when switching modes).
   - `OverviewView.swift`:
     - In `header`, right next to the `Activity` capsule button, add a circular floating-glass gear button (`Image(systemName: "gearshape")` or Lucide 6-tooth gear `Shape`, `Brand.Size.tapTarget` × `Brand.Size.tapTarget`, `Circle()`, `.floatingGlass(in: Circle())`, accessibility label `"Settings"`).
     - When `mode == .settings`: header title is `"Settings"`, subtitle is `"Your Life settings."`, `Back` returns to `.overview`, and body renders `MacSettingsView`.
   - `MacSettingsView.swift`:
     - Injects `Brand.*` into `SettingsTheme`.
     - Two-column macOS layout: left sidebar (~220 pt) with Search field + visible backend sections + `Changed by you` + `Developer`; right scrollable detail pane showing `SharedSettingsListView` and in-pane `SharedSettingDetailView` navigation with Back button + confirmation alert.
     - Handles loading (`Spinner`), unreachable/error with `Try again`, and empty search state cleanly.
5. **iOS Adoption (Phase 1 proof of real sharing):**
   - Wire `apps/ios/LifeSettingsUI` into `apps/ios/Kit/Package.swift` and `apps/ios/project.yml`.
   - `LifeReadState`: replace `SettingSaves.swift` body with `public typealias` re-exports from `LifeSettingsCore`.
   - `apps/ios/Life/Settings/SettingWrites.swift`: use `SettingConfirmation.make(for:to:)` instead of duplicated switch logic.
   - `apps/ios/Life/Settings/StructuredSettingEditor.swift`: delegate to `SharedStructuredSettingEditor` with `Palette` injected into `SettingsTheme`.

## Affected Callers & Risk Boundaries

- **Server (`apps/server/src/host/http/status-reads.ts`):** Loopback-only `LOCAL_PORT` behind `localAdmission` + `isBeforeBoundary()`. Every input class (missing auth, browser Origin, malformed JSON, empty/oversized `changes`, omitted `value`, unconfirmed guarded setting, unknown key, invalid value, confirmed guarded setting) tested.
- **iOS (`apps/ios/Kit`, `apps/ios/Life`):** Strict concurrency + `MemberImportVisibility` + warnings-as-errors; `LifeReadState` typealiases preserve all existing callers.
- **Mac (`apps/mac`):** Swift 6.2 strict concurrency + warnings-as-errors + macOS 14+ deployment target.
- **Gates:** `scripts/gates/brand.test.ts`, `scripts/gates/what-leaves.test.ts`, `scripts/gates/imports.test.ts`, `.github/workflows/release.yml`.

## Verification Plan

- **Server tests (Bun):** `apps/server/src/host/http/status-reads.test.ts` covering `GET /status/settings`, `POST /status/settings` (valid save, unconfirmed guarded refusal, confirmed guarded save, omitted `value` 400, empty/oversized `changes` 400, malformed JSON 400, refusal propagation, missing local key 401).
- **Wire round-trip check:** Fixture/test verifying `GET /status/settings` JSON decodes cleanly into `LifeWire.SettingsView` via `JSONDecoder.life()`, and `400 { error }` decodes into the refusal string in `LifeAppWireTests`.
- **Shared package tests (Mac mini):** `swift test --package-path apps/ios/LifeSettingsUI` testing `SettingSaves` serialization/passing, `SettingConfirmation`, `SettingsFilter` (Mac filtering of `phone.*`, `pendant`, `host.unlockFromPhone`, search, Changed by you, Developer), and `SettingsStore` (load, `pick` save, `change` fresh-read list/multi save, confirm flow, refusal propagation).
- **Mac app tests (Mac mini):** `swift test --package-path apps/mac` testing `Status` settings GET/POST + error decoding and `OverviewModel` `Mode` transitions (`.overview` / `.activity` / `.settings`).
- **iOS Kit tests (Mac mini):** `swift test --package-path apps/ios/Kit --filter LifeReadStateTests` + `swift package dump-package` across `apps/ios/LifeSettingsUI`, `apps/mac`, `apps/ios/LifeWire`.
- **Repo gates:** `bun test scripts/gates/brand.test.ts scripts/gates/imports.test.ts scripts/gates/what-leaves.test.ts`.

## Milestones

- [x] Plan review · M01
- [x] Server local settings endpoints · M02
- [x] Shared LifeSettingsUI Swift package · M03
- [ ] Mac app Settings screen & gear button · M04
- [ ] iOS adoption of shared settings primitives · M05
- [ ] Tests, gates & PR review · M06
- [ ] Merge to main & verify · M07
