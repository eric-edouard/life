# One Settings layout for the Mac app [DRAFT]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/mac-one-settings` (stacked on `t3/mac-original-overview-build` / PR #6312)
Design spec: `derived/mac-app-map/one-settings/SPEC.md`

## Goal

Give the Mac app one unified Settings layout (`tabs | 216 pt settings column | pane`): the original computer overview fills the whole pane on its own (nothing repeated under the map), and every other Settings area and deeper page reuses the phone's own SwiftUI pages laid out for desktop width. iPhone, iPhone Duo, and Android stay pixel-identical, with zero Mac types reachable from the phone's root view type.

## Decisions

1. **Three-part desktop shell for Settings (`MacColumnLayout.ContentMode.settings`):**
   - `tabs | settings column | pane`, using `MacColumnLayout` (pure, tested at `900`, `1099`, `1100`, `1263`, `1264`, `1280`).
   - Settings column: resizable `200...280` pt (default `216` pt, remembered width, `ColumnResizeEdge`, double-click to reset).
   - Width priority with `24` pt hysteresis: column shrinks to `200`, tabs shrink to `200`, tabs fold to `72` pt icons below `1264` (without overwriting the user's tab-collapse choice outside Settings), column floats as a `240` pt glass overlay below `1100` (opened by a `44` pt glass button left of the title; pane dimmed 55%; clicking outside or Escape closes it).
   - At `1280` (open tabs): `216 + 200 + 864`; at `1280` (icons): `72 + 216 + 992`; at `1100`: `72 + 200 + 828` (96% map zoom); at `900`: `72 + floating + 828` (96% map zoom).
2. **Settings column (Mac-only: `Settings/Mac/SettingsColumn.swift`):**
   - Text-only rows (`34` pt high, radius `17`, `14` pt, flat `Palette.tint` + weight 600 on selection, sliding fill on `Motion.rise`), no icons or trailing value summaries.
   - Top to bottom:
     1. One `"Search or ask"` field (finds settings via shared `SettingsFind`; last row `"Ask Life"` sends the words with the open area's `SettingsAsk.screen`; no bottom composer or mic on Mac).
     2. `Overview`
     3. `Pendant` (when he uses one), `Phone`, `Computer`
     4. `Interruptions`, `Automation`, `AI usage`, `Preferences`, `Privacy`, `Security`
     5. `All settings` · `Changed by you` (with count, shown only when `> 0`) · `Developer` (when enabled)
     6. Foot notice (only when applicable, never shifting rows above): `"Update ready"` (`.updates`, first priority) or `"Finish setup, N steps left"` (`.computerSetup`), with `"Remind me later"` context menu using `SettingsReminders`.
   - `Palette.flag` dot on any area with a standing alert or broken setup (`SettingsNeeds`).
3. **Settings pane (Mac-only: `Settings/Mac/SettingsPane.swift`):**
   - Driven by `door.settingsPath`: empty = Overview, `path[0]` = selected area/top-level page, `path[1...]` = deeper pushed pages (keeping `path[0]` selected in the column; `44` pt glass Back button left of the title on deeper pages).
   - Overview web view (`SettingsTopFlow(fixedHeight: nil)`) fills the full pane, stays mounted and paused (`life:seen` false) behind area pages so returning shows the map cleanly without replaying its opening.
   - Neighbour switches (Overview ↔ area, area ↔ area) cross-fade (`0.2` s out, `0.2` s in; no slide); deeper pages push inside the pane; keyboard focus moves to the new pane page so the hidden web view never swallows Escape.
   - Escape order: clear search → close overview panel/Activity → pop one deeper page → return to Overview → leave Settings.
   - Out-of-reach Overview shows `SettingsAlertCard(.outOfReach)` centred after the page's failed reads; out-of-reach area shows last-known values with disabled controls and `"Not connected. Last seen at …"`.
4. **Zero iPhone impact & launch-stack safety:**
   - No runtime `if desktop { … } else { … }` in shared views, and no Mac type referenced from the phone's root view type.
   - `MacShell.swift` (`Root/Mac/`) renders `MacSettingsShell` directly when `.settings(nil)` is active; `PhoneShell.swift` (`Root/Phone/`) and `SettingsHome.swift` stay completely untouched on iPhone.
   - Desktop layout adaptation for shared area/scaffold views uses a pure environment value (`SettingsLayout`: `.phone` default vs `.desktop(columns:)`) in `LifeSettingsUI` / `Settings/Areas/` — never `targetEnvironment` and never referencing `Mac/` types.
5. **Reused shared pages & minimal seams:**
   - **Reused as-is:** all pages in `Settings/Areas/`, `SettingsPageView`, `SettingsPath`, `SettingsMap`, `SettingsFind`, `SettingsAlert`, `SettingsReminders`, `LiveSettingRow`, `PhoneOnlyPage`, all sheets (`OutsideThread`).
   - **Shared seams added:**
     - `SettingsLayout` environment key (`.phone` default; `.desktop(columns:)` set by `SettingsPane`):
       - `SettingsPageScaffold`: on `.desktop`, aligns title at `(36, 40)`, hides the bottom `SettingsAskComposer` (search/ask lives in the column), widens content container to `1000` pt leading (`560` pt for single-column lists/deeper pages).
       - `PicturePage`: on `.desktop(columns: 2)` (pane content `>= 700` pt), renders picture (left) and choices (right) side-by-side (`gap: 56`, equal columns, top-aligned).
       - `PlaceTileGrid`: uses `4` across (`3` when 3 tiles) on `.desktop`, `2` on `.phone`.
       - `NamedPlaceRow`: on `.desktop`, renders its area's tiles inline under both columns (one level flatter) by splitting each place's tiles from its page (matching `ConnectionAndSetupTiles`); omits `Developer` tile from `ConnectionAndSetupTiles` on `.desktop` (since Developer has its own column row).
       - `ChangedByYouRow`: hidden on `.desktop` area pages; `SettingsPath.defaults(SettingsArea?)` supports `nil` for the column's single `"Changed by you"` page grouped by area.
       - Shared `SettingsSearchController` helper extracted from `SettingsPageScaffold`'s find/send logic so the phone's composer and the Mac's column field call the same code.
   - **Deleted / retired on Mac:**
     - `SettingsHome` is no longer rendered by `MacShell` (`MacSettingsShell` replaces it); `SettingsTopFlow`'s temporary `fixedHeight: 760` default is removed once `SettingsPane` hosts it at full height (`fixedHeight: nil`).

## Every phone Settings page and where it lives on Mac

| Phone page (`SettingsPath` / `SettingsHome`) | Where it lives on Mac |
|---|---|
| `SettingsHome` (calm title, alert/setup cards, 3 device pictures, 6 tiles, ask composer) | Replaced by `SettingsColumn` + `SettingsPane`: Overview pane holds headline/button/map, column holds areas + search/ask field + foot notice; `"Add a pendant"` is reachable via column search |
| `.area(.pendant)` | Column → **Pendant** (shown when he uses one; `PhoneOnlyPage` for phone-only controls) |
| `.area(.phone)` | Column → **Phone** |
| `.area(.computer)` | Column → **Computer** |
| `.area(.interruptions)` | Column → **Interruptions** |
| `.area(.automation)` | Column → **Automation** |
| `.area(.aiUsage)` | Column → **AI usage** |
| `.preferences` | Column → **Preferences** |
| `.area(.privacy)` | Column → **Privacy** |
| `.area(.security)` | Column → **Security** |
| `.all` | Column → **All settings** |
| `.defaults(area)` / `.defaults(nil)` | Column → **Changed by you** (grouped by area; `.defaults(area)` still works via deep link) |
| `.developer` | Column → **Developer** (when enabled) |
| `.updates` | Column foot notice (**Update ready**) + Computer → Updates |
| `.computerSetup` | Column foot notice (**Finish setup**) + Computer → Connection and setup |
| `.more(.interruptions/.automation/.aiUsage/.privacy/.security/.phone/.pendant/.computer)` | Inline tiles on each area page on desktop (and `.more(area)` deep links still push `SettingsPageView`) |
| `.ai(.memory / .agents / .spendingLimit / .limits / .models)` | Pushed inside pane from **AI usage** |
| `.privacy(.sources / .connectedApps / .sharedWith / …)` | Pushed inside pane from **Privacy** (and Overview panel **More settings**) |
| `.profile(part)`, `.goalEdit`, `.addLanguage` | Pushed inside pane from **Privacy** / Profile |
| `.preference(key)`, `.learnedSkill(id)`, `.history` | Pushed inside pane from **Preferences** / **Interruptions** |
| `.vault` | Pushed inside pane from **Security** |
| `.computerSleep`, `.rememberedScreen`, `.connectionAndSetup`, `.connectionDetails`, `.speechToText` | Pushed inside pane from **Computer** (and Overview panel **More settings**) |
| `.agents`, `.agent(id)` | Pushed inside pane from **Automation** (and Overview panel **More settings**) |
| `.messagingNetworks`, `.messagingNetwork(src)`, `.reconnectNetwork`, `.chatFilters`, `.chatFilter` | Pushed inside pane from **Phone** / **Privacy** (and Overview panel **More settings** / sign-in) |
| `.textAndSpacing`, `.phone(page)` | Pushed inside pane from **Phone** / **Computer** (`PhoneOnlyPage` for phone-only items like `.phoneBackup`, `.permissions`) |
| `.ownerVoice*`, `.voiceRecognition`, `.lightGuide` | Pushed inside pane from **Pendant** (`PhoneOnlyPage` where phone-only) |
| `.section(id)`, `.value(key)` | Pushed inside pane from **All settings**, search results, or area rows |
| `#if DEBUG .captureDump` | Pushed inside pane from **Developer** → Diagnostics |

## Files touched

- **New (Kit / Mac):**
  - `apps/ios/Life/Settings/Mac/MacSettingsShell.swift` (column + pane + narrow overlay + Escape handling)
  - `apps/ios/Life/Settings/Mac/SettingsColumn.swift` (search/ask field, area list, flag dots, foot notice)
  - `apps/ios/Life/Settings/Mac/SettingsPane.swift` (mounted overview + area/deeper page stack, cross-fade, focus transfer)
  - `apps/ios/Life/Settings/Areas/SettingsLayout.swift` (pure `SettingsLayout` environment value + shared `SettingsSearchHelper`)
- **Modified:**
  - `apps/ios/Kit/Sources/LifeNavigation/Navigation/MacColumnLayout.swift` + `MacColumnLayoutTests.swift` (`.settings` content mode + width tests at `900`, `1099`, `1100`, `1263`, `1264`, `1280`)
  - `apps/ios/Kit/Sources/LifeNavigation/Navigation/SettingsRoutes.swift` (`.defaults(SettingsArea?)`)
  - `apps/ios/Life/Root/Mac/MacShell.swift` (render `MacSettingsShell` for `.settings(nil)` and pass `.settings` content mode)
  - `apps/ios/Life/Settings/Mac/SettingsTopFlow.swift` (full-height pane, no temporary fixed height)
  - `apps/ios/Life/Settings/Areas/SettingsPageScaffold.swift`, `PicturePage.swift`, `NamedPlace.swift`, `ChangedByYouPage.swift`, `SettingsPageView.swift` (read `settingsLayout` environment, `.phone` default unchanged)
  - `apps/ios/Life/Settings/Areas/*MorePage.swift` (split inline tiles so `NamedPlaceRow` renders them inline on desktop without duplicating code)

## Checks that would expose a wrong result

- **iPhone launch-stack proof (`repro.sh`):** run the launch stack sweep on `t3/mac-one-settings` head vs `main` and report `640K` and `1024K` results side-by-side to prove zero stack regression on iPhone.
- **Unit tests (`swift test` on build host):** `MacColumnLayoutTests` covering `.settings` at `900`, `1099`, `1100`, `1263`, `1264`, `1280` (including hysteresis and tab-collapse preservation); `OverviewNodeSettingsTests` covering panel-to-area routing.
- **Gates:** `ios-destinations.test.ts`, `design-decisions.test.ts`, `what-leaves.test.ts`, `swift-ast.ts`, `swift-lint.ts`, `ts-static.ts lint`, plus Mac Catalyst and iOS Simulator Debug builds and hosted `portable.yml` (`group=static`).
- **Visual verification:** synthetic-data screenshots of Overview + area pages (2-column Computer/AI/Privacy, 1-column Preferences/All settings, narrow `<1100` floating column overlay, light and dark) compared against `derived/mac-app-map/one-settings/`.

## Milestones

- [ ] `MacColumnLayout.ContentMode.settings` + unit tests · M1
- [ ] Shared `SettingsLayout` environment + inline named-place tiles + `.defaults(nil)` · M2
- [ ] `MacSettingsShell`, `SettingsColumn`, `SettingsPane`, `MacShell` wiring · M3
- [ ] `repro.sh` iPhone launch proof, Catalyst + iOS builds, gates, captures, PR · M4
