# Plan: MacBook Satellite UI — Version B ("Two computers") (PR 2B)

- **Date:** 2026-12-26 (R3 — addresses Astra R2 blockers #1–#5)
- **Branch:** `t3/satellite-ui-version-b` (off `origin/main` `90e0266202`)
- **Owner pick:** Version B ("Two computers") from Opus 5.6's showcase (`satellite-ux-variants.html`).
- **Scope:** Shared Mac + Windows Overview Map UI, parked MacBook helper window, satellite heartbeat + pause/resume + paste-only single-use pairing link.

## Goals & Decisions

1. **Version B ("Two computers") on the shared Overview Map** (rendered identically in Mac `OverviewWindow` and Windows web overview):
   - Draw the paired helper Mac between its collected sources (`Photos`, `Remember the screen`) and the primary computer hub.
   - When the helper is asleep or offline, close its laptop lid and draw its river line dotted; when broken/reauth, draw it red and stopped short.
   - Promote **Remember the screen** (`screen-words`) to a map source row (separate from `screentime` / Screen Time), preserving its existing `overview-screen.js` drill-down (15 min / 1 hr / Today forget + excluded apps) on the source panel.
   - In each moveable source's side panel, show Version B's **Collect on** two-computer picker (primary computer vs helper laptop). On Windows, `Photos` disables the local PC option ("Needs a Mac") and enables satellite Photos when paired.
2. **Wording:** Call the secondary Mac a **"helper"** (*Use as helper*, *Helping your Mac mini*), matching Opus 5.6's approved Version B copy.
3. **Pairing v1 (paste-only, no custom URL scheme):** Reuse PR #6091's single-use OAuth pairing code + `satelliteProof` (5-minute TTL matching `oauth.ts:49`) via **"Copy a link"** (`https://<primary>/satellite-pair#code=<code>&proof=<proof>` or opaque `life-pair:v1:...` paste token — **no OS custom URL scheme** to avoid scheme interception/hijack). The helper UI parses the pasted link strictly, displays the exact HTTPS destination host for explicit owner confirmation before any network call, and passes the payload to `bun life satellite pair-url` over **stdin** (never process argv).
4. **Pause vs Disable:** Pausing on the helper halts capture & uploads with a distinct non-purging outcome, **preserving** the unsent screen spool and photo sync state. Disabling a collector or disconnecting purges unsent captures as in PR #6091.
5. **Heartbeat privacy disclosure (needs owner OK before merge):** Heartbeat sends computer name, collector on/off switches, paused state, sleep/awake state, and missing permission names to the owner's own primary Life host every 5 minutes (and on pause/resume/sleep/wake, including while paused so the primary displays "Paused"; stops completely on Disconnect/Unpair).

## Architecture & Changes

### 1. Backend: Heartbeat, Pause/Resume, Pairing & Disconnect

- **`apps/server/src/host/connector/oauth-store.ts`**
  - Expose `satellite: boolean` on `readPairedApps()` entries (derived from stored client/grant `satellite` flag).
  - Enforce **single-helper** pairing: when authorizing a new `satellite: true` client, revoke any prior `satellite: true` client(s) and remove `LIFE_STATE_DIR/satellite-status.json`.
- **`apps/server/src/host/http/auth.ts`**
  - Explicitly register `POST /satellite/heartbeat` and `POST /satellite/unpair` in the `satellite: true`-only route allowlist (`auth.ts:190`). Ordinary app, phone, and agent tokens are rejected (`403`).
- **`apps/server/src/host/http/satellite-routes.ts`**
  - Add `POST /satellite/heartbeat` (strict `satellite: true` token; body cap 4 KB):
    ```ts
    const SatelliteHeartbeat = z.object({
      collectors: z.object({ photos: z.boolean(), screenWords: z.boolean() }).strict(),
      missingPermissions: z.array(z.enum(["screen_recording", "full_disk_access"])).max(4),
      name: z.string().trim().min(1).max(80),
      paused: z.boolean(),
      state: z.enum(["awake", "sleeping"]),
    }).strict();
    ```
    Persists per-`clientId` status in `LIFE_STATE_DIR/satellite-status.json` under `withSyncLock`, stamping server `lastSeenAt` and preserving `lastSyncedAt`. Updates `lastSyncedAt` on successful `/satellite/screen-words` and `/satellite/photos` commits.
  - Extract one shared `disconnectSatelliteOnPrimary(clientId?)` helper used by BOTH `POST /satellite/unpair` and `POST /overview/satellite/disconnect`: revokes the target `satellite: true` client(s) (or all paired satellite clients when initiated from primary), removes the matching `satellite-status.json` entry, and when the active helper is disconnected, **disables capture first** (`screen.remembersWords = false`, removes `"photos"` from `sources`) before resetting `.source` to `"local"`. Already-local collectors and synced history are untouched.
  - Add `POST /satellite/unpair` (strict `satellite: true` token): invokes `disconnectSatelliteOnPrimary(callerClientId)`.
- **`apps/server/src/host/status/overview/overview-page.ts` & `apps/server/src/host/http/status-reads.ts:627` (shared overview router mounted by BOTH Mac `server.ts` and Windows `setup-server.ts:723`)**
  - Mount `POST /overview/satellite/pair-link` and `POST /overview/satellite/disconnect` under `/overview/*` on the shared overview router so Mac's `status-reads.ts:627` `/overview/*` dispatcher and Windows' `setup-server.ts:723` both reach them through one handler.
  - Enforce loopback `LIFE_CONNECTOR_KEY` AND strict same-origin POST guard that **rejects missing `Origin` headers** (`Origin` must be present and match the exact loopback origin) on both Mac and Windows.
  - `POST /overview/satellite/pair-link`: generates a fresh single-use 5-minute pairing code + `satelliteProof` via existing OAuth pairing store, returns `{ link, origin, expiresAt }` (or `409 { error: "no_remote_origin" }` if connector has no HTTPS origin). Never logs `code` or `proof`.
  - `POST /overview/satellite/disconnect`: invokes shared `disconnectSatelliteOnPrimary()`.
- **`apps/server/src/host/cli.ts:256`, `satellite-store.ts`, `satellite-runner.ts`, `satellite-command.ts`**
  - **Retire argv pairing secrets:** remove `cli.ts:256`'s secret-printing pairing command output and remove `satellite-command.ts:227`'s `pair <origin> <code> <proof>` argv secret path. Replace with paste-only `pair-url` reading the pairing link strictly from **stdin** (never argv), parsing `https://` origin + required `code` & `proof`, redacting secrets from all errors/logs, invoking `pairSatellite`, and bootstrapping the LaunchAgent.
  - Add optional `paused?: boolean` (default `false`) to `SatelliteConfig` (`strict()`).
  - Add `bun life satellite pause` and `bun life satellite resume`: update `config.paused` atomically without touching spool or photo DB, and send an immediate best-effort heartbeat.
  - Real LaunchAgent lifecycle in `satellite-command.ts`: `install-agent` writes the plist AND runs `launchctl bootout` (ignore missing) + `launchctl bootstrap gui/<uid> <plist>`; `unpair` sends best-effort `POST /satellite/unpair` (if offline/failed, clearly reports in JSON/UI that local credentials & spool were purged while primary revocation remains unconfirmed until disconnected on the primary), runs `launchctl bootout gui/<uid>/com.ericedouard.life.satellite`, deletes the plist, and purges local credentials + spool + photo sync DB.
  - Non-purging pause in `satellite-runner.ts`: return a distinct `"paused"` outcome (never entering the `disabled` / `409` purge paths). Recheck `readSatelliteConfig()?.paused === true` before screen capture callback, before each screen flush, before photo scan, before each photo chunk upload, AND **inside `authedSatelliteFetch` (`satellite-runner.ts:133–143`) after token refresh and immediately before every collector request and retry** (while still allowing `POST /satellite/heartbeat` when paused). Send heartbeat on loop start, every 5 min, on pause/resume, and on `SIGTERM`/sleep (`state: "sleeping"`), guarded by the existing `expectedOrigin` + `clientId` pairing-identity check.

### 2. Windows Photos Support & Overview Wire / Controls

- **`apps/server/src/sources/photos/photos.ts:916`, `apps/server/src/memory/units/sources.ts:57`, `apps/server/src/host/status/overview/overview-actions.ts:23`**
  - Keep `photos` in the dynamic source registry on Windows (instead of statically dropping it at module load via `macOnly`), gating **local** Photos access on macOS while allowing **satellite** Photos to be selected before satellite mode is enabled (whenever a helper is paired) and dynamically readable afterward without restarting the Windows host.
  - Update `overview-actions.ts:23` (`sourceHere`) and `overview-controls.ts` so `photos` is selectable/switchable to `"satellite"` on Windows while keeping `"local"` disabled ("Needs a Mac").
- **`apps/server/src/wire/overview.ts` & `apps/mac/Sources/LifeAppWire/Overview.swift`**
  - Add optional `collectedOn: z.enum(["primary", "satellite"]).optional()` to `OverviewNode`.
  - Add optional `satellite: OverviewSatellite.nullable().optional()` to `Overview`:
    - `clientId`, `name`, `health` (`"ok" | "away" | "off" | "broken"`), `line`, `status`, `lastSynced` (`string | null`), `paused` (`boolean`), `isSleeping` (`boolean`), `collects` (`string[]`), `missingPermissions` (`string[]`).
- **`apps/server/src/host/status/read-overview.ts`, `source-nodes.ts`, `overview-controls.ts`**
  - Join `readPairedApps().filter((a) => a.satellite)` with `satellite-status.json` (revoked clients ignored).
  - Derive helper state: `state === "sleeping"` → `"away"` ("Asleep since HH:MM"); `now - lastSeenAt > 15 min` → `"away"` ("Last seen HH:MM"); `paused` → `"off"` ("Paused"); else `"ok"` ("Synced X min ago").
  - Promote **Remember the screen** (`id: "screen-words"`, separate from `screentime`) to a map source row in `sources` with `collectedOn`, carrying its existing `screen-words` control + `overview-screen.js` drill-down (15 min / 1 hr / Today forget + excluded apps).
  - Add `collect-on:photos` and `collect-on:screen-words` controls (`local` vs `satellite`, using `changeSetting`; on Windows, `collect-on:photos` disables `local` with "Needs a Mac").
  - Update shared `fixtures/overview/*.json` and verify both TS and Swift `OverviewState` decoders.

### 3. Shared Mac + Windows Overview Map UI

- **`apps/server/src/host/status/overview/overview-map.js`, `overview-panel.js`, `overview-draw.js`, `overview.css`, `overview.js`**
  - Render `.low` sub-list on the left for `node.collectedOn === "satellite"` rows.
  - Render `.trib` helper computer button between `.low` and `.hub` (laptop glyph with animated closed-lid state when `satellite.isSleeping`, or "Add a computer" when `satellite === null`).
  - Route SVG curves for `collectedOn === "satellite"` rows into `.trib`, and draw the river curve from `.trib` to `.hub` (solid/dotted/stopped-short by `satellite.health`).
  - Side panels:
    - `collect-on:*` renders Version B's two drawn computer cards (primary + helper laptop).
    - `screen-words` panel keeps its existing `overview-screen.js` drill-down link intact.
    - Clicking `.trib` opens the **Helper panel** (status, collects, last synced, **Disconnect** with confirmation calling `POST /overview/satellite/disconnect`).
    - Clicking **Add a computer** opens the **Add a computer panel** with 2-step instructions + **"Copy a link"** calling `POST /overview/satellite/pair-link` (noting "It works once, for five minutes").

### 4. Parked MacBook Helper Window (macOS, Isolated Cold Launch)

- **`apps/mac/Sources/LifeApp/LifeApp.swift` & `apps/mac/Sources/LifeAppCore/Setup+Move.swift`**
  - Before starting `Supervisor`, check for parked/helper state (`moveParked` marker or `APP_MACHINE_DIR/satellite/config.json` without active primary host). When in isolated helper mode, open the Helper/Resting window directly **without starting `Supervisor`** or touching primary state/owner data.
  - Update `Setup.effectiveMoveMode` (`Setup+Move.swift:36`) so `.helper` takes precedence over `.resting` when selected or when satellite is already paired on a parked Mac.
- **`apps/mac/Sources/LifeApp/SetupSteps/MoveStep.swift` & `SatelliteHelperView.swift`**
  - Add **Use as helper** cream button to `MoveStep.restingView`, switching to `.helper`.
  - `SatelliteHelperView` invokes only pre-init `bun life satellite ...` commands (`status --json`, `pair-url` via stdin, `enable`, `disable`, `pause`, `resume`, `unpair`):
    - **Unpaired:** paste link field → strict local parse showing destination host (`Connect to <host>?`) → explicit Confirm button → pipes link via stdin to `bun life satellite pair-url`.
    - **Paired (Version B river):** Photos + Remember the screen → This Mac → Primary computer, live toggles (`enable`/`disable`), inline **Allow access** for missing Screen Recording / Full Disk Access, **Pause / Resume** (spool-preserving), **Disconnect** (with confirmation), and *Move Life back here*.

### 5. Security & Privacy Invariants

- `/satellite/heartbeat` and `/satellite/unpair` admit only `satellite: true` tokens (`auth.ts:190`); strict Zod schemas; 4 KB body cap.
- `/overview/satellite/pair-link` and `/overview/satellite/disconnect` are loopback-only behind `LIFE_CONNECTOR_KEY` + strict same-origin POST check (rejecting missing `Origin`) on the shared Mac + Windows overview router.
- Paste-only pairing (no custom URL scheme), stdin transport (no argv secrets), explicit destination confirmation, 5-minute single-use TTL, secret redaction in logs/errors.
- Isolated cold launch on parked MacBook never boots `Supervisor` or reads primary state/`truth/`.
- Privacy line in `satellite-runner.ts`, `satellite-routes.ts`, and `SECURITY.md` ("What leaves the Mac") documenting heartbeat fields, destination, 5-min frequency, paused behavior, and Disconnect off-switch; `scripts/gates/what-leaves.test.ts` green.

## Verification Plan

1. **Unit & integration tests (`tools/heavy.sh bun test`):**
   - `satellite.test.ts`: heartbeat auth (rejects non-satellite/phone/agent tokens, rejects malformed/oversized payload), `pair-url` via stdin + removal of argv `pair` and `cli.ts` secret printing (expiry >5m, single-use replay, malformed/non-HTTPS links, secret redaction), mid-flight `pause` during token refresh + restart + `resume` preserving pending batches & allowing heartbeats, remote `unpair` resetting primary satellite sources + offline `unpair` disclosing unconfirmed primary revocation, single-helper revocation, isolated cold-launch check with unreadable primary state/`truth/`.
   - `read-overview.test.ts`, `overview-controls.test.ts`, `status-reads-overview.test.ts`: shared Mac + Windows `/overview/satellite/*` route admission (missing origin rejected, wrong origin rejected, missing key, every token class), satellite states (unpaired, awake, sleeping, offline >15m, paused, revoked ignored), fresh Windows host selecting & reading satellite Photos without restart while local remains unavailable, `screen-words` map row + drill-down distinct from `screentime`, safe Disconnect disabling capture before switching source to local.
   - `overview-page.test.ts` & `overview.test.ts`: Version B `.trib` helper rendering, `.low` group, SVG river path, shared fixture parity for TS + Swift.
   - `scripts/gates/what-leaves.test.ts`: passes with updated `SECURITY.md`.
2. **Hosted CI:** `Static checks (Linux)` (`portable.yml -f group=static`) green on PR head.
3. **Independent PR review:** Astra Strict review before merging via `tools/merge-pr.sh`.
