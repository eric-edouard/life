# One Settings layout for the Mac app [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-29
Branch: `t3/mac-settings-pr4` (PR 4; PRs 1 to 3 landed from their own branches)
Design spec: `derived/mac-app-map/one-settings/SPEC.md`

## Goal

Give the Mac app one unified Settings layout (`tabs | 216 pt settings column | pane`): the original computer overview fills the whole pane on its own (nothing repeated under the map), and every other Settings area and deeper page reuses the phone's own SwiftUI pages. iPhone, iPhone Duo, and Android stay pixel-identical, with zero Mac types reachable from the phone's root view type.

## Phased landing order

- **PR 1 (merged in #6329):** state and routing (1–3, 8), the settings column (rows, `Palette.flag` dots, foot notice + `FixRows`), the full-height overview pane, width mode (4), Escape (5), native Back, and the existing area pages in one column (each keeping its composer and `"Changed by you"` row). Deleted both `SettingsTopFlow` seams and its call in `SettingsHome`.
- **PR 2 (merged in #6344, `d3db0d90de`):** one `"Search or ask"` field in the Mac Settings column (docked and floating below 1100), reusing `SettingsFind.matches` (filtering out phone-only pages on Mac via `SettingsFind.isAvailableOnPlatform`) and `SettingsAskSend.send` with the open area's `SettingsAsk.screen`, keyboard Up/Down/Return/Escape (clearing search first, skipping hidden overview panel while out-of-reach card covers overview, UIKit `SettingsSearchField` keeping focus and requiring real key release with IME composing pass-through), and removing the page composer/microphone on Mac via the `settingsPageFoot` seam (`Settings/Phone/SettingsPageFoot.swift` vs `Settings/Mac/SettingsPageFoot.swift`).
- **PR 3 (merged in #6359, `0fda3d4f39`):** desktop page widths (`settingsPageColumn`) and two columns (`settingsColumns`) via compile-time seams (`Settings/Phone/SettingsPageLayout.swift` vs `Settings/Mac/SettingsPageLayout.swift`) backed by `SettingsPageLayout` in `LifeNavigation` (single-column max 560, two-column max 1000, gap 56, 700 pt content threshold, horizontal inset 36 matching Overview). Opt-in `isWide: true` on area pages only (`ComputerPage`, `PhoneAreaPage`, `InterruptionsPage`, `AutomationPage`, `AIUsagePage`, `PrivacyPage`); deeper pages and `SecurityPage` stay single-column at max 560 pt. One-column fallback (including when one side is empty) caps at 560 pt and uses `AnyLayout` to preserve view identity. Phone keeps `readingWidth()` and single-column `VStack` stacking pixel-identical.
- **PR 4 (last, [section below](#pr-4-named-places-in-place-one-changed-by-you-no-developer-tile)):** inline tiles (moving tiles, `NamedPlaceRest` rows, and `.task` reads together under each page's columns), single `"Changed by you"` in the column (`.defaults(SettingsArea?)`), and removing the Developer tile.

## Decisions (PR 1)

1. **Pane state & stack routing (Review #1):**
   - The pane is driven by `door.path(of: tab)` after `door.settingsHomeIndex` (not `door.settingsPath`, which belongs only to the phone's modal Settings sheet).
   - Nothing after `settingsHomeIndex` shows the Overview web view.
   - Deeper pages render through `MacShell.stack(from: settingsIndex + 1)` (`PageRouter`; no new `NavigationStack`).
   - `.pendant` above Settings in the same path still covers the full window width, never landing inside the Settings pane.
   - Drop `door.settingsPath.isEmpty` from `OverviewPane`; `isTopLayer` and `path.count == settingsIndex + 1` govern `life:seen`.

2. **Exhaustive column-row mapping (Review #2):**
   - One pure, exhaustive, tested function `SettingsColumnRow.row(for: SettingsPath) -> SettingsColumnRow` in `LifeNavigation` (no `default` branch) maps every `SettingsPath` to its column row.
   - Choosing a column row or an Overview chip first runs `door.keepPages(settingsIndex + 1, in: tab)`, then opens the target page. Only taps inside a page push deeper.
   - **Pendant row:** Hidden in the Mac Settings column because the Mac never owns a pendant and every pendant route renders `PhoneOnlyPage`. When reached via the Overview's Voice chip or a deep link, `PhoneOnlyPage` is titled `"Pendant"` instead of generic `"On your phone"`.

3. **One Settings across every entry point (Review #3):**
   - Compile-time seam in `Settings/Phone/SettingsOpening.swift` and `Settings/Mac/SettingsOpening.swift` (plus `PhoneShell.swift` / `MacShell.swift`):
     - Phone keeps today's behaviour (`.settings(place)` opens modal `SettingsScreen` sheet; lone `.settingsPage` pushes on the tab).
     - Mac routes `.settings(.phone(...))`, `.settings(.setting(...))`, and any lone `.settingsPage(...)` into `.settings(nil)` + the resolved page(s) on the tab stack, including the cold-start retry when `settings.value == nil`.
     - `.settings(.reconnectNetwork(...))` stays a modal sign-in sheet on both platforms.
   - Delete `Settings/Phone/SettingsTopFlow.swift`, `Settings/Mac/SettingsTopFlow.swift`, and the `SettingsTopFlow()` call in `SettingsHome.swift`.

4. **Width mode & hidden-tab stability (Review #4):**
   - `MacColumnLayout.ContentMode.settings(chosenColumnWidth: Double)` with column `200...280` (default `216`, remembered, `ColumnResizeEdge`, double-click to reset), `settingsMapTarget = 864`, tabs folding below `1264`, column floating below `1100` (`24` pt hysteresis).
   - Settings uses its own `settingsSidebarAutoCollapsed` and `settingsColumnFloating` flags in `CollapseState` so leaving Settings at `948...971` never leaves tabs folded. Sidebar toggle and drag are disabled while Settings forces icons.
   - Hidden mounted tabs compute their width from their own mode and the user's saved sidebar (never Settings' forced-compact `availableWidth`), so opening/closing Settings never resizes or scrolls the hidden Life thread.
   - At `1280` (open): `216 + 200 + 864`; `1280` (icons): `72 + 216 + 992`; `1100`: `72 + 200 + 828`; `900`: `72 + floating + 828`.
   - Floating column below `1100` is a `ZStack` child inside the opaque Settings cover (never an `.overlay` in `MacShell.swift`, respecting `thread-covers.test.ts`).
   - Column top padding clears `MacTitlebarZoom.stripHeight` (`52` pt) when not full-screen so title-bar double-click (#6310) never catches clicks in the settings column.

5. **Single-owner Escape & narrow button room (Review #5):**
   - Under `?in=app`, `overview.js` posts `{ kind: "overlay_state", open: Bool }` whenever a panel, Activity, or sub-screen opens/closes, accepts `life:close-overlay` to close the active overlay, and forwards `Escape` to Swift (`{ kind: "escape" }`).
   - Swift owns one Escape order: floating column → overview panel/Activity → one page back → Overview → leave Settings.
   - Resign first responder on back navigation and when opening the floating column so the hidden web view never swallows Escape.
   - `overview.css` reserves `56` px leading inset on `.home > header` when `.has-leading-button` is set below `1100` for the `44` pt glass column button.

6. **Compile-time seams only — zero runtime phone/desktop branches (Review #6 & #7):**
   - No `SettingsLayout` environment value and no runtime `if desktop` in shared views.
   - PR 1 needs no layout seams on `SettingsPageScaffold`, `PicturePage`, `PlaceTileGrid`, `NamedPlaceRow`, `ChangedByYouRow`, or `SettingsPageView` (PR 2–4 will add same-named functions in `Settings/Phone/` and `Settings/Mac/`: `settingsPageFoot`, `settingsPageColumn`, `settingsColumns`, `placeTilesAcross`, `NamedPlaceRow`, `ChangedByYouRow`).
   - Reuse `life.isOutOfReach` and `LastKnownLine` directly; no new out-of-reach wording.

7. **Rehome `SettingsHome` responsibilities on Mac (Review #8):**
   - `MacSettingsShell` mounts `FixRows` at the column's foot alongside the Update / Finish setup foot notice (`SettingsReminders` `"Remind me later"` context menu), runs `forgetSolved()`, refreshes settings/integrations/agents/permissions on open and return, and applies `.notesOpening(.settings)`.

## Every phone Settings page and where it lives on Mac

| Phone page (`SettingsPath` / `SettingsHome`) | Where it lives on Mac |
|---|---|
| `SettingsHome` | Replaced by `SettingsColumn` + `SettingsPane`: Overview pane holds the original map/headline/button, column holds areas + foot notice + `FixRows` |
| `.area(.pendant)`, `.more(.pendant)`, `.ownerVoice*` | Pendant row hidden in column; reachable via Overview Voice chip or deep link → `PhoneOnlyPage` titled `"Pendant"` |
| `.area(.phone)` | Column → **Phone** |
| `.area(.computer)` | Column → **Computer** |
| `.area(.interruptions)` | Column → **Interruptions** |
| `.area(.automation)` | Column → **Automation** |
| `.area(.aiUsage)` | Column → **AI usage** |
| `.preferences` | Column → **Preferences** |
| `.area(.privacy)` | Column → **Privacy** |
| `.area(.security)` | Column → **Security** |
| `.all` | Column → **All settings** |
| `.developer` | Column → **Developer** (when enabled) |
| `.updates` | Column foot notice (**Update ready**) + Computer → Updates |
| `.computerSetup` | Column foot notice (**Finish setup**) + Computer → Connection and setup |
| `.more(...)`, `.defaults(area)` | Inside each area page (PR 1); inline / grouped in PR 4 |
| `.ai(...)`, `.privacy(...)`, `.profile(...)`, `.goalEdit`, `.addLanguage`, `.preference`, `.learnedSkill`, `.history`, `.vault`, `.computerSleep`, `.rememberedScreen`, `.connectionAndSetup`, `.connectionDetails`, `.speechToText`, `.agents`, `.agent`, `.messagingNetworks`, `.messagingNetwork`, `.chatFilters`, `.chatFilter`, `.textAndSpacing`, `.phone`, `.voiceRecognition`, `.lightGuide`, `.section`, `.value`, `#if DEBUG .captureDump` | Pushed inside `SettingsPane` under their mapped column row |
| `.reconnectNetwork` | Modal `NetworkSignIn` sheet (unchanged) |

## Files touched (PR 1)

- **New:**
  - `apps/ios/Kit/Sources/LifeNavigation/Navigation/SettingsColumnRow.swift`
  - `apps/ios/Kit/Tests/LifeConnectorTests/SettingsColumnRowTests.swift`
  - `apps/ios/Life/Settings/Phone/SettingsOpening.swift`
  - `apps/ios/Life/Settings/Mac/SettingsOpening.swift`
  - `apps/ios/Life/Settings/Mac/OverviewPane.swift` (replaces `SettingsTopFlow.swift`, full height)
  - `apps/ios/Life/Settings/Mac/SettingsColumn.swift`
  - `apps/ios/Life/Settings/Mac/SettingsPane.swift`
  - `apps/ios/Life/Settings/Mac/MacSettingsShell.swift`
- **Modified:**
  - `apps/ios/Kit/Sources/LifeNavigation/Navigation/MacColumnLayout.swift` + `MacColumnLayoutTests.swift`
  - `apps/ios/Life/Root/Mac/MacShell.swift`
  - `apps/ios/Life/Root/OutsideThread.swift`
  - `apps/ios/Life/Settings/Areas/SettingsHome.swift` (remove `SettingsTopFlow()` call only)
  - `apps/ios/Life/Settings/Areas/SettingsRouting.swift`
  - `apps/ios/Life/Settings/Mac/PhoneOnlyPage.swift` (title `"Pendant"` for pendant routes)
  - `apps/ios/Life/Settings/Mac/OverviewBridge.swift` + `OverviewWebView.swift`
  - `apps/server/src/host/status/overview/overview.js` + `overview.css` + `overview-in-app.test.ts`
- **Deleted:**
  - `apps/ios/Life/Settings/Phone/SettingsTopFlow.swift`
  - `apps/ios/Life/Settings/Mac/SettingsTopFlow.swift`

## Verification (PR 1)

- **Kit tests:** `SettingsColumnRowTests` (exhaustive every `SettingsPath` + every `SettingsLinks` entry); `MacColumnLayoutTests` (`.settings` at `900`, `1000`, `1099`, `1100`, `1263`, `1264`, `1280`, hidden thread width unchanged, tabs restored after leaving Settings).
- **Page tests:** `overview-in-app.test.ts` Escape with panel open, with Activity open, and with nothing open.
- **Builds & gates:** Mac Catalyst + iOS builds on build host; `ios-destinations`, `design-decisions`, `what-leaves`, `swift-ast`, `swift-lint`, `ts-static` lint; hosted `portable.yml -f group=static`.
- **Phone proof:** Before/after iPhone and Duo captures per seam (pixel-identical) + `repro.sh` launch-stack sweep at `640K` and `1024K` next to `main`.
- **Catalyst proof:** Rendered pictures at `900`, `1000`, `1100`, `1280` (tabs open & folded, light & dark, made-up data) if the build host can render them; otherwise report plainly.

## Milestones (PR 1)

- [ ] Kit `MacColumnLayout.ContentMode.settings`, `SettingsColumnRow`, and unit tests · M1
- [ ] Escape bridge & narrow-button inset in `overview.js`/`overview.css`/`OverviewBridge` + page tests · M2
- [ ] `SettingsOpening` seam, `OverviewPane`, `SettingsColumn`, `SettingsPane`, `MacSettingsShell`, `MacShell` wiring, delete `SettingsTopFlow` · M3
- [ ] Builds, `repro.sh` sweep, phone before/after captures, Catalyst pictures, static CI, stacked PR · M4

## PR 4: named places in place, one "Changed by you", no Developer tile

Work-Outcome: on the Mac, everything in an area is on its one page, what he changed is in one list, and nothing is listed twice.

### Against the code of 29 Dec (`bad33ed0b5`)

**Delivered by PRs 1 to 3:** none of PR 4 itself. `NamedPlaceRow` still opens a page on every area, `ChangedByYouRow` still sits on the area and named-place pages, and the Developer tile is still in `ConnectionAndSetupTiles`. What it builds on is in: the `Settings/Phone` and `Settings/Mac` pairs, `settingsColumns`, `macSettingsPaneWidth`, the column, `SettingsColumnRow`, `MacSettingsAvailability`.

**Moved since, and what each means here:**

| Change | Meaning for PR 4 |
|---|---|
| Plugins (column row and pages, settings in answers #6489, voices #6505) | A plugin's setting has a `.section` home, whose area is Computer: in the grouped "Changed by you" it sits under Computer, as it is counted there today |
| Recording privacy (#6358), new voices, message notifications (#6427) | Pendant ones stay phone-only; Interruptions' area page gained a row, no tile. No conflict |
| Updates read from the environment (#6366), reported pendant (#6452), live voice (#6466, #6496), labels (#6434) | No conflict |
| Open #6514 (speech model consent, remove a network, history cost) | Adds `SpeechModelsRow` in `ComputerRows`, which PR 4 also edits (other lines). Rebase onto it if it lands first; the new row stays above Backup |
| Open #6504 (agents in the top pill) | Edits `MacShell.swift`; PR 4 doesn't |
| Open #6485 | No Settings files |

Seen, not PR 4's: `SettingsMap.place(of:)` puts Speech to text under Pendant (phone-only page on Mac) while `ComputerRows` and `SettingsColumnRow` put it under Computer.

### Decisions

<<<<<<< HEAD
1. **Which pages fold in.** Phone, Computer, Interruptions, Automation, AI usage, Privacy. Pendant is phone-only on the Mac; Security has no named place. Each place draws below both columns in this order: its title as a `SettingsGroupTitle` ("Connection and setup"), its tiles, then its rows. The row that led there goes.
2. **One content, two hosts.** Each place becomes a shared `NamedPlaceContent(area:)` made of three pieces that already exist: its tiles view, its rows view and its reads (`.task`s), moved together. The phone's pushed page is `NamedPlacePage` around those pieces and renders as before. `LastKnownLine` stays where the pushed page draws it today, outside the shared tiles; the Mac host draws one for the areas whose own page has none (all but Computer).
=======
1. **Which pages fold in.** Phone, Computer, Interruptions, Automation, AI usage, Privacy. Pendant is phone-only on the Mac; Security has no named place. Each place draws below both columns in this order: its title as a `SettingsGroupTitle` ("Connection and setup"), its tiles, then its rows in `settingsColumns` (one group a side; an empty side falls back to one column of at most 560). The row that led there goes.
2. **One content, two hosts.** Each place is split into shared pieces that already exist: its tiles view, its rows views and its reads (`.task`s), attached to one container. The phone's pushed page is drawn around those pieces and renders as before. `LastKnownLine` and `ReadWait` stay in the pushed page, outside the shared pieces; the Mac host draws a `LastKnownLine` for the areas whose own page has none, and a `ReadWait` for Computer only, and only while the computer is in reach (out of reach the page's own card says so), so no spinner or error shows twice.
>>>>>>> b92233eec9 (Mac Settings: the unreachable computer is said once)
3. **Seams, same name in `Settings/Phone/` and `Settings/Mac/`** (new file `SettingsNamedPlace.swift` in each):

   | Seam | Phone | Mac |
   |---|---|---|
   | `namedPlaceRow { row }` | the row | `EmptyView` |
   | `namedPlaceBelow(area)` | `EmptyView` | the place in place |
   | `changedByYouRow { row }` | the row | `EmptyView` |
   | `developerTile { tile }` | the tile | `EmptyView` |
   | `PlaceTileFit` (`DynamicProperty`: `across(count:)`, `isStacked`) | 2 across, stacks at accessibility sizes (today) | 3 for three tiles, else 4; 2 when the page is one column; 1 at accessibility sizes; picture always over words |

   No value of the desktop is read in a shared view. `PicturePage` takes `place: SettingsArea?` (default nil) and calls `namedPlaceBelow` after `settingsColumns`; `AIUsagePage` and `PrivacyPage` call it directly after their last block.
4. **Old routes land on the area page.** A pure `SettingsColumnRow.macPath(_:)` maps `.more(area)` to `.area(area)`, `.connectionAndSetup` to `.area(.computer)` and `.defaults(_)` to `.defaults(nil)`. One Mac helper applies it everywhere the Mac pushes a Settings page (`openSettingsOnPlatform`, `replaceSettingsOnPlatform`, `pushSettingsSteps`, `openSettingsFromColumn`, `openSettingsFromOverview`), before any early return. A mapped step that is already the top page is a no-op; otherwise it replaces the pages over Settings, so no area is stacked twice and Back walks as the column says. Links, search results, answers and notifications keep working; the path enum keeps `.more` for the phone.
5. **One "Changed by you".** `.defaults(SettingsArea)` becomes `.defaults(SettingsArea?)`; `nil` is every area, grouped under each area's name in `SettingsArea.allCases` order, Developer's settings left out as today. New `SettingsColumnRow.changedByYou` after All settings, with the count in muted type at the right; shown while the count is above 0 or its page is open (so "Put back" on the last one doesn't pull the row from under him). `row(for: .defaults)` returns it. The phone only ever builds `.defaults(area)` and its page is unchanged.
6. **Developer.** The tile goes on the Mac only; the column's row (PR 1) is the one way. The phone keeps the tile.
7. **Search.** The Mac keeps the place names as results ("Accounts and models"); they open the area page at its top (no scroll to the section).

### Files

| File | Change |
|---|---|
| `Kit/…/Navigation/SettingsColumnRow.swift` | `changedByYou`, `macPath(_:)`, `macSections(showsChangedByYou:)` |
| `Kit/…/Navigation/SettingsRoutes.swift` | `.defaults(SettingsArea?)` |
| `Kit/…/Navigation/SettingsPageLayout.swift` | `tilesAcross(count:paneWidth:isAccessibilitySize:)` |
| `Life/Settings/Phone/SettingsNamedPlace.swift`, `Mac/SettingsNamedPlace.swift` (new) | the seams above |
| `Areas/NamedPlace.swift` | grid and tile read `PlaceTileFit`; `NamedPlaceFoot` uses `changedByYouRow` |
| `Areas/ConnectionAndSetupPage.swift`, `SettingsMorePage.swift`, `PhoneMorePage.swift`, `AIMorePages.swift` | split into shared content plus the pushed page; `developerTile` |
| `Areas/PicturePage.swift` | `place` |
| `Areas/ComputerPage.swift`, `PhoneAreaPage.swift`, `InterruptionsPage.swift`, `AutomationPage.swift`, `AIUsagePage.swift`, `PrivacyPage.swift`, `SecurityPage.swift` | wrap the row, add the place, wrap "Changed by you" |
| `Areas/ChangedByYouPage.swift`, `SettingsPageView.swift` | optional area, groups, ask |
| `Mac/SettingsColumn.swift`, `Mac/SettingsOpening.swift` | the row with its count; the mapping helper |
| `Kit/Tests/…/SettingsColumnRowTests.swift`, `SettingsPageLayoutTests.swift` | below |

`bun run ios:project` after adding files (the `.xcodeproj` is generated).

### Tests that fail before and pass after

- `macPath`: every `.more(area)`, `.connectionAndSetup` and `.defaults(area)` maps as in decision 4; every other path, and every `SettingsLinks.pages` step, is unchanged or one of those.
- No `SettingsLinks` entry, mapped, ends on a page the Mac no longer draws by itself.
- `row(for: .defaults(nil)) == .changedByYou`; `macSections` has it only when asked, after All settings and before Developer.
- `tilesAcross`: 3 tiles give 3, any other count 4, one-column widths 2, accessibility 1, at panes of 828, 864, 992 and 1300.
- `ios-destinations.test.ts` (existing) proves each seam exists on both sides and no Mac type is named by shared code.

View placement itself has no unit test: the Catalyst pictures are its proof.

### Proving the phone unchanged

1. `bun run ios:regression --base origin/main` (iPhone 18 Pro and Duo poses, light and dark; on the Mac mini or hosted CI, never the owner's MacBook). Expected: no differing picture, and no `Life.app` bundle difference.
2. Its catalog and flows don't reach every page touched, so capture base and head by made-up fixtures (`fixtures/wire/life/read_settings.json`, `read_integrations.json`, paired pendant) on iPhone and Duo: the six area pages, Security, each named place, Changed by you, Developer on in Connection and setup. Compare below the status bar; verify the two builds differ by hash.
3. Launch-stack check: the `repro.sh` of PR 1 is not in the repo, so build base and head for the simulator with `OTHER_LDFLAGS='-Wl,-stack_size,0xa0000'` (640K) and `0x100000` (1024K), launch, and open Settings. Head must survive every case base survives.

### Pictures (Mac Catalyst, made-up data, never committed)

Wide (1280, tabs open) and narrow (900, column floating), each dark and light: the six area pages scrolled to their place, Connection and setup with developer mode on, "Changed by you" with changes in three areas, the column with its count. Also one at 1440 (4 across at full width) and one opened from a `…/more` link.

### PR body lines

- `iPhone:` unchanged: same rows, pages and tiles; proven by the captures above. iPhone Duo too.
- `Mac app:` each area page holds its named place's tiles and rows; one "Changed by you" in the column; the Developer tile is gone (its column row stays).
- `Android:` unchanged: its own code, and this is the Mac's desktop layout.

### Looks the approved spec doesn't settle (his pick; default in bold, closest to what exists)

The pictures do settle: the place's title over its tiles, tiles with picture over words, 4 across (3 for three), the muted count.

1. A last row with fewer tiles than columns (five tiles in Connection and setup and in Agents and apps; two under Memory and Messaging): **same width as the others, left aligned**, or stretched across as the phone does.
2. The rows under the tiles (and "Setup not finished", "Replace…"): **one column, at most 560, left aligned**, or the full 1000.
3. "Unlock from iPhone" tile on the Mac: the approved picture shows Computer without it, today's Mac page draws it. **Keep it** (no setting lost).
4. "Changed by you" group headings: **the existing group title with the area's name**.

### Milestones (PR 4)

- [ ] Kit `macPath`, `changedByYou`, `tilesAcross` and their tests · N1
- [ ] Seams, shared place content, area pages · N2
- [ ] One "Changed by you": page, column row, routes · N3
- [ ] Builds, phone proof, Catalyst pictures, static CI, PR · N4
