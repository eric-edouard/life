# Upgrade WhatsApp bridge to v0.2612.0 [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/whatsapp-bridge-v2612
Work-Outcome: WhatsApp bridge upgraded to v0.2612.0, login disconnect error reported, and live Mac link stays healthy after release

## Objective

Bump the bundled `mautrix/whatsapp` bridge pin from `v0.2611.0` to `v0.2612.0` (16 Dec 2026) and map `v0.2612.0`'s new `FI.MAU.BRIDGE.LOGIN_DISCONNECTED` error code in `LINK_FAILURES`.

## Decisions

1. **Pin `v0.2612.0` (tagged release) rather than `main` (`a9431b77`):**
   - Brings `mautrix-go` `v0.34.0` and `whatsmeow` `64f1e9c15737`, and satisfies `scripts/packaging/check-bridge-pins.ts`.
   - All four SQLite migrations in `v0.2612.0` are strictly additive (`ALTER TABLE ... ADD COLUMN` / `CREATE INDEX`), compatible with `v3+`/`v9+`:
     - `mautrix-whatsapp` v13: `whatsapp_history_sync_conversation.history_chat_jid`
     - `mautrix-go` v34: `user_portal.muted_until`, `user_portal.tag`
     - `mautrix-go` v35–v36: two indexes on `message`
     - `whatsmeow`: zero schema migrations between `19d61352436f` and `64f1e9c15737`.
   - Avoids `main`'s v14 migration (`UPDATE message ...` across the `message` table) and matches the 16 Dec release the owner approved.
2. **Map `FI.MAU.BRIDGE.LOGIN_DISCONNECTED` in `network-sign-in.ts`:**
   - `v0.2612.0` returns `bridgev2.ErrLoginDisconnected` (`FI.MAU.BRIDGE.LOGIN_DISCONNECTED`, HTTP 410) when WhatsApp disconnects before QR codes expire. Because 410 is not 5xx, `linkFailureOf` would otherwise drop it. Map it to `"bridge.link.disconnected"`.

## Affected files and compatibility

- `apps/server/src/sources/shared/networks.ts`: update `whatsapp.ref` to `"v0.2612.0"`.
- `apps/server/src/host/bridges/network-sign-in.ts`: add `["FI.MAU.BRIDGE.LOGIN_DISCONNECTED", "bridge.link.disconnected"]` to `LINK_FAILURES`.
- `apps/server/src/host/bridges/network-reconnect.test.ts`: add a test verifying `FI.MAU.BRIDGE.LOGIN_DISCONNECTED` (HTTP 410) logs `"bridge.link.disconnected"`.
- **SQLite readers verified:** `whatsapp-bridge.ts`, `whatsapp-bridge-copy.ts`, `whatsapp-lids.ts`, `whatsapp-chats.ts`, `whatsapp-history.ts`, `whatsapp-reactions.ts`, `whatsapp-receipts.ts`, `whatsapp.ts` — none depend on changed columns or tables.
- **Bridge config verified:** `v0.2612.0` removed `proxy`/`get_proxy_url` from connector config in favor of bridgev2's shared proxy config; `apps/server/src/host/bridges/bridges.ts` sets neither.
- **Build toolchain verified:** `v0.2612.0` `go.mod` requires `go 1.26.0` (`toolchain go1.27.5`); macOS CI runs Go `1.27.4` with `GOTOOLCHAIN=local` (`1.27.4 >= 1.26.0`), Windows uses Go `1.27.5`.
- **Rollback shape:** `scripts/packaging/rollback-shape.ts` already tracks `apps/server/src/sources/shared/networks.ts`.

## Verification plan

- Local tests: `network-reconnect.test.ts`, `rollback-shape.test.ts`, `data-migration-gate.test.ts`.
- Pin check: `bun scripts/packaging/check-bridge-pins.ts` reports `current: mautrix/whatsapp has v0.2612.0`.
- Hosted CI: `portable.yml` `group=static` on the PR head (required gate).
- Independent PR review (`review-strict`) on the exact PR head before merge.
- Post-merge: follow promotion/release to the owner's Mac; verify WhatsApp bridge stays connected (read-only log check) without disturbing the existing link.

## Milestones

- [x] Plan review passes · P01
- [x] Bump pin, add disconnect error mapping and test · B01
- [ ] Static gate and independent PR review clear · R01
- [ ] Merged to main · M01
- [ ] Live Mac update verified read-only · V01
