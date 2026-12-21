# Life request speed — Wave 2 (payload diet & poll speed)

Created: 2026-12-21
Base: `fdaaae73f4` (post `#4435` speed telemetry/cache, `#4436` token savings, `#4434` iOS sync)
Work-Outcome: latency | bandwidth | Life | `read_life_conversation`, `read_settings`

## Evidence (live read-only measurements, Dec 21 2026)

Both top connector reads grew sharply over Dec 18–21:
- `read_life_conversation`: `846 KB → 887 KB → 882 KB → 1,017 KB avg (1.05 MB max)` — **555s total** across 562 calls in 3d (**#1 slowest tool** after `ask_life`). Hit **5.89s** at `15:46Z`.
  - `.items`: **269 KB** (156 items: entries 98 KB, open asks 67 KB, outdated 60 KB, settled 42 KB, waiting 3 KB)
  - `.opening`: **774 KB** (74% of total!)
    - `.opening.asks`: **755 KB** (**280 cards**, avg 2.7 KB each), of which **`your move` = 752 KB (72% of the entire 1.04 MB!)**
    - `.opening.asks[].requestForOwner.options` alone: **259 KB** (same `your move` option list repeated 280 times)
    - `context`: 73 KB, `said`: 61 KB, `question`: 31 KB, `goal`: 29 KB, `ridesOn`: 18 KB, `lifeLinks`: 17 KB, `matter`: 16 KB, `onMatters`: 16 KB, `title`: 14 KB, `subject`: 11 KB
  - Every `ifNot` poll builds and `JSON.stringify`s the full 1.04 MB payload just to compute `.version` (`228 ms` avg even when unchanged).
- `read_settings` (full): `54 KB → 69 KB → 84 KB → 129 KB avg (145 KB max)` — **248s total** across 274 calls in 3d (**#2 slowest tool**).
  - **73 KB (51% of 145 KB!)** is in just two rows:
    - `agentService.roleSelections.choices`: **36,043 ch**
    - `agentService.defaultSelection.choices`: **35,124 ch**
  - `selectionChoicesOf()` (`agent-service-reads/agent-choices.ts:99-132`) expands `instance × model × reasoningEffort` twice into verbose repeated objects.
- `search`: zero live `search.worker.roundtrip` spans since `#4435` (`15:36Z`). Wait for real phase counters (`embedMs`, `syncMs`, `indexMs`, `passagesMs`, `vectorMs`, `voiceMs`, `formatMs`) before changing `vectors.ts` or `passages.ts`.

## Review outcome (Astra, 2026-12-21 — rev 2 narrowed)

Astra flagged `CHANGES_NEEDED` on rev 1; revised to **compression first, then measure what remains**:

1. **Negotiated gzip on `/mcp` first (zero wire change!):** `apps/server/src/host/http/mcp.ts:113` delegates straight to `handler.fetch` without explicit compression. Measured live: `read_life_conversation` drops from **`1018.6 KB → 156.5 KB` (`6.5×`)** with plain gzip (preserve SSE streaming — only compress non-SSE responses when `accept-encoding` includes `gzip`). Check live response headers + transferred bytes on phone/tunnel first.
2. **Rebase onto `origin/main` (`fdaaae73f4`) first:** `#4436` already changed `settings-gate.ts`, `agent-choices.ts`, and the settings wire fixture.
3. **Keep all 280 `your move` cards & `options` intact:** `RequestThreadItem.swift:405` **silently skips** undecodable opening cards, and `RequestForOwner.swift:426` requires `options`. Never omit `options` by group. Investigate *why* 280 `your move` cards accumulated separately.
4. **Drop the redundant `ifNot` file-link milestone:** `life-thread.ts:712` already returns `unchanged` *before* minting file links. Keep deletion, payment, draft, and time checks live.
5. **`read_settings` deduplication only after measuring gzip:** `settings-gate.ts:664` on `origin/main` builds *different* menus for `defaultSelection` vs `roleSelections` (role values wrap `{ main: value }`, inheritance labels differ, saved default efforts injected per row). Deduplicating only the base catalog saves **~35 KB** (`145 → ~110 KB`) and must update `SettingsView.swift`, `AgentMenu`, `SettingsEditorsTests`, `SettingsPartsTests`, `settings-gate.test.ts`, `setting-tools.test.ts`, and the settings wire fixture together. Keep single-key CLI and budgeted MCP reads intact.

## Revised milestones

- [ ] Rebase-and-gzip · Rebase onto `origin/main` (`fdaaae73f4`), add negotiated gzip for non-SSE `/mcp` JSON responses (preserving SSE streaming and `MCPClient.swift`), and verify live headers + transferred bytes + decoded card counts, refs, and option IDs.
- [ ] Measure-after-gzip · Measure remaining CPU/serialization time and transferred bytes for `read_life_conversation` and `read_settings` (plus live `search` phase counters from `#4435`).
- [ ] Optional wire diet · Only if gzip + server timing still leave pain: share base `agentChoices` across `read_settings` rows (moving all 7 files/tests together) or share identical `options` arrays at the `read_life_conversation` transport boundary with strict decoded-card parity tests. Separate check: why 280 `your move` cards are open at once.

## Deferred / out of scope

- **Warm main-session T3 attach** (skipping `provider-session.detach` for the remaining ~3.4s post-`#4333` boot + hot prompt cache): still deferred pending explicit owner ruling + security review (changes one-claim bridge invariant in `.claude/rules/agent-service.md`).
- **`search` tuning**: waiting on first live `#4435` phase counters.
- **Secondary reads** (`read_chat_history`, `read_people_and_organizations`, `read_day`, `read_life_status`): Wave 3 after Wave 2 lands.

## Risks & invariants

- **Never break shipped clients or silently drop open obligations:** Check all consumers (`apps/ios`, `apps/mac`, `apps/server/src/host/windows`, MCP tool schemas, `wire-fixture` / `mcp-compat-gate.test.ts`) before changing any wire key. Pre-release rule allows updating all clients together in the same PR.
- **Live data safety:** Deletions (`deletionsNow()`), time, payment safety (`isSafePaymentCard`), `readDraftShown`, and `hostUnlock` stay 100% live and uncached.
- **Compression check first:** If `/mcp` already sends uncompressed JSON, enabling gzip/br on `host/http/server.ts` alone may shrink network transfer by 10–15× in ~10 lines — **but** won't cut server CPU/serialization/hash time, so keep payload shrinking for the real ~250–750 KB wins too.
