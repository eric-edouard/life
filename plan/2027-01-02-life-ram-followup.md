# Life RAM Follow-up: Local Event Wait & Search Worker Heap Trim [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/investigate-life-memory-spikes
PRs: pending
Work-Outcome: Cut steady RAM of event waiters (~500–890 MB across 11–15 compiled Bun binaries) to ~2 MB per waiter via a local-key gateway long-poll, trim the kept search worker's heap, and measure live footprint after v1.11.4+ before adding any macOS 27 Bun malloc workaround.

## Goal & Evidence

Live measurements on the Mac mini (currently running `v1.11.1`, before `#6971`–`#6973` in `v1.11.2`–`v1.11.3`) showed `Life x44` at ~6.2 GB (10.4 GB physical footprint):

- `v1.11.2`–`v1.11.3` already shipped `#6971` (month-at-a-time history reads), `#6972` (idle spare search worker termination + macOS 27 `voice-identity` malloc cache flush), and `#6973` (exit orphaned `life events wait` when caller dies).
- Even with `#6971`–`#6973` installed, three concrete gaps remain:
  1. **Per-watcher Bun tax (~500–890 MB steady):** Every `life-wake` job spawns a full compiled `life events wait` Bun binary (~35–48 MB RSS / ~60 MB footprint each) to run `pollEventsHeld` in-process, and `life-wake.sh` only checks its TTL between events so quiet waits outlive their TTL.
  2. **Slot-0 search worker never trims:** `#6972` terminates idle spare workers (slots 1–2), but slot 0 stays alive forever and the main thread's `tendHeap()` never trims worker threads.
  3. **Browser idle window (minor):** `Google Chrome for Testing` under `life gateway` already closes automatically after `IDLE_MS = 10 * MIN` (`browser-sessions.ts:40`); shortening agent-only idle timeout to `5 * MIN` releases ~950 MB faster after agent turns finish (leaving `HIS_MS = 30 * MIN` and `CAPTCHA_MS = 30 * MIN` unchanged).
  4. **Deferred pending live proof:** Do NOT add a `bun:ffi` macOS 27 malloc-cache flush to `tendHeap()` yet — measure `resource.sample` after `v1.11.4+` + slot-0 `tendHeap` are live first, and only add it if Bun processes still hold >500 MB idle footprint with <200 MB live heap.

## Affected Callers & Contracts

1. **Life server (`apps/server/src/host/http/status-reads.ts`, `event-poll.ts`, `docs/status-reads.md`):**
   - Register read-only `POST /events/wait` under existing `localRoutes` in `status-reads.ts` (loopback `LOCAL_PORT`, inheriting `localAdmission(port, refusal)`, the 256 KiB body limit → `413`, migration-boundary refusal → `503`, `idleTimeout: 0`, and absence from `PUBLIC_PORT`).
   - Narrow accepted JSON body schema (strict): `{ name: string, arguments?: Record<string, unknown>, cursor?: string | null, wait?: 0 }` validated through `PollParams` (same event/card validation as `life events wait`).
     - When `wait === 0`: run one immediate `pollEvents` (no hold) and return `200 { cursor, events }` so callers can establish an initial cursor before long-polling.
     - Otherwise: call `waitForEvents(poll, MAX_POLL_WAIT_MS, () => !signal.aborted, signal)` passing `c.req.raw.signal` into every `pollEventsHeld` hold and checking `!signal.aborted` in the outer loop. In `readHeldPoll` (`event-poll.ts`), separate `onAbort` from `onDeadline`: on `abort`, immediately settle `{ cursor, events: [] }` without starting or awaiting `reading ?? read()`; on `deadline`, stop the file watcher and await `reading ?? read()` while keeping the `abort` listener active until the promise itself settles (so a disconnect *after* the deadline fired during a stalled read still immediately resolves and frees the `heldPolls` slot). This guarantees immediate file-watcher cleanup and `heldPolls` slot recovery (preserving `MAX_HELD_POLLS = 32`).
   - Responses:
     - `200` with `{ cursor, events }` JSON (or `204` / closed if aborted before news).
     - `400` with `{ error }` on invalid JSON, schema failure, or `ProtocolError` (unknown event/card or refused filter).
     - `503` (retryable) with `{ error }` when `pollEventsHeld` throws `notDone` (`MAX_HELD_POLLS = 32` saturation) or migration-boundary refusal.
     - `401` / `403` / `413` from existing `localRoutes` middleware.
   - Keep `life events wait` CLI subcommand intact for backward compatibility during rollout and any direct callers.

2. **Search worker (`apps/server/src/host/search/search-worker.ts`, `apps/server/src/core/log.ts`):**
   - In `tendHeap(command)` (`apps/server/src/core/log.ts`):
     - Guard `process.on("SIGUSR2", ...)` with `isMainThread` (`node:worker_threads`) so workers never register signal handlers.
     - Because `process.memoryUsage().rss` is process-wide in Bun workers, trim worker threads (`!isMainThread`) on worker `heapMb` alone (pass `rssMb = 0` to `isTrimDue`) so unrelated main-thread RSS growth never triggers worker GC storms.
   - Call `tendHeap("search-worker")` inside the `if (port)` worker-boot guard in `search-worker.ts` (since main-thread callers also import that module) so slot 0 trims its own heap once a minute when `isTrimDue` fires.

3. **Browser idle timeout (`apps/server/src/host/platform/browser-sessions.ts`, `assets/default-skills/web-automation/SKILL.md`, `docs/SECURITY.md`):**
   - Reduce `IDLE_MS` from `10 * MIN` to `5 * MIN` (owner holds `HIS_MS` and `CAPTCHA_MS` remain `30 * MIN`).
   - Update the matching wording in `browser-sessions.ts:705`, `assets/default-skills/web-automation/SKILL.md:38`, and `docs/SECURITY.md:1336`.

4. **Skill (`agent-config`: `skills/life-wake/life-wake.sh`, `test.sh`):**
   - **Port & key resolution on the serving Mac (Blocker 1):** Compute `LOCAL_PORT` from the serving user's UID matching `helper-environment.ts` (`uid <= 501 ? 46201 : 46201 + min(uid - 501, 50) * 100`, overridable for tests only as a numeric loopback port `LIFE_WAKE_PORT` — always `http://127.0.0.1:${port}/events/wait`, never an arbitrary URL so the bearer key can never leave loopback) and read `state/local.key` (`secret.ts:49`, `~/Library/Application Support/Life/state/local.key`) on the serving Mac. Invoke `curl -q --noproxy '*' --no-location --max-time <remaining-ttl> -sS -K -` with `header = "Authorization: Bearer <key>"` fed on stdin (never in `argv`, never in SSH command arguments, no redirects, no `.curlrc`, no proxy). On remote Macs (`move-parked.json`), run a small self-contained script over `ssh` that reads `state/local.key` and computes UID/port *on the mini* and pipes the `-K -` header locally there.
   - **Cursor durability across gateway restarts (Blocker 2):** For non-card events, when `cursor` is unset before entering the long-poll loop, run one `wait: 0` request first to establish and retain the initial `cursor` (sending any events if returned, otherwise storing `cursor` before holding). If gateway restarts mid-wait, retries resume from that retained cursor instead of `null` so messages arriving during downtime are never missed. For card waits (`dec_...`), keep `cursor: null` on the first call to preserve existing replay-since-card-creation semantics.
   - **Bounded waits & fallback (Blocker 3):** Every `curl` call passes `--max-time <remaining-ttl>`. If gateway returns `404` (older gateway during rollout), fall back to `life events wait` bounded by a background TTL timer that kills the child at `until` (same for remote SSH waits). Map HTTP `400` → exit 2 (refused event/filter), HTTP `503`/connection errors → retry after `$retry`, curl timeout (exit 28) → re-check TTL and exit cleanly once expired.
   - Rollout note: existing `launchd` `life-wake` jobs keep running their old script until restarted or completed; account for them separately during live measurement.

## Verification Plan

- **Life PR tests:**
  - `POST /events/wait` on `LOCAL_PORT`:
    - `wait: 0` returns initial `{ cursor, events }` immediately without holding.
    - Held event wait and card wait (`dec_...`) return `200 { cursor, events }` on news.
    - Real HTTP socket disconnect / `AbortController` aborts `waitForEvents` immediately — including during a deliberately stalled read AND when the disconnect arrives *after* the hold deadline has already fired during a stalled read — clears file watchers, and immediately recovers `heldPolls` slots; verify repeated aborts + saturating `MAX_HELD_POLLS = 32` returns `503` and subsequent requests succeed once slots free.
    - Invalid JSON / unknown event / refused filter / extra fields → `400`; oversized body → `413`; missing/wrong bearer → `401`; browser `Origin` or non-loopback `Host` → `403`; migration-boundary refusal → `503`; route absent on `PUBLIC_PORT` (`404`).
  - **Worker `tendHeap` non-test proof (Blocker 4):**
    - Unit test `tendHeap` worker behavior (`isTrimDue` ignores process-wide RSS when `!isMainThread`; no `SIGUSR2` handler registered off main thread).
    - Run a non-`TEST` Bun worker smoke script (so `if (TEST) return` is not hit) that allocates garbage in a `search-worker`-style worker, verifies `tendHeap` actually triggers `Bun.gc(true)` + `Bun.shrink()` and drops retained worker heap, and checks representative search latency before/after.
  - **Browser idle tests:** Verify ordinary `IDLE_MS = 5 * MIN` expiry and confirm both 30-minute owner holds (`HIS_MS`, `CAPTCHA_MS`) still hold.
  - Repo gates: focused `bun test` + `Static checks (Linux)` (`group=static`).
- **Skill tests (`agent-config/skills/life-wake/test.sh`):**
  - Mock HTTP server covering `state/local.key` filename, rejection of non-numeric/non-loopback `LIFE_WAKE_PORT`, `wait: 0` initial cursor + interruption followed by a matching message during downtime (proving zero missed messages), card wait replay semantics, HTTP `400` → exit 2, HTTP `503` retry, HTTP `404` fallback bounded by TTL, remote path with a different UID and configured `HTTP_PROXY`/`HTTPS_PROXY` (proving `--noproxy '*'` and UID offset), and `TERM` killing active `curl` cleanly.
- **Live verification:**
  - Verify `Life.app` updates on the Mac mini, roll out `life-wake`, confirm new watchers run as ~2 MB `curl` (distinguishing any pre-existing launchd jobs), and check `resource.sample` to decide whether a macOS 27 Bun malloc follow-up is still needed.

## Milestones

- [x] Plan review · D01 (Astra independent plan review passes — blob `8721e2d120f679ad84882a47aa3e35c6a229ddb9`)
- [x] Life server changes · D02 (`POST /events/wait` on `localRoutes`, `tendHeap` worker support, `IDLE_MS = 5 * MIN`, tests, docs)
- [ ] Life PR review & merge · D03 (Independent PR review + green `Static checks (Linux)` + merge to `main`)
- [ ] Update life-wake skill · D04 (`curl -q --noproxy '*'` with `-K -`, UID port resolution, `wait: 0` cursor init, TTL-bounded fallback, `test.sh`, roll out)
- [ ] Live verification · D05 (Verify `Life.app` update + live `ps` and `resource.sample` on Mac mini)
