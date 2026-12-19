# Plan: Ultra-Optimize Life API Tooling & End-to-End Request-to-iOS Pipeline

Date: 2026-12-19 (Rev 2 — incorporates independent plan review)
Scope: Strict + Production (`apps/server/src/core/**`, `apps/server/src/records/**`, `apps/server/src/models/**`, `apps/server/src/memory/**`, `apps/server/src/host/**`, `apps/server/src/agent-service/**`, `apps/ios/Life/**`, `apps/ios/Kit/**`)

## 1. Measured Baseline (7-Day Live Logs + Live Read-Only Probes)

From `~/Library/Application Support/Life/state/log/2026-12-1[3-9].jsonl` (6,841 `mcp.call` events) and read-only live probes against `LIFE_STATE_DIR`:

| Path / Tool | Live 7d Volume | Live p50 | Live p95 | Measured Live Breakdown |
|---|---:|---:|---:|---|
| `search` | 219 calls (2,861s total) | **9,356 ms** | **41,513 ms** | `currentSummaries` 2,208ms (cold; warm `heldCache` already exists) + `readPassageCandidates(chat)` 2,314ms + `readPassageCandidates(mail)` 1,341ms + `readNearestGroups` 1,709ms + `index.sqlite` hashes 1,082ms + `readSituations` 228ms |
| `read_day` | 23 calls | **6,371 ms** | **11,377 ms** | 2,920ms (`view: "summary"`) — uncached `readMatterRecords` (whole-history `observationsNow` + all episodes + ledger) + 60d all-chats `repliesOwed` |
| `read_people_and_organizations` | 58 calls | **3,047 ms** | **32,230 ms** | Calls `readRowsAndRequestsNow()` with `forMatters: false` → unthrottled `readNamingQueue()` voice HTTP wait |
| `read_pending_owner_requests` | 141 calls | **1,478 ms** | **22,005 ms** | 1,441ms cold / 152ms warm — full `readOpenRequestsAndKey` + uncached `readPeople()` / `readCorrections()` |
| `read_life_conversation` | 716 calls (1,941s total) | **1,210 ms** | **7,574 ms** | Rebuilds open requests + uncached `readPeople()` on cache invalidation |
| `submit_request_for_owner` | 123 calls | **612 ms** | **4,216 ms** | Calls full `readMatterBook()` (233ms–5,617ms) instead of targeted `readThreadBook(ask.subject)` + uncached `readPeople()` |
| `readPeople()` (systemic) | Hit by ~12 tools | — | — | **91–93ms** every call (zero cache; sequential `loadTruth()` 36–67ms + sync full JSONL parses) |
| Request `asked` → `push_accepted` | 24 pushes | **2–4s** | **11.5s** | `250ms` gate debounce + gate (`ownerMomentNow` fresh signals) + `200ms` watch debounce + full `readInboxRequestsForOwner()` rebuild before pushing |
| iOS Tap (`card == nil`) → Actionable | Chat drafts + NSE fallback | — | — | `DraftLandingPage` fetches `read_pending_owner_requests(pushId)`, **discards** `.card` result, opens `CardFullScreenView(kept: nil)` → second skeleton + second fetch; shows wrong `.chatList` skeleton with no progressive status text |

## 2. Architecture & Changes (Ponytail Ultra + Unhobble)

### Track A: Agent Information Retrieval & API Speedups

1. **Stamp-cache `readPeople()`, `loadTruth()`, `readCorrections()`, and cached owner-entry reader (layer-clean)**
   - `apps/server/src/memory/identity/read-truth.ts`: Parallelize independent YAML/Markdown reads in `loadTruth()` (`Promise.all`) and stamp-cache by `truth/` change stamp + directory path (honoring explicit directory arguments and missing-file behavior).
   - `apps/server/src/memory/corrections/corrections.ts`: Stamp-cache `readCorrections()` keyed by `CORRECTIONS` file stamp + path.
   - `apps/server/src/memory/people/read-people.ts`: Reuse existing `readPeopleStamp()` (`people-stamp.ts:49`, which already covers `truth/`, `CONTACT_PEOPLE`, `INFERRED`, `PERSON_PICTURES_INDEX`, `CORRECTIONS`, `FACT_CHECKS`, `FACT_CHECK_ANSWERS`, and `lidPhonesNow()`) to cache `readPeople()` in-process.
   - `apps/server/src/records/` + `apps/server/src/models/prompt-parts.ts`: Move/expose a lightweight stamp-cached `readOwnerEntry(dir)` helper in `records/` (preserving explicit data-dir args and missing-file behavior, respecting one-way `models -> records` dependency) so `readOwnerName()` avoids uncached sync `readFileSync` + YAML parse on every MCP HTTP request.

2. **Ultra-optimize `search` (target: 9–13s → <1s warm)**
   - `apps/server/src/memory/units/passages.ts`: Stamp-cache unbounded `(id, hash)` passage candidate lists keyed by `(PASSAGES path, file + WAL stamp, CORRECTIONS full stamp, enabled sources, isReplayedCopy/clock day if relevant)`. This includes whole-unit deletions (not just `deletionNeedlesFor`), cuts, and DB/WAL updates. Bounded date ranges continue querying SQLite directly.
   - `apps/server/src/memory/search/search.ts`: Stamp-cache unbounded `(id, hash)` candidate lists for `episodes`, `observations`, and `units` keyed by `(INDEX path, file + WAL stamp, CORRECTIONS full stamp)`.
   - `apps/server/src/memory/people/conversation-summaries.ts`: Profile why `heldSummaries` missed or was slow on live calls; only optimize if a real miss/bottleneck exists beyond cold start.
   - `apps/server/src/core/embedder.ts` & `apps/server/src/memory/search/vectors.ts`: Keep generic `similarityOf` / `nearestGroups` cosine semantics intact. Add a dedicated fast path `nearestGroupsUnit` (used ONLY by `readNearestGroups` when reading `VECTOR_FORMAT = 2` normalized float16 rows from `vectors.sqlite`) that normalizes the query once into a `Float32Array` and scores unit vectors via dot product (skipping `aa`, `bb`, `sqrt` on 248M iterations/search; rejecting zero/invalid query vectors). Verify ranking parity and Float16 rounding behavior near `MIN_SIMILARITY = 0.25`.

3. **Cache `readMatterRecords`, fix `read_people_and_organizations`, and tighten `submit_request_for_owner` & `read_day`**
   - `apps/server/src/memory/matters/matters.ts`: Reuse existing `matterRecordsStampOf(readPeopleStamp())` (`matters.ts:270`) to cache `readMatterRecords(people)` (which covers `EPISODES`, `EXTRACTED`, `LEDGER`, `OBSERVATIONS`, `SUPERSESSIONS`, `UNRESOLVED`, and full `peopleStamp`), while keeping `liveMatterBook(records, today)` computing fresh `matterOverridesNow(clock())` on every read.
   - `apps/server/src/host/matters/matter-rows.ts`: Keep the full view (`forMatters: false`) in `readPeopleAndOrganizations()` so person pages retain voice confirmations and network identity enrichment for `needsYou`, while passing `coldNamingWaitMs: SHOWN_NAMING_WAIT_MS` so cold voice-server reads stay bounded and benefiting from cached `readPeople()` + `readMatterRecords()`.
   - `apps/server/src/memory/owner-requests/submit-owner-request.ts`: Use targeted `readThreadBook(ask.subject)` instead of full `readMatterBook()` when validating `ask.subject`, and parallelize independent pre-lock reads where safe.
   - `apps/server/src/memory/reads/read-day.ts`: Benefit automatically from cached `readMatterRecords` + `readPeople()`; skip unrequested heavy `DayParts` only when `sections` is explicitly scoped and doesn't need them (keeping full `version` semantics unchanged).

### Track B: End-to-End Request-to-iOS Pipeline & Loading States

4. **Fast Server Push Dispatch (preserving exact removal & seen bookkeeping)**
   - `apps/server/src/host/owner-requests/owner-request-push.ts`: Serialize fast submitted-request push ahead of full inbox reconciliation without losing removal tracking:
     - When `pushNewRequestsIfChanged()` runs unlocked, first push any newly delivered submitted requests (updating `SEEN` with the newly pushed `pushId`s and adding them to `open` so a card answered before the full pass finishes is STILL tracked for removal!), then immediately run `pushNewRequestsForOwner()` in the same serialized turn (no overlapping concurrent runs).
     - Test: push-then-immediate-answer removal race, first startup baseline, lock transitions, and hand edits.
   - `apps/server/src/host/watcher/watch.ts` & `apps/server/src/agent-service/cycle/agent-service-cycle.ts`: Reduce `OWNER_REQUESTS_SETTLE_MS` (200ms → 50ms) and `EVERY.settle` (250ms → 50ms).
   - `apps/server/src/host/owner-requests/owner-state.ts`: Keep fresh `ownerMomentNow()` on every gate batch (NO TTL cache, so newly started calls/Focus are never missed). Measure `ownerMomentNow()` live; only adjust timeout if a signal genuinely stalls.

5. **Keep `read_pending_owner_requests` Contract Intact & Measure Post-Cache Latency**
   - Preserve exact whole-inbox badge counts, `version`, `ifNot`, `coldNamingWaitMs`, payment withholding, visibility, and `his` enrichment in `apps/server/src/host/owner-requests/inbox.ts`.
   - Measure `readPendingOwnerRequests` after Track A caches land (`readPeople`, `readCorrections`, `readMatterRecords`) and optimize any remaining verified hotspot without changing the inbox contract.

6. **Eliminate iOS Double-Fetch & Add Progressive Loading States**
   - `apps/ios/Life/Connector/LifeStore+Asks.swift`, `apps/ios/Life/Messaging/DraftLandingPage.swift`, `apps/ios/Life/Items/CardFullScreenView.swift`:
     - In `LifeStore.lookUpNotifiedCard(...)`, capture `let at = now()` **before** awaiting the lookup, verify `paired.generation == parties.generation.current`, and hold via `cards.hold(RequestThreadItem(requestForOwner: ownerRequest), at: at)` — honoring `false` as `.notFound` so a card withdrawn during the fetch is never resurrected (matching `PushedCards.swift`). Keep chat drafts strictly in memory (never in `userInfo` or navigation persistence).
     - When `DraftLandingPage` lands on `.card` → `CardFullScreenView`, `CardFullScreenView` resolves `activeRef` synchronously on Frame 0 via `cachedNotifiedAsk` (zero second skeleton flash!). In `resolveNotifiedAsk` / `CardFullScreenView`, if the card was just resolved & held by `DraftLandingPage`, run background `refreshItemsChecked()` reconciliation without a redundant second `readNotifiedPush` round-trip.
     - Test withdrawal, re-pairing (`generation` mismatch), and stale `cardVersion`.
   - **Loading States (`DraftLandingPage.swift`, `CardFullScreenView.swift`, following `.claude/rules/surfaces.md`)**:
     - Use `PageLoadingSkeleton(kind: .ask)` (matching the destination card shape) instead of `.chatList` on `DraftLandingPage`, with a quiet progressive status caption after a 250ms grace delay (e.g. "Connecting to your Mac…" / "Loading request…") transitioning cleanly to the out-of-reach notice when unreachable.
     - Show matching quiet progressive loading copy on `CardFullScreenView` when `activeRef == nil` (cold fetch without cached card).

## 3. Verification & Benchmarks
- **Unit & regression tests**:
  - Cache invalidation tests for `readPeople`, `loadTruth`, `readCorrections`, `readMatterRecords`, `passages` (whole-unit deletion, message cut, bounded date range, replayed copy, WAL update), and `search` index hashes.
  - `nearestGroupsUnit` tests: unit vectors, non-unit/zero query rejection, Float16 rounding near 0.25, and ranking parity vs `nearestGroups`.
  - `owner-request-push.ts` tests: fast submitted push + immediate answer removal race, first startup, lock transitions, hand edits.
  - Swift tests (`LifeThreadState`, `LifeNavigation`, `LifeMessaging`, `LifeWire`) for `cards.hold` handoff, pairing generation mismatch, withdrawal, and stale `cardVersion`.
- **Benchmarks**:
  - Read-only live benchmarks (before/after) on `LIFE_STATE_DIR`: `readPeople`, `loadTruth`, `readMatterBook`, `search`, `read_day`, `read_pending_owner_requests`, `read_life_conversation`, `read_people_and_organizations`.
  - Isolated synthetic-copy benchmark (with dispatch disabled) for write path `submit_request_for_owner`.
- **Gates & Review**: Targeted `bun test` + `scripts/gates/imports.test.ts` + `swift test` + independent strict PR review before landing on `main`.
