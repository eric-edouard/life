# Phase 1: MacBook Satellite (`screen-words` + `photos`) [IMPLEMENTING]

Created: 2026-12-26
Updated: 2026-12-26
Branch: t3/hot-instance-switching
Thread: d10fbbad-27c8-44b8-9564-53adaf2730db
PRs: pending (plan review first; stop before build)
Work-Outcome: Offload `screen-words` and `photos` (+ local Qwen descriptions) from the headless primary Mac mini to a lightweight paired MacBook Pro satellite with zero split-brain, zero raw image transfer, and clean Phase 2 extensibility.

## Goal

Keep the Mac mini as the single permanent primary Life host (memory, archive, bridges, Voice, relay, phone pairing), while letting a secondary Mac (MacBook Pro) run a lightweight **satellite collector** for:
1. **`screen-words`:** live front-window OCR on the MacBook (`life-screen words`), pushed to the primary's `archive/screen.sqlite` and search index.
2. **`photos` + Qwen descriptions:** local `Photos.sqlite` reads + local Qwen photo descriptions on the MacBook, pushed as strict photo-only metadata + descriptions to the primary — so the Mac mini needs neither iCloud Photos sync nor the 5.2 GB Qwen model.

## Non-goals (Phase 1)

- No hot-switching of the primary Life instance or `active-host.json` lease.
- No multi-collector `"both"` mode for Phase 1: each source has **one** active collector (`"local"` or `"satellite"`).
- No remote messaging bridges or `send`/`act` RPC proxying (Phase 2, optional later).
- No raw screenshots or raw photo image bytes sent over the wire (`readSlips()` returns `[]` when `photos.source === "satellite"`).
- No new Swift/macOS UI in PR 1 (CLI + LaunchAgent first; optional menu-bar toggle later once live-proven).

## Consequential Decisions

### D1. Auth, Least Privilege, Token Refresh & Move Handoff Safety
- **Explicit single-use pairing proof:** Add `bun life pair --satellite` in `apps/server/src/host/cli.ts` (where `pair` lives). Like `--link`'s `phoneProofHash` (`oauth.ts`), satellite authority is bound to an explicit single-use `satelliteProofHash` (never a bare 6-char ordinary app code).
- **Strict mutual exclusion:** A pairing, OAuth client, refresh grant, and JWT cannot combine `satellite: true` with `phone: true` or `agent`. Enforce mutual exclusion at pairing creation, authorization, token issuance, refresh rotation, and JWT verification (`extraOf` in `auth.ts` rejects mixed claims).
- **Least-privilege admission (`PUBLIC_PORT_ROUTES`):** Add a `"satellite"` admission tier in `apps/server/src/host/http/auth.ts` admitting **only** `/satellite/config`, `/satellite/screen-words`, and `/satellite/photos`.
  - Satellite tokens are refused (`403`) on `/mcp` and all `"his-app"` routes (`/admin/*`, `/unlock/*`, `/computer-screen/*`, etc.).
  - Non-satellite tokens (ChatGPT/Claude, paired agents, phone tokens) are refused (`403`) on `/satellite/*`.
  - Both full gateway (`server.ts`) and minimal gateway (`minimal-gateway.ts`) enforce this boundary (minimal gateway never grants `/satellite/*` access).
  - Revoking the satellite client in `oauth-store.ts` immediately rejects future calls (`401`).
- **Move handoff exclusion (`oauth-store.ts`):** Exclude `isSatelliteClient(s, id)` from **both** `clients` and `refresh` in `exportMoveOAuthHandoff()` (and refuse merging satellite clients in `mergeMoveOAuthHandoff()`), so a satellite credential can never lose its role flag and escalate into an ordinary `/mcp` client during a Move.
- **Access-token expiry, lost refresh response & terminal revocation (`oauth.ts:46`, `oauth.ts:563-592`):**
  - Satellite proactively refreshes its access token via `POST /auth/token` (`grant_type=refresh_token`) whenever `now >= expiresAt - 60s` before any upload, and on HTTP `401` from `/satellite/*` performs **one** refresh + retry.
  - **Distinguish confirmed revocation from lost/pruned refresh grant:** In `oauth.ts`, `POST /auth/token` checks `isPaired(clientId)` (`s.clients[clientId]`):
    - `!isPaired(clientId)` → `invalid_grant` with `error_description: "client_revoked"` (confirmed revocation): satellite immediately purges local tokens + spools and stops.
    - `isPaired(clientId)` with any unmatched/expired/pruned/already-used refresh grant (including after `oauth.ts:442` pruned the rotated grant due to another client's refresh) → `invalid_grant` with `error_description: "reauth_required"`: satellite pauses capture/upload, **preserves** the bounded spool, and surfaces `reauth_required` so re-pairing flushes unsent captures without data loss.
  - **Transient failures** (network down, timeout, DNS/TLS error, `5xx`, `429`, normal 1-hour expiry after sleep) NEVER purge queued captures — satellite preserves its bounded spool and retries with exponential backoff.

### D2. Screen Words Privacy, `SECURITY.md`, & Single-Writer Gate
- **Explicit disclosure (`SECURITY.md`):** Document **both** satellite → primary disclosures in `SECURITY.md` (1. `screen-words` OCR text of non-excluded windows; 2. `photos` normalized metadata + Qwen text descriptions — never raw screenshots or raw images; destination: owner's own primary Life host over end-to-end TLS; off switches: `screen.source: "local"`, `screen.remembersWords: false`, `photos.source: "local"`, disabling Photos in `settings().sources`, `bun life satellite disable`, or revoking the satellite client). **Requires explicit owner approval of this `SECURITY.md` disclosure before shipping.**
- **Primary setting:** Register `screen.source?: "local" | "satellite"` (default `"local"`) in `apps/server/src/core/settings-schema.ts` and the settings writer.
  - When `"satellite"`, the headless primary does NOT spawn local `life-screen words` (no blank captures, no false Screen Recording error), while keeping `screen-words` search and `readScreenWordsToday` active.
- **Double-sided privacy enforcement:**
  - **Satellite side (before spooling):** Reuses `remember-screen.ts`'s `screenWords({ keep, recordStatus: false })` loop (no primary `job-status.ts` writes!) with `appsLeftOut(excluded)` synced from `GET /satellite/config` (falls back to built-in `NEVER_LOOKED_AT` + last-known `excludedApps`). Password managers, Life, private-window markers, and custom `excludedApps` are dropped before anything touches the local spool.
  - **Primary side (on ingestion):** `POST /satellite/screen-words` refuses (`409`) whenever `screen.remembersWords !== true` or `screen.source !== "satellite"`. Validated batches (`<= 50` items, `<= 256 KiB`, valid ISO `at` within `[now - 30d, now + 5m]`, bounded line/title lengths) pass through a single exported `ingestRemoteScreenLook(look, at, leftOut)` seam in `apps/server/src/host/processes/remember-screen.ts` → `keepScreenWords` + coalesced `indexScreenWordRowsInBackground`. `scripts/gates/screen-words.test.ts` remains strict with zero weakened assertions.
- **Offline disable, revocation, and spool disposal:**
  - Disabling `screenWords` locally or running `bun life satellite unpair` immediately unlinks the screen-words spool file so queued text is never flushed later.
  - On confirmed terminal revocation (D1) satellite clears tokens + purges the screen-words spool and stops. On HTTP `409` (`screen_disabled`), satellite purges the screen-words spool and pauses screen capture until `GET /satellite/config` reports enabled again.
- **No resurrection of deleted screen words on replay:**
  - Each satellite batch carries a monotonically increasing per-client `seq` (persisted by satellite, acknowledged only after durable primary write). Primary records the highest committed `seq` per satellite client (idempotent retry skips already-committed `seq`s) AND drops any incoming look whose `(at, app)` falls within an active screen-word deletion record from `memory/corrections.jsonl` so a delayed or replayed batch can never resurrect deleted screen words.

### D3. Photos + Qwen Offloading: Full Descriptor Switch, Bounded Reconciliation & Completed-Week Reprocessing
- **Primary setting & enablement:** Register `photos.source?: "local" | "satellite"` (default `"local"`) in `apps/server/src/core/settings-schema.ts` and the settings writer. Both `GET /satellite/config` and `POST /satellite/photos` respect the primary's existing Photos source enablement (`enabledSources()` / `settings().sources`) AND `photos.source === "satellite"` — returning `409` (`photos_disabled`) and pausing collection when disabled.
- **Strict photo-only payload (`POST /satellite/photos`):**
  - Never accept arbitrary `SourceEvent` JSON. Accept a strict Zod schema:
    - `upserts` (`<= 100` items): `{ uuid, at, until?, place?, address?, lat?, lon?, favorite, isVideo, scenes[], ocr[], caption?, pictured[], zone?, offsetMinutes?, hasOffset, cloudGuid?, fingerprint?, description?: { text, model, prompt, cloudGuid?, fingerprint? } }`.
    - `removals` (`<= 200` UUIDs): photos trashed/hidden/deleted since last sync.
  - Validate that any attached `description` carries matching `cloudGuid`/`fingerprint` (when present) before calling `writeDescriptions()` into `LIFE_STATE_DIR/memory/photo-descriptions.sqlite`.
  - Store normalized photo fields in `LIFE_STATE_DIR/memory/satellite-photos.sqlite` (additive store, exported/restored by `export.ts`/`restore.ts`, verified by `data-migration-gate.test.ts`) and **reconstruct canonical `SourceEvent`s on the primary** via `photos.ts`'s own formatter.
- **Bounded reprocessing of all dirty photo days (including completed weeks AND post-`state.to` gap):**
  - Inside the same transaction that upserts or deletes rows in `satellite-photos.sqlite`, capture **both** the previous `at` (if the `uuid` already existed and its capture date changed or it was removed) and the new `at`, map each to its primary local day (`localDate(at)`), and record it in a `dirty_days (day text primary key, marked_at text not null)` table inside `satellite-photos.sqlite`.
  - During `nightly` / `backfill` (`apps/server/src/host/night/nightly.ts`, `backfill.ts`):
    - **Zone A (inside nightly's 7-day rolling window):** covered by normal `nightly` `gather`; clear those `dirty_days` rows once `gather` commits.
    - **Zone B (older than 7 days, including BOTH completed weeks `<= state.to` AND days after frozen `state.to` in `backfill.ts:292-301`):** add a bounded `reprocessDirtyPhotoDays` step (capped at e.g. 4 weeks/turn so a bulk import never starves normal runs) that groups any remaining `dirty_days` into week windows and runs the standard `gather` / unit-episode rebuild directly on those windows (also clearing `state.weeks[week.from]` / `state.failed[week.from]` when the window falls within `[from, state.to]`), clearing each `dirty_days` row **only after** its window commits.
- **Full `photosSource` descriptor switch (`apps/server/src/sources/photos/photos.ts:750`):**
  - When `settings().photos?.source === "satellite"`, switch **every** descriptor capability and caller:
    - `read(since, before)`: reads from `satellite-photos.sqlite`, merging descriptions from `photo-descriptions.sqlite` and reconstructing canonical `SourceEvent`s.
    - `missing()`: returns `undefined` when `satellite-photos.sqlite` exists (or satellite photos is enabled), never requiring local `Photos.sqlite` or Contacts access.
    - `storeAbsent()`: checks `satellite-photos.sqlite` instead of local `Photos.sqlite`.
    - `holding()`: computes `{ count, earliest, latest }` from `satellite-photos.sqlite`.
    - `newest()`: returns latest `at` from `satellite-photos.sqlite`.
    - `offsets`: preserves `hasOffset` eligibility and offset units (minutes!) in `satellite-photos.sqlite` so timezone/zone-store sampling works identically without local `Photos.sqlite`.
    - `photos.waiting()` returns `[]`, `watch-jobs.ts` skips local `describePhotos()` and fingerprint backfill on the primary (Qwen never launches on the Mac mini).
    - `readSlips()` returns `[]` cleanly.
    - Status & setup surfaces (`source-nodes.ts`, `mac-steps.ts`, `setup-steps.ts`, `overview-controls.ts`): do NOT require local Photos permission or report "Photos missing" on the primary when `photos.source === "satellite"`.
- **Bounded reconciliation on the satellite:**
  - Satellite maintains `photo-sync-state.sqlite` inside its private root recording `uuid -> { contentHash, at }` for all visible photos from configured `from` date onward.
  - Each 10-minute pass:
    1. Runs `describePhotos(from, { descriptions: satelliteDescriptionsPath, since: explicitSince })` locally on MacBook — passing an explicit `since: Date` so `describePhotos()` **never** calls `zoneAt()` / `memory/zones.jsonl`!
    2. Scans local `Photos.sqlite` + `satelliteDescriptionsPath` (from `explicitSince` onward) and computes `contentHash` (metadata + description text) per `uuid`.
    3. Sends `upserts` for new or changed `uuid`s (catches older photos imported today, changed capture dates, and late Qwen descriptions) and `removals` for previously synced `uuid`s no longer visible (trashed/hidden).
    4. Commits `photo-sync-state.sqlite` **only after** HTTP `200` durable acknowledgement from the primary; interrupted batches retry idempotently.

### D4. Complete Parked-Mac Isolation & macOS TCC Verification
- **Pre-init CLI short-circuit (`apps/server/src/host/cli.ts:885`):** Dispatch `bun life satellite <subcommand>` **before** `loadSignInKeys()`, `loadPlugins()`, `prepareVoiceSecrets()`, and `tendHeap()`.
- **Zero primary-state reads or writes:**
  - In the `cli.ts` pre-init short-circuit, call `setLogDir(join(SATELLITE_ROOT, "log"))` (`apps/server/src/core/log.ts`) so **every** `log()` call anywhere in the process (including `describePhotos`, `askOnce()` → `timedLocalModel()` → `log("model.local")`, and `screenWords`) writes strictly under `APP_MACHINE_DIR/satellite/log/` and never touches `LIFE_STATE_DIR/log`.
  - `describePhotos()` accepts explicit `since?: Date` (bypassing `zoneAt()` / `memory/zones.jsonl`), explicit `descriptions` path inside the satellite root, and explicit `prompt?: string` (fetched from `GET /satellite/config` as the primary's pre-rendered `photoDescriptionPrompt`, bypassing `promptText()` at `describe-photos.ts:73` which reads `truth/people.yaml` and primary `settings.json`).
  - `screenWords()` accepts `recordStatus?: false` (bypassing `supervisedJob()` / `job-status.ts`).
  - All satellite state lives under **one dedicated private root** (`APP_MACHINE_DIR/satellite/`, mode `0700`: `config.json`, `token.json` `0600`, `log/`, bounded `screen-spool.jsonl` capped at 2,000 entries / 5 MB drop-oldest, `photo-sync-state.sqlite`, `photo-descriptions.sqlite`). Register `APP_MACHINE_DIR/satellite` in `SECRET_DIRS` / `KEPT_OUT` so `export.ts` and `restore.ts` never copy or touch it.
- **macOS LaunchAgent & TCC proof:** `bun life satellite install-agent` installs a user LaunchAgent pointing at `Life.app`'s bundled binary (`satellite run`) — **never** starting the parked primary supervisor. M4 verifies live on the parked MacBook Pro that Screen Recording (`life-screen words`) and Photos (`Photos.sqlite`) TCC grants work under that LaunchAgent while `move-parked.json` and `active-host.json` remain untouched.

## Affected Callers & Files

- **Auth, settings & HTTP gateway (primary):**
  - `apps/server/src/core/settings-schema.ts` + settings writer (`screen.source`, `photos.source`)
  - `apps/server/src/core/log.ts` (`setLogDir` for process-wide satellite log isolation)
  - `apps/server/src/core/secret.ts` (register satellite root in `SECRET_DIRS`)
  - `apps/server/src/host/connector/oauth-store.ts` (`satellite?: true`, `isSatelliteClient`, exclude from `exportMoveOAuthHandoff` / `mergeMoveOAuthHandoff`)
  - `apps/server/src/host/connector/oauth.ts` (`satelliteProofHash`, mutual exclusion with `phone`/`agent`, JWT `satellite` claim across authorize & refresh)
  - `apps/server/src/host/http/auth.ts` (`"satellite"` admission tier in `PUBLIC_PORT_ROUTES`, `extraOf` mutual exclusion)
  - `apps/server/src/host/http/satellite-routes.ts` (new: `GET /satellite/config`, `POST /satellite/screen-words`, `POST /satellite/photos`)
  - `apps/server/src/host/http/server.ts` & `minimal-gateway.ts` (mount `satelliteRoutes` on full gateway; verify minimal gateway refuses `/satellite/*`)
  - `apps/server/src/host/cli.ts` (`pair --satellite`, pre-init short-circuit for `satellite` subcommand)
- **Screen words, Photos & Backfill (primary):**
  - `apps/server/src/host/processes/remember-screen.ts` (`ingestRemoteScreenLook`, `recordStatus?: false`, respect `screen.source`)
  - `apps/server/src/host/watcher/describe-photos.ts` (injectable `since?: Date` bypassing `zoneAt()`)
  - `apps/server/src/sources/photos/satellite-photos.ts` (new: `satellite-photos.sqlite` CRUD, `dirty_days`, canonical reconstruction)
  - `apps/server/src/sources/photos/photos.ts` (full `photosSource` descriptor switch for `"satellite"`)
  - `apps/server/src/host/night/backfill.ts` + `nightly.ts` (bounded reopening of completed weeks for `dirty_days` older than 7d)
  - `apps/server/src/host/watcher/watch-jobs.ts` (skip local `describePhotos` & backfill when `photos.source === "satellite"`)
  - `apps/server/src/host/status/source-nodes.ts`, `setup/mac-steps.ts`, `status/setup-steps.ts`, `status/overview-controls.ts` (respect `screen.source` & `photos.source`)
- **Satellite client (MacBook):**
  - `apps/server/src/host/satellite/satellite-store.ts` (private root `APP_MACHINE_DIR/satellite/`, OAuth refresh vs terminal revocation, bounded spool, `photo-sync-state.sqlite`)
  - `apps/server/src/host/satellite/satellite-runner.ts` (`screenWords({ keep, recordStatus: false })` + `photos` reconciliation loop with bounded waits/backoff)
  - `apps/server/src/host/satellite/satellite-cli.ts` (`pair`, `run`, `status`, `disable`, `unpair`, `install-agent`)
- **Gates & docs:**
  - `SECURITY.md` (document satellite → primary screen-words + photo metadata/descriptions disclosure; owner approval required)
  - `scripts/gates/screen-words.test.ts`, `scripts/gates/data-migration-gate.test.ts`, `scripts/gates/what-leaves.test.ts`

## Input Classes & Verification Plan

### Auth, Gateway, Refresh & Move-Handoff Input Matrix
1. No token / malformed / expired JWT → `401`
2. Valid plain `/mcp` token (Claude/ChatGPT) → `403` on `/satellite/*`
3. Valid agent token (`agent`) → `403` on `/satellite/*`
4. Valid phone token (`phone: true`) → `403` on `/satellite/*`
5. Valid satellite token → `403` on `/mcp`, `/admin/run`, `/unlock/start`, `/computer-screen`, `/web-address/proof`
6. Mixed claims (`satellite` + `phone` or `satellite` + `agent`) → refused at pairing, issuance, refresh, and verification
7. Ordinary 6-char pairing code cannot mint a `satellite` client (requires single-use `satelliteProofHash`)
8. Revoked satellite client → `401` on `/satellite/*` and `invalid_grant` on refresh
9. Minimal gateway (`minimal-gateway.ts`) → refuses `/satellite/*` cleanly
10. `exportMoveOAuthHandoff()` & `mergeMoveOAuthHandoff()` → satellite clients & refresh grants are strictly excluded
11. Oversized body (>256 KiB), >50 screen items, >100 photo upserts, >200 removals, invalid ISO date, future timestamp (>5m), or mismatched description identity → `400`
12. **Normal 1-hour token expiry, lost/pruned refresh grant & revocation:** expired access token refreshes cleanly and flushes spooled captures with zero data loss; transient `5xx`/network outage preserves spool and backs off; unmatched/rotated/pruned refresh grant on a still-paired client (including when another client refreshes between grace expiry and satellite retry, triggering `oauth.ts:442` pruning) returns `reauth_required`, pauses capture and **preserves** spool; only confirmed `client_revoked` (`!isPaired`) purges tokens + spool and stops.

### Behavioral, Privacy & Failure-Path Checks
1. **End-to-end Photos memory test (no local Photos/Contacts):** Push a valid photo batch (including offset-bearing photo + Qwen description) to a primary with NO local `Photos.sqlite` and NO Contacts access → verify `readySources()` includes `photos`, `holding()`, `newest()`, `offsets()`, `readPhotos()`, AND real nightly gathering + backfill produce photo units/episodes.
2. **Dirty-day reprocessing & reconciliation (all 3 date zones):** Against a primary with a frozen `BACKFILL_STATE.to`:
   - (a) late photo imported today with capture date inside an **already-completed week (`<= state.to`)** → marks `dirty_days`, reprocesses that week, updates units/episodes, clears `dirty_days` only after commit;
   - (b) late photo imported today with capture date **after frozen `state.to` but older than nightly's 7-day rolling window** → marks `dirty_days`, reprocessed by `reprocessDirtyPhotoDays`, updates units/episodes, clears `dirty_days` only after commit;
   - (c) capture-date edit moving a photo across weeks → marks both old and new days dirty, reprocesses both;
   - (d) trashed/hidden photo removal → deletes row, marks its day dirty, reprocesses that window;
   - (e) late Qwen description updates existing row without duplicating;
   - (f) interrupted batch retries idempotently without advancing `photo-sync-state.sqlite` until `200`;
   - (g) `export.ts` + `restore.ts` round-trip preserves `satellite-photos.sqlite`.
3. **Screen words privacy, replay & disposal:**
   - Excluded apps (`com.1password`, `app.life`, custom `excludedApps`) and private-window titles are dropped before spooling AND dropped server-side if injected.
   - Primary with `remembersWords: false` or `screen.source !== "satellite"` returns `409`; satellite purges its spool.
   - Photos disabled in `settings().sources` or `photos.source !== "satellite"` returns `409`; satellite pauses photo collection.
   - Deleting a screen-word span prevents replay/delayed flush from resurrecting those words; duplicate `seq` is a no-op.
4. **Strict parked-Mac isolation test:** Run satellite CLI + `screenWords` + `describePhotos` (exercising an **actual image** through the real `askOnce()` → `timedLocalModel()` path, mocking only model transport, with `setLogDir` + injected `prompt`, `since`, `descriptions`) with `OWNER_DATA_DIR` and `LIFE_STATE_DIR` pointing to fresh empty sentinel temp dirs → assert **zero files/dirs created** inside `OWNER_DATA_DIR` or `LIFE_STATE_DIR` (including `truth/people.yaml`, `settings.json`, `log/`, `zones.jsonl`, `job-status`), `model.local` + `photos.describe` logged strictly inside `APP_MACHINE_DIR/satellite/log/`, and `active-host.json` / `move-parked.json` untouched.
5. **macOS LaunchAgent TCC live check (M4):** Verify live on the parked MacBook Pro that the installed LaunchAgent captures `life-screen words` and reads `Photos.sqlite` without starting the parked full Life host.
6. **Repo fast gates:** `Static checks (Linux)` / local `lint`, `types`, `screen-words.test.ts`, `data-migration-gate.test.ts`, `what-leaves.test.ts`.

## Milestones

- [x] Plan review (Astra) · M0
- [x] Auth, `/satellite/*` primary ingest routes, `satellite-photos.sqlite` & `SECURITY.md` · M1
- [x] Full `photosSource`, `screen.source`, completed-week backfill reopening & gate tests · M2
- [x] Pre-init satellite CLI, bounded spool, refresh/revocation, photo reconciliation & LaunchAgent · M3
- [ ] Live proof on MacBook Pro → Mac mini (TCC + nightly memory) + PR review · M4
