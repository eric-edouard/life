# Revoke Hey Life Live Activity tokens when a phone is revoked

Status: proposed (2026-12-21)
Exposure: **Strict** (privacy boundary, new `LIFE`-only voice-server route, `openapi.json`, `SECURITY.md`)

## Problem

Astra's independent privacy audit blocked `v0.15.0` on `fc8842d130053cfab35f6e99bc7038b505580ec5`:

- `revokePairedApp` removes a phone's OAuth client, refresh tokens, and bound `phoneIds`, but the voice server retains `hey_life_activity_token` and `live_activity_start_token` rows (neither tracks a client or `phoneId`).
- An in-progress Hey Life ask therefore keeps pushing plain-text words, progress steps, and its answer to the revoked phone while its APNs token remains valid, and future asks keep sending push-to-start pushes.

## Goal & minimal design

Close the revocation gap without a DB migration, without breaking a second still-paired phone, and without requiring an iOS update before `v0.15.0`:

1. **Life OAuth state (`apps/server/src/host/connector/oauth-store.ts`):**
   - Add optional `phoneRevokedAt: z.string().optional()` to `Stored`.
   - In `revokePairedApp`, when `gone?.phone === true || (gone?.phoneIds?.length ?? 0) > 0`, set `phoneRevokedAt` to `clock().toISOString()` (monotonic: if a previous `phoneRevokedAt` is `>= now`, bump by `+1 ms` so same-ms revokes stay distinguishable).
   - Export `readPhoneRevokedAt(): string | undefined`.
   - Keep `revokePairedApp`'s return shape `{ client, name, revoked: true }` unchanged (no MCP compatibility break).
2. **Voice server store (`apps/voice-server/src/store/hey-life-asks.ts`, `store/index.ts`):**
   - Add `clearHeyLifeTokens(db, beforeMs?: number)`: synchronous transaction that:
     - deletes `hey_life_activity_token` rows (all when `beforeMs` is `undefined`, else `updatedAt <= beforeMs`),
     - deletes `live_activity_start_token` rows (all when `beforeMs` is `undefined`, else `updatedAt <= beforeMs`),
     - marks non-over `hey_life_ask` rows (`wakeStart <= beforeMs`, or all when `undefined`) as `isOver: true, latest: null` so held words are cleared and late tokens cannot pull them (and existing `keep()` refuses updates once `isOver === true`).
   - Returns `{ activityTokens, asks, startTokens }`.
3. **Voice server push coordinator (`apps/voice-server/src/push/hey-life-activity.ts`):**
   - Add `clearTokens(beforeMs?: number)`: runs `clearHeyLifeTokens(db, beforeMs)`, cancels pending `finalizeTimers` for cleared asks (all when `beforeMs` is `undefined`, else any ask whose `wakeStart <= beforeMs` or is now `isOver`), and records `apns.live_activity_tokens_cleared` (counts only, never tokens or words).
   - Extend `told(wakeStart, phase, asked?, clearTokensBefore?)`: when `clearTokensBefore !== undefined`, calls `clearTokens(clearTokensBefore)` first (and returns `NOTHING_OWED` when `wakeStart <= clearTokensBefore`, covering asks whose `hey_life_ask` row did not exist yet).
4. **Voice server route & contract (`apps/voice-server/src/app.ts`, `routes/health.ts`, `openapi.json`):**
   - Add `DELETE /notifications/live-activity-tokens` to `LIFE` only (never `DEVICE`, `READS`, `CORRECTIONS`, or `MAP`), accepting optional query `before` (`OffsetInstant`). Returns `{ activityTokens, asks, cleared: true, startTokens }`.
   - Add optional `clearTokensBefore: OffsetInstant.optional()` to `POST /notifications/hey-life` body schema (strict).
   - Update `apps/voice-server/src/app-capabilities.test.ts` to keep `DELETE /notifications/live-activity-tokens` out of `DEVICE` and verify `DEVICE` gets `403`.
   - Regenerate `apps/voice-server/openapi.json`.
5. **Life server client & callers (`apps/server/src/sources/voice-server/voice-server-call.ts`, `voice-server-push.ts`, `agent-service/main-session/thread-pushes.ts`, `host/http/tools/pairing-tools.ts`, `host/commands/grants-command.ts`):**
   - Add `"DELETE /notifications/live-activity-tokens"` to `VOICE_SERVER_WRITES`.
   - Add `clearVoiceLiveActivityTokens(before?: string): Promise<boolean>` in `voice-server-push.ts` (never throws; logs failure).
   - Add optional `clearTokensBefore?: string` to `notifyHeyLife` (passed by `thread-pushes.ts` from `readPhoneRevokedAt()` when set; respects one-way imports since `sources/` cannot import `host/`).
   - In `pairing-tools.ts` (`revoke_paired_app`) and `grants-command.ts` (`pair revoke`), if `readPhoneRevokedAt()` advanced during `revokePairedApp`, call `await clearVoiceLiveActivityTokens(after)` (best-effort — revocation already succeeded, and `phoneRevokedAt` guarantees cleanup on the next `POST /notifications/hey-life` even if the voice server was unreachable).
6. **Docs (`SECURITY.md`):**
   - Update the Hey Life Live Activity bullet to state that revoking a paired phone immediately clears stored Live Activity tokens and held active-ask words, and passes `phoneRevokedAt` on subsequent `POST /notifications/hey-life` calls so an unreachable voice server still drops stale tokens before sending.
   - Explicitly note the separate pre-existing boundary: because paired phones share one voice-server `DEVICE_TOKEN`, rotating per-phone voice tokens is outside this patch.

## Verification & input matrix

1. **In-progress ask revocation (voice server):** phone registers push-to-start + active-ask token, receives `transcribing`/`answering`, `DELETE /notifications/live-activity-tokens?before=T` runs, next `told()`/`answered` sends **zero** pushes to the revoked token and clears held `latest`.
2. **Unreachable voice server at revoke time:** `POST /notifications/hey-life` carries `clearTokensBefore: T` for an in-progress ask (`wakeStart <= T`) and for a missing `hey_life_ask` row (`wakeStart <= T`): stale tokens deleted, `isOver = true, latest = null`, **zero** pushes sent.
3. **Same-ms / post-revoke token for a remaining paired phone:** token with `updatedAt > T` and new ask with `wakeStart > T` continue working normally.
4. **Unconditional clear (`DELETE` without `before`):** clears all start tokens, activity tokens, and held non-over asks.
5. **Auth boundary:** `DEVICE`, `READS`, `MAP`, and `CORRECTIONS` tokens receive `403` on `DELETE /notifications/live-activity-tokens`; only `LIFE` gets `200`.
6. **Non-phone revoke:** revoking an ordinary paired app leaves `phoneRevokedAt` unchanged and does **not** call `clearVoiceLiveActivityTokens`.
7. **Phone revoke (`pairing-tools.ts` & `grants-command.ts` & `oauth-store.ts`):** `phone: true` or `phoneIds` set advances `phoneRevokedAt` (monotonically) and triggers `clearVoiceLiveActivityTokens(after)`. Voice-server failure does not fail revocation.
8. **Contract & gates:** `bun run --cwd apps/voice-server openapi` clean, `app-capabilities.test.ts`, `hey-life-activity.test.ts`, `oauth.test.ts`, `pairing-tools.test.ts`, `voice-server-push.test.ts`, `bun run lint:changed`, and `what-leaves.test.ts`.
9. **After landing:** promote through `production`, run a fresh exact-SHA Astra privacy audit on the new promoted commit, verify warm-up caches, then tag and ship `v0.15.0`.

## Explicit non-goals

- Rotating the shared voice-server `DEVICE_TOKEN` or introducing per-phone voice tokens (tracked separately; would require an iOS re-pair flow and break multi-phone setups).
