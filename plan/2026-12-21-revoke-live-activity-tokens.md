# Per-phone Hey Life Live Activity authorization and revocation

Status: reshaped (2026-12-21) — Owner explicitly approved Option A (including the additive `packages/voice-db` `client_id` migration).
Exposure: **Strict** (privacy boundary, OAuth phone route, loopback auth-check route, `@voice/db` additive migration, `LIFE`-only voice-server routes, `openapi.json`, `apps/ios`, `SECURITY.md`)

## Problem

Astra's independent privacy audit blocked `v0.15.0` on `fc8842d130053cfab35f6e99bc7038b505580ec5`:

- `revokePairedApp` removes a phone's OAuth client, refresh tokens, and bound `phoneIds`, but the voice server retains `hey_life_activity_token` and `live_activity_start_token` rows (neither tracks a client or `phoneId`).
- Moving token cleanup behind the shared `DEVICE_TOKEN` is insufficient (Astra plan review `2ca47abc`):
  1. A revoked phone still holds the shared `DEVICE_TOKEN` and can re-register tokens automatically, while clearing every token disrupts a second still-paired phone.
  2. Autonomous delivery paths (startup sweep, retries, scheduled finalization, token-triggered flush) send without another `POST /notifications/hey-life`, so a missed `DELETE` while the voice server was unreachable could leak words after restart.
  3. Completed `isOver` asks retain `latest` for 15 minutes and `flush()` replays them to late tokens.

## Design (Option A — per-phone OAuth binding + fail-closed delivery)

1. **Additive `@voice/db` schema migration (`packages/voice-db/src/schema/device-reports.ts` + generated migration):**
   - Add nullable `clientId: text("client_id")` to `hey_life_activity_token` and `live_activity_start_token` via `bun run --cwd packages/voice-db db:generate`.
   - Any pre-existing row with `client_id IS NULL` (or `""`) is treated as unattributed and immediately dropped on read/delivery (never pushed).
2. **Voice server store & coordinator (`apps/voice-server/src/store/hey-life-asks.ts`, `store/index.ts`, `push/hey-life-activity.ts`):**
   - `storeHeyLifeToken(db, askId, token, clientId)` and `storeStartToken(db, token, clientId)` require non-empty `clientId` and update `clientId` + `updatedAt` on conflict.
   - `owedTokensOf(db, askId, seq)` and `listStartTokens(db)` return `{ clientId, token }[]`.
   - `clearHeyLifeTokens(db, { clearAsks, clientId })` (synchronous transaction):
     - Deletes matching `hey_life_activity_token` and `live_activity_start_token` rows (`clientId` when provided, plus any unattributed `client_id IS NULL` rows; all rows when `clientId` is omitted).
     - When `clearAsks` is true (no paired phones remain after revocation, or `clientId` is omitted), clears `latest = null` on all asks (active and `isOver`) and cancels all pending `finalizeTimers`.
     - When another paired phone still exists (`clearAsks` false), preserves bounded ask replay (`latest` + `finalizeTimers`) so a still-paired phone whose activity token arrives late still receives its answer; the revoked phone cannot receive replay because `PUT /live-activity-token` returns `401`, voice `DEVICE` gets `403`, and `flush()` enforces `isClientPaired(clientId)` before every delivery.
     - Records `apns.live_activity_tokens_cleared` (counts only, never tokens or words).
   - **Fail-closed live authorization before every APNs send:**
     - `heyLifeActivities(db, pusher, { isClientPaired, ... })` accepts `isClientPaired(clientId: string): Promise<"paired" | "revoked" | "unavailable">`.
     - Before **every** `sendTo(...)` call — `marked()` (push-to-start), `flush()` (updates, finalization, startup sweep, retries, and `tokenStored()` replay of active or `isOver` completed asks):
       - Unattributed (`clientId === null || clientId === ""`) → drop token immediately, send nothing.
       - `"revoked"` → drop that token immediately (`dropHeyLifeToken` / `deleteStartToken`) and send nothing (preserve bounded `latest` replay so a still-paired phone B whose token has not arrived yet still receives its answer; normal 15-min pruning expires `latest`, and `DELETE` with `clearAsks=true` clears it immediately when no paired phones remain).
       - `"unavailable"` → fail closed (do not send, do not drop token; return `"failed"` so retry runs once Life is reachable).
       - `"paired"` → send normally.
     - Production `isClientPaired` calls `GET ${LIFE_PAIRED_CHECK_URL}/paired-phones/${encodeURIComponent(clientId)}` with `Authorization: Bearer ${LIFE_PAIRED_CHECK_TOKEN}` and a bounded 2 s timeout. Returns `"paired"` only on HTTP 200 with `{ paired: true }`, `"revoked"` on HTTP 200 with `{ paired: false }`, and `"unavailable"` on missing config, network error, timeout, or non-200.
3. **Voice server routes & contract (`apps/voice-server/src/app.ts`, `routes/health.ts`, `services.ts`, `app-capabilities.test.ts`, `openapi.json`):**
   - Move `PUT /notifications/live-activity-token` from `DEVICE` to **`LIFE` only** (`DEVICE`, `READS`, `CORRECTIONS`, `MAP` get `403`). Require `clientId: z.string().min(1).max(500)` in the strict JSON body.
   - Add `DELETE /notifications/live-activity-tokens` to **`LIFE` only**, accepting optional query `clientId` (`z.string().min(1).max(500)`) and `clearAsks` (`"1"` / `"true"`). Returns `{ activityTokens, asksCleared, cleared: true, startTokens }`.
   - Add optional `LIFE_PAIRED_CHECK_URL` and `LIFE_PAIRED_CHECK_TOKEN` to `Config` in `services.ts`.
   - Regenerate `apps/voice-server/openapi.json` and update `app-capabilities.test.ts`.
4. **Life server routes, env, and revocation callers:**
   - `apps/server/src/host/connector/oauth-store.ts`: export `isPairedPhoneClient(clientId)` (`isPairedClient(clientId)` and `client.phone === true || (client.phoneIds?.length ?? 0) > 0`).
   - `apps/server/src/host/http/live-activity-routes.ts` (mounted on `publicPortRoutes()` behind `admittedPort`, and registered in `PUBLIC_PORT_ROUTES` in `apps/server/src/host/http/auth.ts` as `"/live-activity-token": "his-app"` so `admittedPort` admits it at gateway startup): `PUT /live-activity-token` requires `isHisPhone(c)` (non-phone OAuth clients get `403`; revoked phones get `401` from `ownerTokens`), validates `{ askId?: z.uuid(), token: PUSH_TOKEN }`, derives `clientId = c.get("auth").clientId` strictly from the verified JWT (never from the body), and forwards to voice-server `PUT /notifications/live-activity-token`.
   - `apps/server/src/host/http/status-reads.ts`: mount `GET /paired-phones/:clientId` on `LOCAL_PORT` (loopback only, `localAdmission(port, pairedPhoneCheckRefusal)` using dedicated `pairedPhoneCheckToken` — NOT `localKey`, so voice-server gains zero access to any other local route), returning `{ paired: isPairedPhoneClient(clientId) }`.
   - `apps/server/src/host/processes/voice.ts`: add `"pairedPhoneCheckToken"` to `MINTED` (auto-minted on fresh & converted installs) and pass `LIFE_PAIRED_CHECK_URL` (`http://127.0.0.1:${LOCAL_PORT}`) and `LIFE_PAIRED_CHECK_TOKEN` in `serverEnvOf` (both macOS and Windows).
   - `apps/server/src/sources/voice-server/voice-server-call.ts` & `voice-server-push.ts`: add `"PUT /notifications/live-activity-token"` and `"DELETE /notifications/live-activity-tokens"` to `VOICE_SERVER_WRITES`; add `registerVoiceLiveActivityToken({ askId, clientId, token })` and `clearVoiceLiveActivityTokens(clientId?)` (never throws on `clear`; returns boolean).
   - `apps/server/src/host/http/tools/pairing-tools.ts` & `apps/server/src/host/commands/grants-command.ts`: after `revokePairedApp(client, ...)` succeeds, if it was a phone (`wasPhone`), call `await clearVoiceLiveActivityTokens(client, { clearAsks: !hasPairedPhone() })` best-effort (revocation still succeeds if voice-server is unreachable; fail-closed delivery blocks any push on restart/retry).
5. **iOS app (`apps/ios/Kit/Sources/LifeTransport/LifeAPI.swift`, `MCPClient.swift`, `apps/ios/Life/Connector/LifeStore.swift`, `apps/ios/Life/Root/LifeApp.swift`, remove old `ServerClient+Health.swift` & `SyncStore.swift` method):**
   - Add `setLiveActivityToken(_ hex: String, askId: UUID?) async throws` on `LifeAPI` / `MCPLifeAPI` / `MCPClient` calling `PUT live-activity-token` via `files(...)` (uses the phone's revocable OAuth bearer + Mac Link; gets `401` / `.notPaired` when revoked).
   - Wire `heyLifeOutside.sendToken` in `LifeApp.swift` to `life.setLiveActivityToken(hex, askId: askId)` with the same background task wrapper.
   - Remove the old `DEVICE_TOKEN` `setLiveActivityToken` from `ServerClient+Health.swift` and `SyncStore.swift` (and update any Swift mock/test conformances).
6. **Docs (`SECURITY.md`):**
   - Document per-phone OAuth-bound Live Activity registration (`PUT /live-activity-token` → `LIFE`-only voice-server route), immediate per-client token deletion on `revokePairedApp`, and fail-closed live revocation checks before every delivery.
   - Explicitly distinguish: (a) successful immediate cleanup, (b) pending cleanup when voice-server or Life is unreachable (blocked fail-closed until reachable), and (c) pushes already handed to APNs before revocation.

## Input matrix & verification

1. **Two phones + revocation + re-registration attempt:** Phone A and Phone B both register start + active-ask tokens; Phone A is revoked (`DELETE ?clientId=A`). Phone B continues receiving updates for the active ask and future asks; Phone A receives zero pushes, its OAuth `PUT /live-activity-token` returns `401`, and a direct voice-server `PUT /notifications/live-activity-token` with `DEVICE_TOKEN` returns `403`.
2. **Failed `DELETE` + restart + autonomous finalization / startup sweep / retry:** Phone A is revoked while voice-server is unreachable (`DELETE` fails). On restart, `finalizeDue` / startup sweep / retry queries `isClientPaired(A)`:
   - When `"unavailable"`, sends **0** pushes and retains token (fails closed).
   - When `"revoked"`, drops Phone A's token and sends **0** pushes (no intervening `POST /notifications/hey-life`), while preserving bounded replay so a still-paired Phone B registering afterward still receives its answer.
3. **Completed `isOver` ask + late-arriving Phone B within 15-min retention window:**
   - Two phones paired: A is revoked before B's activity token arrives; B registers late via OAuth (`isClientPaired(B) === "paired"`) and still receives the pending/completed answer, while A is refused (`401` at Life, `403` at voice `DEVICE`, `"revoked"` at `flush`).
   - Last phone revoked (`clearAsks=true`): `latest` is cleared immediately to `null` and `finalizeTimers` cancelled on both active and `isOver` asks.
4. **Unattributed legacy row (`client_id IS NULL`):** Immediately dropped on delivery without sending.
5. **Auth boundaries:**
   - `PUT /live-activity-token` registered in `PUBLIC_PORT_ROUTES` (`admittedPort` gateway assembly test passes without throwing); refuses non-phone OAuth tokens (`403`) and revoked phones (`401`); rejects any `clientId` in body (strict schema).
   - `GET /paired-phones/:clientId` refuses missing/wrong token (`401`), `localKey` (`401`), browser `Origin` (`403`), non-loopback `Host` (`403`); `pairedPhoneCheckToken` cannot open `/status/integrations` (`401`).
   - `PUT /notifications/live-activity-token` and `DELETE /notifications/live-activity-tokens` refuse `DEVICE`/`READS`/`CORRECTIONS`/`MAP` (`403`), allow `LIFE` (`200`).
6. **Non-phone revoke:** Revoking an ordinary paired app does not call `clearVoiceLiveActivityTokens`.
7. **Suites:** `packages/voice-db` migration + tests, `apps/voice-server` tests + `openapi` + `app-capabilities.test.ts` + `hey-life-activity.test.ts`, `apps/server` focused tests (`live-activity-routes.test.ts`, `status-reads.test.ts`, `pairing-tools.test.ts`, `voice.test.ts`, `voice-server-push.test.ts`), `swift test --package-path apps/ios/Kit --scratch-path .build/kit`, `bun run lint:changed`, `what-leaves.test.ts`.
