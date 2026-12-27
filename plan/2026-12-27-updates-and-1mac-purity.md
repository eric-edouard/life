# Plan: 1-Mac Purity, Phone Updates Clarity & Satellite Updates

**Status:** Approved by owner (Flow 1: **C** This Mac + L menu · Flow 2: **A** One button · Flow 3: **A** One quiet row + Faithful Hardware Form-Factor everywhere).  
**Target branch:** `t3/updates-clarity-and-1mac-purity` off `origin/main`.

---

## Product Invariant
The normal **1-Mac 1-phone** user must see **zero** satellite UI on the Overview map, in source panels, or on the phone Updates screen. A helper computer is an opt-in edge case that appears only once paired.

---

## 1. Normal 1-Mac Overview Purity (Owner Pick: Variant C — "This Mac panel + L menu")

**Problem:** `overview-map.js` currently renders `.trib.empty` (a faint laptop icon + `"Add a computer"`) right on the primary Overview map even when `satellite === null`.

**Changes:**
1. **`apps/server/src/host/status/overview/overview-map.js` & `overview.css`:**
   - Hide `.trib` (`trib.hidden = sat === null`) whenever no helper computer is paired. Zero satellite glyphs on the 1-Mac map.
   - When a helper IS paired (`sat !== null`), render Version B's faithful device glyph + river + `.low` satellite source list.
2. **`apps/server/src/host/status/overview/overview-panel.js` & `overview.js`:**
   - Inside the primary computer hub panel (when clicking your Mac/PC), add one quiet bottom row **`Add a computer`** (only when `sat === null`) that opens the existing `satellitePanelOf` pairing-link drawer.
3. **`apps/mac/Sources/LifeApp/MenuBar.swift` & `OverviewWindow.swift`:**
   - Add a quiet **`Add a computer…`** item in the Mac `L` menu bar (opening Overview focused on the `Add a computer` drawer) — kept clearly separate from `Move to another computer…`.
4. **`apps/mac/Sources/LifeApp/SetupSteps/SatelliteHelperView.swift`:**
   - Update helper pairing copy to *"click your computer (or the L menu), then Add a computer"*.
4. **Tests:** Update overview render/DOM tests to assert `.trib` is hidden when `satellite === null` and visible when paired, and that the Mac hub panel exposes `Add a computer` when unpaired.

---

## 2. Phone Updates Failure & Recovery Clarity (Opus Pick: Variant A — "One button", iOS + Android)

**Problem (observed live on `1.1.0 → 1.2.0`):**
- `UpdateDriver.swift` + `UpdateSession.swift` drop the failure reason (`reason: nil` → *"Life doesn't know why"*) and strip `capabilities` to `["check"]` (hiding `"Try again"`).
- `UpdatesPage.swift` (on `origin/main`) stacks **both** `Check again` and `Check for updates` in failure/recovery states.
- A stale failed `transaction.json` (`1.2.0`) keeps showing `1.2.0 ready` + `"The update stopped"` even after a newer version (`1.3.0`) is available.
- Raw iOS build string (`20261227.0234`) is shown instead of calm version copy.

**Changes:**
1. **Mac failure reasons & retryability (`apps/mac/Sources/LifeApp/UpdateDriver.swift`, `UpdateSession.swift`, `apps/mac/Sources/MacRecovery/Observation.swift`):**
   - Pass explicit machine-readable `reason` codes into `UpdateStatus`:
     - `restartTimeout` (when `prepared` / `restarting` exceeds the 5-minute window before restart)
     - `download` (Sparkle download error)
     - `diskSpace` (already supported)
     - `permission` (when macOS requires an interactive click)
   - When `dataState == "untouched"` (failed before write boundary) and an eligible update is still offerable, preserve `"retry"` in `capabilities` and issue a fresh `recoveryOfferId` so the phone can offer **`Try again`** directly.
   - When Sparkle discovers a newer target (e.g. `1.3.0` superseding failed `1.2.0`), supersede the stale failed status cleanly so the phone offers **`Update to 1.3.0`**.
2. **Phone Updates UI (`apps/ios/Life/Settings/UpdatesPage.swift` + Android `apps/android/app/src/main/kotlin/com/ericedouard/life/update/UpdatesPage.kt` & `UpdateWords.kt`):**
   - **One primary button per state (never two stacked Check buttons):**
     - Up to date: `Check for updates` (only when idle!)
     - Update ready: `Update` (+ quiet `Later`)
     - Failed, retryable: `Try again`
     - Failed, newer version available: `Update to <version>`
     - Needs click on Mac: `See my computer` (opens existing screen-view route)
     - Updating: no button
   - **Calm copy:** map `restartTimeout` → *"The update didn't restart in time. Your data is safe — nothing changed."*; truly unknown failure → *"It stopped before changing anything."*
   - **Friendly phone version label:** `"Life <shortVersion>"` + status subtitle instead of raw build stamp `20261227.0234`.
3. **Tests:** Unit tests for `UpdateSession` / `UpdateDriver` reason propagation + retry capability + newer-version superseding, plus iOS & Android `UpdatesPage` state matrix tests verifying never >1 check button.

---

## 3. Satellite Updates — Auto-Check + Quiet Phone Visibility (Opus Pick: Variant A — "One quiet row")

**Problem:**
- `LifeApp.swift` returns early in `isSatelliteHelperOnly` before wiring `updates?.apply(automatic: on)`, so helper Macs never auto-check Sparkle.
- `/satellite/heartbeat` carries no app version or update state, so the primary host and phone have zero visibility into helper Mac versions.

**Changes (preserving parked-Mac isolation & least privilege):**
1. **Helper Mac auto-update (`apps/mac/Sources/LifeApp/LifeApp.swift` & `SatelliteHelperView.swift`):**
   - In `isSatelliteHelperOnly`, enable Sparkle automatic checks (`updates?.apply(automatic: true)`) without starting `Supervisor` or touching primary state.
   - In `SatelliteHelperView.swift`, add one quiet status line: `"Life <version> · Updates automatically"` (and a button only if macOS requires a click).
2. **Heartbeat & Primary Read-Only Projection (`apps/server/src/host/connector/satellite-status.ts`, `apps/server/src/host/http/satellite-routes.ts`, `apps/server/src/host/http/host-update-routes.ts`):**
   - Extend `SatelliteHeartbeat` with optional `appVersion?: string` and `updateState?: "current" | "updating" | "needsClick" | "available"` (+ `availableVersion?: string`).
   - Include optional `satellite?: { name, version, updateState, availableVersion }` in `GET /host-update` **only** when a helper Mac is paired (omitted completely for 1-Mac users).
   - No new outbound hosts (`SECURITY.md` unchanged; Sparkle already checks Life's public `appcast.xml`).
3. **Phone Updates UI (`UpdatesPage.swift` & `UpdatesPage.kt`):**
   - **1-Mac user (`satellite == nil`):** zero change — identical 2-device screen.
   - **2-Computer user (`satellite != nil`):** one quiet row below the 2-device stage showing `"<Helper Name> · Life <version> · Updates automatically"`, turning red only if `updateState == "needsClick"`.
4. **Optional Phase 2 (not in this first pass unless requested):** If we ever want explicit phone-triggered remote install on a satellite, add a signed `pendingUpdate` flag in `/satellite/config` polled by the helper. Keeping the helper auto-updating via Sparkle + surfacing `needsClick` on the phone avoids half-done updates when the laptop lid is closed (as Opus noted in Variant C).

---

## 4. Unified Device Identity & Live UI States Everywhere (Owner Approved: Yes to All 6 Picks)

**Canonical source of truth (`apps/server/src/wire/host-computer.ts`):**
```ts
HostComputer = { shape: "laptop" | "mini", hasScreen?: boolean }
SatelliteLiveState = "never_seen" | "offline" | "asleep" | "paused" | "updating" | "awake"
```

- **One name (`hostComputer`):** shared across `read_settings`, `overview.computer`, `overview.satellite`, `/satellite/heartbeat`, `GET /host-update`, and `/satellite/config` (so the helper knows what the main computer is!).
- **`hasScreen` semantics:** laptops never send it; on a mini, missing defaults to screened and only `false` means headless.
- **Detection fixes:** classify Mac mini / iMac / Mac Studio / Mac Pro as `"mini"` (desktop) instead of `"laptop"`, keep last-known `HostComputer` on probe error instead of guessing `"laptop"`, and refresh via 15s TTL on primary + every heartbeat/wake on satellite.
- **Forward-compatible heartbeat:** drop `.strict()` on `SatelliteHeartbeat` so newer helpers never look offline on older primaries; document `shape`, `hasScreen`, `appVersion`, and `updateState` in `SECURITY.md`.
- **Single deterministic helper state precedence (computed once on server):** `never_seen > offline > asleep > paused > updating > awake`.
- **Approved 6 UX picks:**
  1. Laptop lid shuts on phone when asleep or offline.
  2. Life's `L` appears only on the main computer; helper screen is lit but empty.
  3. Two bars mean paused.
  4. Overview map draws your main computer under the `L`.
  5. Phone keeps device pictures visible during an update.
  6. Android Updates gets the same device pictures as iPhone.
- **Zero leftovers across all 4 platforms:**
  - Web Overview: one borderless `deviceGlyph(hostComputer, state)` for hub, helper, `Collect on` cards, and satellite panel; remove dead `.trib.empty` / `"Add a computer"` map code.
  - Mac: hide `Add a computer…` in `MenuBar.swift` when a helper is already paired; render faithful primary & helper shapes in `SatelliteHelperView.swift` (no hardcoded `laptop -> Mac mini`).
  - iOS: shut-lid state in `LaptopPicture.swift`, merge duplicate drawing in `NamedPlace.swift`, fix headless mini in `ComputerStill.swift` / `ComputerScreenNotice.swift` (`"Open its lid"` only for laptops), show faithful helper shape & no `L` on helper in `UpdatesPage.swift`.
  - Android: decode `hostComputer` in `SettingsView.kt`, unify 3 separate laptop drawings (`ComputerPages.kt`, `ConnectionAndSetupPage.kt`, `DayPictures.kt`) into one `ComputerPicture` supporting laptop (open/shut lid), mini + screen, and headless mini, fix `"Open its lid"` in `ComputerScreenNotice.kt`, and show device pictures on `UpdatesPage.kt`.

---

## Verification Plan (after approval)
- `bun test` on updated server/overview/satellite-routes tests.
- `Static checks (Linux)` green on PR.
- Swift/Kotlin compile & unit tests via CI / Mac mini (`mini` skill), never heavy builds on this MacBook.
- Live verification on Mac mini (`1.3.0+`) + parked MacBook Pro + iPhone (both unpaired 1-Mac check and paired 2-computer check).
