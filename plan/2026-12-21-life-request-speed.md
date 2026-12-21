# Life request speed plan

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/life-request-speed-plan
Base: 9f622143f6
Work-Outcome: latency | performance | Life | Search, connector reads, and Ask Life turn startup

## Goal and lane boundary

Cut measured Ask Life and Life connector latency (Dec 18–21 live baseline: 92 `main_ask` turns, 53.9 min total wait, p50 12.7s, quick `<15s` asks 72% boot, `agent|search` 8.8s p50 / 41.5s p90, `read_settings` 3.3s p90 / 16.6s max even on 47 B `unchanged`, `read_life_conversation` 917 KB avg / 830 ms avg on full polls).

**Out of scope (owned by sibling thread `Reduce Memory and Agent Token Costs`, branch `t3/audit-agent-token-usage`):**
- Model / effort defaults, `t3-catalog.ts`, `t3-usage.ts`, `agent-choices.ts`, T3 patch `0012`, quota reserve/pacing.
- `matter-observer.ts`, `matter-arrival.ts`, `matter-subject.ts`, prompt files, OpenRouter Flash-only conversion.

## Milestones

- [ ] Search · Measure sub-phases in `search.ts`, cache `passages.sqlite` hashes and keep read-only DB handles + contiguous normalized vector matrix warm in each search worker, remove blocking `syncSearchedEpisodes` wait from unbounded search path.
- [ ] Reads · Short-TTL / stamp-cache slow live probes in `settings-gate.ts` (`readValuesNow`, `readStatuses`, `readOpenRouterOverlay`, `readHost`), fix `search.worker.roundtrip` `workerMs` logging, and add cheap stamp/memo caching for `read_pending_owner_requests` and `read_life_conversation` (without breaking wire contracts or `reads-cannot-write.test.ts`). Check `read_day` and `read_people_and_organizations` hot spots before changing them.
- [ ] Turn-tail · Stop post-turn prompt-suggestion wait (`5s` in `t3-turn.ts`) from blocking back-to-back turns more than necessary, and evaluate whether warm main-session reuse (`provider-session.detach` skip) is safe or deferred.

## Design choices (ponytail ultra)

### 1. Search (`apps/server/src/memory/search/search.ts`, `vectors.ts`, `units/passages.ts`, `host/search/search-in-worker.ts`)
- Fix `search.worker.roundtrip` span logging first: pass `workerMs` through `recordSpan` so `perf.span` stops reporting `0.00s`. Add lightweight phase timings (`embedMs`, `syncMs`, `indexMs`, `passagesMs`, `vectorMs`, `voiceMs`) in `search.ts` returned via worker counters only.
- **`vectors.ts`:** Currently every unbounded search opens `vectors.sqlite` (665 MB, 324,238 rows across 80 partitions), decodes every float16 BLOB into JS `number[]`, and scans linearly.
  - Keep a read-only `Database` handle and a **contiguous normalized vector matrix** (`Float32Array` or `Uint16Array` + hash→row index map) cached per worker process, invalidated only when `vectors.sqlite` / `-wal` file stamp changes.
  - Use a zero-allocation dot-product loop over the flat matrix for `idsOf.size > POINT_LOOKUP_MAX` (still returning the exact same top-K per group via existing `nearestGroupsUnit` logic!).
  - Wait: check memory footprint before committing! `324,238 × dim × 2` bytes (`Float16` / `Uint16Array`): if `dim = 384`, that's `249 MB`; if `dim = 1024`, that's `665 MB`! Measure exact `dim` on the read-only DB first! If `dim >= 768` and `POOL_SIZE = 3` workers would hold 3× copies (2 GB!), use `POOL_SIZE = 1` or **SharedArrayBuffer** / single shared worker cache or on-disk float32/int8 / `Float16Array` with `Bun.mmap` or keep one warm read-only cache across a single search worker (or 1 matrix shared across workers via `SharedArrayBuffer`)!
- **`passages.ts`:** Currently opens/closes `passages.sqlite` (1.6 GB, 214,467 rows) on every search and runs `json_each` range filter + uncached `readPassageHashes`.
  - Keep one read-only `Database` handle cached per worker (reopened if file stamp inode/birthtime changes) and cache unbounded `readPassageHashes(mail=true|false)` by `passages.sqlite` + `-wal` + `CORRECTIONS` stamp (same pattern as `readUnboundedIndexHashes` in `search.ts`).
- **`search.ts`:** Keep `syncSearchedEpisodes` off the blocking hot path when an unbounded search already has fresh-enough rows (only sync when `INDEX` stamp/episodes actually need catching up or cap `busyMs` sharply, e.g. `200ms`, logging skipped sync instead of blocking 2000ms). Ensure deletions (`deletionsNow()`) and hidden sources (`hiddenSourcesNow()`) are still applied on every call — never cached stale across a deletion or hide!

### 2. Connector reads (`apps/server/src/host/settings/settings-gate.ts`, `host/owner-requests/life-thread.ts`, `host/http/mcp-tool.ts`, `host/search/search-in-worker.ts`)
- **`read_settings` (`settings-gate.ts`):** Today `readSettingsView` calls `readValuesNow`, `readStatuses`, `readOpenRouterOverlay`, `readDestinationAccess` (`gogJson`), and `readHost` *before* `mcp-tool.ts` checks `ifNot`. That made `unchanged` (47 B) calls take `3.3s–16.6s`.
  - Add a **short in-process stamp/TTL cache** (e.g. `15s` TTL, immediately invalidated on `changeSettingOf` writes and `settings()` file stamp change) for expensive live probes inside `readSettingsView` (`readStatuses`, `readOpenRouterOverlay`, `readDestinationAccess`, `readHost`). Keep `settings()` file values and `pairedApps` always read fresh so setting writes show up instantly.
  - Even better: check if `readValuesNow`'s voice HTTP call should also share that short TTL with explicit invalidation on voice writes.
- **`read_life_conversation` (`life-thread.ts`):** Measured 347/450 calls (Dec 20–21) returned full **~917 KB** payloads in 830 ms avg; `unchanged` took 228 ms avg.
  - **Do NOT break the iOS client's wire contract** or truncate thread items silently. First measure *which fields* make up that 917 KB (closed cards? duplicate `context`? `files`? `handed`?) before shrinking anything.
  - Add cheap stamp-based memoization (`readOnChange` — already in `life-thread.ts`!) where closed cards / agent questions / ledger asks are repeatedly re-parsed on identical file stamps, and verify `unchanged` drops from 228 ms to <20 ms.
- **`read_day` & `read_people_and_organizations` & `read_life_status`:** Profile on read-only data first (which step takes the 3–7s: `readMatterBook`, `readPeople`, `gog`, voice?). Apply the same `readOnChange` file-stamp memoization only to proven hot spots — zero speculative caching.

### 3. Main-session T3 warm attach / turn-tail (`apps/server/src/agent-service/runtimes/t3/`)
- **Strict invariant check:** `agent-service.md` says: *"Life unloads the thread after each run, so no bridge outlives its turn's key"*. Right now `t3-tool-shim.ts` claims once at process start and `t3-tool-claims.ts` allows one claim per arming.
- **DO NOT weaken the revocable-key invariant silently!** Skipping `provider-session.detach` while reusing `t3-tool-shim.ts` requires either:
  - **(Option 1 — safe, no invariant change, ship now):** Keep `provider-session.detach`, keep the bridge single-claim, and do **only** what needs no security change: profile the remaining `3.35s` `tools_claimed → begun` post-`#4333`, and ensure a new turn never waits on a stale `promptSuggestionWaitMs` (already aborted via `suggestionAborts`, verify in `t3-runtime.ts:584` that the abort fires *immediately* and `unload` runs fast).
  - **(Option 2 — bigger win, needs explicit owner ruling + security review):** Keep the main-session provider process warm across `full`-power turns via an idle TTL (e.g. 10 min) and let `t3-tool-shim.ts` re-authenticate per turn using `BRIDGE_SECRET` + an active turn generation (`epoch`), still immediately revoking and detaching on: power downgrade to `reads`, agent stop, session reset, selection change, or idle TTL expiry.

## Review outcome (Astra, 2026-12-21)

Astra flagged `CHANGES_NEEDED` on rev 1; narrowed to verified, zero-bloat changes:
1. `search-in-worker.ts` already logs flat `workerMs` (real 72h: p50 `7.15s`, p90 `13.22s`, max `31.10s`). Added per-phase counters (`embedMs`, `syncMs`, `indexMs`, `passagesMs`, `vectorMs`, `voiceMs`, `formatMs`) before optimizing further.
2. `passages.ts` already caches unbounded hashes by DB/WAL/corrections/sources; live warm benchmark showed `json_each` wasn't slower (`394ms` vs `2717ms` cold), so kept unchanged.
3. `vectors.ts` already uses `Float16Array` views and normalized dot products; warm benchmark of 50k matched rows showed `.all()` (`1656ms`) vs inline `.iterate()` (`1418ms`), so deferred matrix allocation (498 MB × 3 workers RSS risk) pending live phase counters.
4. `settings-gate.ts` keeps `readValuesNow` and targeted `readDestinationAccess` 100% fresh and caches **only** read-only display probes (`readStatuses`, `readOpenRouterOverlay`, `defaultReadHost`) for 15s, keyed by scope + settings generation, invalidated on every `changeSettingOf`.
5. `t3-runtime.ts` now aborts any trailing post-turn prompt-suggestion wait **immediately** after the active-turn guard so unload overlaps readiness and selection, while keeping `await unloading.get(ref)` and the single-claim detach invariant intact. Option 2 (skipping `provider-session.detach`) is **deferred** pending explicit owner ruling and security review.

- **Memory safety (Strict-adjacent):** Never cache deletions, hidden sources, or revocable tool credentials across turns. All read caches key on exact file stamps (`ino:birthtimeMs:size:mtimeMs` of DB + `-wal` + `CORRECTIONS`).
- **Proof before/after:** Benchmark `search`, `read_settings`, `read_life_conversation`, `read_day`, `read_people_and_organizations` on a **read-only copy / live read-only handle** (never mutating live data) before and after, reporting exact p50/p90 and RSS delta.
- **Tests:** Run affected unit tests (`search`, `passages`, `vectors`, `settings-gate`, `life-thread`, `reads-cannot-write.test.ts`, `t3-runtime.test.ts`) + `bun run check` affected scope.
- **Independent review:** Quick Astra plan review now; scoped PR review before landing. Remember Life lands on value once invariants, door, and required review are clear.
