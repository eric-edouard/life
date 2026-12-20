# Instant Hey Life & live streaming on all Omi CV1 firmware (`3.0.20+`) [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: `t3/omi-legacy-live-hey-life`
PRs: https://github.com/eric-edouard/life/pull/4082

## Goal

Extend instant "Hey Life" (<1 s), persistent background BLE streaming, and live `SINGLE_TAP` button support (landed for custody `>= 3.0.24` in PR #4053) to **legacy CV1 Omi firmware that does not advertise `OMI_CAP_LIVE_PERSIST` (`3.0.20`, `3.0.21`, and any `3.0.22` without `0x02`)**, with zero UI file overlap (`onboarding/`, `RootView`, `CaptureStore`, `SyncStore`, `PendantScreen`, voice setup untouched), zero firmware changes, and automatic fallback to SD-ring batching on any storage or subscription failure.

## Verified firmware limits & capability-driven routing (`BasedHardware/omi`)

- **`< 3.0.20` (and unknown revisions):** No ring protocol (`storage.c` uses LittleFS). Rejected at Life's firmware gate (`OmiFirmware.isTooOld`, fails closed) and offered bundled `3.0.26` OTA update at setup. Unchanged.
- **Capability-driven custody routing (`INFO` advertises `ringID != nil && caps & 0x02`, i.e., `3.0.23`, `3.0.24`, `3.0.26`+):**
  - Verified: `Omi_CV1_v3.0.23` already implements `CUSTODY_ENABLE` (`storage.c:571-590`) and unsubscribed SD persistence (`transport.c:1795-1816`).
  - Therefore, custody vs legacy live mode is decided by **`INFO`'s advertised `OMI_CAP_LIVE_PERSIST` (`0x02`) + `ringID != nil`** (not hardcoded `>= 3.0.24`). Any Omi advertising `0x02` + `ringID` uses the safer custody path (`CUSTODY_ENABLE` → exact 3-byte ACK granting `0x02` → SD ring sole durable store).
- **Legacy ring firmware without `OMI_CAP_LIVE_PERSIST` (`3.0.20`, `3.0.21`, and `3.0.22` if no `0x02`):**
  - Verified in `Omi_CV1_v3.0.20` and `Omi_CV1_v3.0.21` `transport.c:1224-1253`, `button.c:38-105`:
    - Disconnected: `pusher()` writes to the SD offline ring (`write_to_storage()`).
    - Connected + NOT subscribed to `19B10001`: `pusher()` **silently drops all audio**.
    - Connected + subscribed to `19B10001`: `pusher()` streams every 20 ms Opus frame live over BLE (`[packet_id u16 LE, frag_idx u8, payload...]`), **not** to SD.
    - Button (`23BA7924` / `23BA7925`): exact same 8-byte little-endian `UInt32[2]` (`SINGLE_TAP = 1`) payload while connected.
  - **Honest custody boundary (explicitly reconciled):** Absolute zero-loss under BLE packet loss or mid-transfer phone death is physically impossible on `3.0.20`/`3.0.21` firmware without a firmware change (already accepted by the owner for `3.0.21` in `docs/voice/research/omi.md` "Custody risk"). Subscribing to `19B10001` **immediately after `INFO`** (before/alongside draining any offline SD backlog) closes the much larger 5–30 s connected-unsubscribed drop window during backlog drains, while any disconnect or local storage write failure immediately returns the Omi to SD-ring recording.

## Architecture (`ponytail` ultra, Kit-only — revised after plan review)

### 1. Explicit live modes & immediate startup on legacy (`DrainCoordinator+OmiLive.swift`)
- `enum OmiLiveMode: Equatable`:
  - `case custody`: `INFO` advertises `ringID != nil && supportsLivePersist` (`0x02`); requires `CUSTODY_ENABLE` exact 3-byte ACK granting `0x02`; SD ring stays sole durable store; live frames go only to `onLiveAudioPage`.
  - `case legacyPersisted`: `!OmiFirmware.isTooOld(linkRevision)` and `INFO` does **not** advertise `supportsLivePersist`; no `CUSTODY_ENABLE`; live frames are persisted durably to `SourceStore` in a disjoint flash life BEFORE being handed to `onLiveAudioPage`.
- **Immediate legacy startup (closes the drain-time drop hole):**
  1. `CoreBluetoothTransport` still disables any restored `19B10001` / `23BA7925` subscription at discovery.
  2. On the first `INFO` of a legacy Omi connection (before `READ` starts draining the offline backlog!), if `!isHeldForFirmwareUpdate && !isOffLinkForFirmwareUpdate`:
     - Allocate a disjoint live `FlashLife` via `sink.flashLife(deviceID: deviceID, evidence: "omi-live-\(UUID().uuidString.lowercased())")`. If that throws, mark `.failed` and proceed with normal resting-batch drain.
     - Transition to `.subscribing(.legacyPersisted)` and call `transport.setOmiLiveStreaming(true)` (bounded by `replyTimeout`).
     - Meanwhile, the offline SD ring drain proceeds normally into its own separate `omi-ring-legacy` `FlashLife` (`drain.base` is captured per-drain, completely disjoint from `liveLife.base`!).
     - On `.omiLiveStreamingChanged(true)`: transition to `.live(.legacyPersisted)`, set `status.isOmiLive = true`. On failure/timeout: unsubscribe, transition to `.failed`, and `letGo(generation)` once any active drain finishes (earliest safe batch fallback).

### 2. Lossless byte-bounded packing, durable persistence, and teardown preservation
- **Byte-bounded `OmiRecord.pack(timestampSeconds:frames:) -> [Data]`** in `Omi.swift`:
  - Explicitly rejects empty frames and oversized frames (`> OmiRecord.maxFrameSize` or `1 + frame.count >= OmiRecord.payloadSize`), never silently dropping valid frames.
  - Packs frames strictly by encoded byte length (`1 + frame.count`, preserving the trailing zero byte at `payloadSize - 1` per `custody.c`), splitting into multiple 444-byte records whenever the next frame would overflow.
- **Serialized persist queue & generation fencing:**
  - Incoming `19B10001` frames reassemble via `OmiLiveAudioReassembler`. Complete frames buffer into 5-frame (~100 ms) chunks (or flush on 250 ms idle / `syncNow` / `SINGLE_TAP`), tagged with their capture timestamp (`max(previousStamp, currentMillis)` monotonic for `OmiRecord` packing; if wall clock jumps backward, preserve monotonic record ordering or start a new flash life if needed — tested explicitly!).
  - Each packed `OmiRecord` is persisted on a serialized actor-fenced persist loop (`sink.persist(RawPage(key: PageKey(deviceID: deviceID, index: liveLife.base + liveSeq), session: 0, deviceTimeMillis: Int64(stampSec) * 1000, payload: record, receivedAt: at))`).
  - **Queue overflow / write failure / conflict / indexReused:** Bound the in-memory live persist queue (e.g. 512 records = ~50 s). If the queue overflows, `sink.persist` throws, or returns `.conflict` / `.indexReused`:
    - Record `.storageWriteFailed` (or `.integrityConflict`), set `status.sync = .failed(.storage(...))`, immediately call `transport.setOmiLiveStreaming(false)`, transition to `.failed`, and `letGo(generation)` → `.resting` so the Omi resumes SD recording immediately.
  - **Never ACK (`ADVANCE`):** Live-persisted records are completely outside `Drain` and `acknowledge(...)`.
  - **Teardown preservation:** On `endSession()`, `holdForFirmwareUpdate()`, or `failOmiLive()`, flush any complete frames buffered in the reassembler/queue into the rescue persist task (`persistTasks`) before clearing session state so received complete frames are never discarded on teardown.

### 3. No false "On it" — gate legacy `onLiveAudioPage` on successful persistence
- In `.live(.legacyPersisted)`, **do NOT feed `onLiveAudioPage` directly from `handleOmiLiveAudio`**.
- Instead, deliver each persisted record's frames to the 25-frame (500 ms) + 250 ms idle wake-detector batcher **only after `sink.persist(...)` returns `.stored`** (exact same guarantee as Limitless at `DrainCoordinator+Drain.swift:312`!).
- Latency impact: ~1–2 ms per SQLite persist (still <1 s instant "Hey Life").
- Safety guarantee: if `sink.persist` fails, `onLiveAudioPage` is NEVER called → `HeyLifeShadowDetector` NEVER fires → **zero false "On it"**!

### 4. Honest durable frontier telemetry (no fabricated storage numbers, no premature `heardThrough`)
- Preserve the real `StorageState` from the last `INFO` (`freePages`, `totalPages`, `oldestPage`, `newestPage` — never fabricate `10_000`).
- Publish durable progress to `CaptureStore` / `Uploader` ONLY from the **actual persisted contiguous frontier** (`lastPersistedIndex = liveLife.base + lastPersistedSeq`, `lastPersistedAt = persistedRecordEndDate`), throttled to every ~5 s during steady speech and flushed immediately on `syncNow()` / `SINGLE_TAP`:
  - Track `omiOfflineDrainCaughtUp: Bool` on `Session`: set `true` ONLY when `beginDrain` confirms `backlogPages == 0` or `finish()` confirms `settled >= drain.newest && !drain.windowFailed`; reset `false` on any new drain or drain failure.
  - **Hard guard:** Publish `status.storage`, `status.backlog`, and `status.sync = .caughtUp(at: lastPersistedAt)` **ONLY when `drain == nil && omiOfflineDrainCaughtUp && livePersistQueue.isEmpty`**. If the offline drain ended `.failed(.incomplete)`, live audio still persists durably to `SourceStore`, while `.failed(.incomplete)` is preserved and `heardThrough` NEVER advances past the missing offline record!
  - Preserve the real `freePages` / `totalPages` from the last `INFO` on `status.storage`, and set `status.backlog = Observed(Backlog(pages: 0, estimatedDuration: .zero, savedPage: lastPersistedIndex), at: lastPersistedAt)` (matching `storage.at == backlog.at`).
- **Centralized legacy flush handling:** When in `.live(.legacyPersisted)` with `drain == nil`:
  - `syncNow()`, `SINGLE_TAP` + follow-ups, `watchLive()`, and `resyncWhileActive()` call `flushLegacyLive(generation)` (flush pending frames → await persist queue → publish durable frontier) instead of sending SD ring `INFO`/`READ` queries (which would be empty while streaming live).
  - `watchStall` stays active (real dead links still reconnect cleanly).

### 5. Clean reconnect isolation without breaking `3.0.20` deduplication (`SourceStore` flash lives)
- Legacy Omi offline ring drains pass `evidence: "omi-ring-legacy"` to `sink.flashLife(deviceID:evidence:)` when `info?.flashLifeEvidence == nil`.
- Legacy live sessions allocate `evidence: "omi-live-<uuid>"` (stored separately on `Session.omiLiveLife`, never overwriting `Session.life`).
- In `SourceStore.flashLife(deviceID:evidence:)` (and `TestSink`), when `evidence == "omi-ring-legacy"` and the latest life is an `"omi-live-*"` life, reuse the most recent `"omi-ring-legacy"` life instead of creating a new one!
  - **Result:** On `3.0.20` (where a dropped link after persistence but before `ADVANCE` causes the ring to replay records), reconnecting reuses the exact same `omi-ring-legacy` `FlashLife`, so replayed records dedupe as `.duplicate` with **zero duplicate audio**!
  - If the ring was genuinely cleared (`write <= newest - base` or `indexReused`), `startNewFlashLife` still creates a newer `"omi-ring-legacy"` life cleanly.
- **Heartbeat:** Left untouched (`ponytail` ultra — no speculative change).

## Affected files (strictly zero overlap with sibling thread's UI files)
- `apps/ios/Kit/Sources/PendantProtocol/Omi.swift` (`OmiRecord.pack`)
- `apps/ios/Kit/Sources/SourceStore/SourceStore.swift` (reuse `"omi-ring-legacy"` across intervening `"omi-live-*"` lives)
- `apps/ios/Kit/Sources/Capture/DrainCoordinator.swift`
- `apps/ios/Kit/Sources/Capture/DrainCoordinator+Drain.swift`
- `apps/ios/Kit/Sources/Capture/DrainCoordinator+OmiLive.swift`
- `apps/ios/Kit/Tests/PendantProtocolTests/OmiTests.swift`
- `apps/ios/Kit/Tests/CaptureTests/OmiDrainTests.swift`
- `docs/voice/research/omi.md`
- `docs/voice/pendant.md`

Explicitly **untouched**: `onboarding/`, `RootView`, `CaptureStore`, `SyncStore`, `PendantScreen`, `Heartbeat`, voice setup UI.

## Checks & proof
- `PendantProtocolTests` (`OmiTests.swift`): `OmiRecord.pack` byte-bounded splitting, empty/oversized rejection, exact round-trip through `OmiRecord(decoding:)` and `DeviceKind.omi.decodePage`.
- `CaptureTests` (`OmiDrainTests.swift`):
  1. Legacy `3.0.21` and `3.0.20` subscribe to `19B10001` immediately after `INFO` (even while offline SD backlog drain is in progress!) without sending `CUSTODY_ENABLE`, persisting live audio into `omi-live-*` while draining SD backlog into `omi-ring-legacy` with zero collisions and zero `ADVANCE` on live records.
  2. `3.0.23` advertising `OMI_CAP_LIVE_PERSIST` (`0x02`) + `ringID` takes the custody path (`CUSTODY_ENABLE`), never the legacy path.
  3. Live frames on legacy Omi reach `onLiveAudioPage` ONLY after `sink.persist` succeeds; when `sink.persist` fails, `onLiveAudioPage` is NEVER called (no false "On it"), live streaming unsubscribes immediately, and coordinator falls back to `.resting`.
  4. Teardown (`disconnect` / `holdForFirmwareUpdate`) rescues already-received complete frames into `SourceStore` before ending the session.
  5. Subscribe failure or timeout on legacy Omi falls back cleanly to `.resting`.
  6. Disconnect mid-drain on `3.0.20` (after persistence, before `ADVANCE`, with live streaming active) → reconnect reuses the exact same `omi-ring-legacy` flash life and dedupes replayed ring records with zero duplicates or incidents; cleared ring still starts a new life.
  7. Incomplete offline drain (missing offline record → `.failed(.incomplete)`) followed by successful live persistence + `syncNow()` preserves `.failed(.incomplete)` and NEVER advances `heardThrough` or overwrites it with `.caughtUp`.
  8. End-to-end pipeline proof: live-persisted `OmiRecord`s flow through `TimelineScanner` → `Uploader` (verifying `PUT /sources/omi-pendant/speech/` + `NotOnTheMac` + `heardThrough` never advancing past unpersisted frames) AND `PendantVoiceSample` (guided exercise), including a backward clock jump and `SINGLE_TAP` / `syncNow()` flush.
  9. `< 3.0.20` firmware is still rejected at the firmware gate and never subscribes.
- `swift test --package-path apps/ios/Kit --scratch-path .build/kit --filter "Omi|DrainResumeTimeout|DrainBackpressure|VoiceExercise|Upload"`
- `bun scripts/gates/scrub-check.ts` and `bun test scripts/gates/ui-copy.test.ts`

## Milestones
- [x] Verify `3.0.20`, `3.0.21`, and `3.0.23` firmware protocols · M01
- [ ] Pass independent plan review on amended plan · M02
- [ ] Implement `OmiRecord.pack` + legacy Omi live streaming & persistence in Kit · M03
- [ ] Add unit & end-to-end pipeline tests, update docs, pass Swift + gate checks · M04
- [ ] Independent strict PR review & land on main · M05
