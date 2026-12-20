# Omi live streaming parity (Option A) [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: `t3/investigate-live-audio-streaming`
PRs: https://github.com/eric-edouard/life/pull/4053

## Goal

Bring Omi CV1 pendants on custody firmware (`>= 3.0.24`, reporting `OMI_CAP_LIVE_PERSIST` = `0x02` in `INFO`) to Limitless-class latency on iOS:

- Persistent background BLE link (no disconnect/rest after drain on custody firmware; legacy `< 3.0.24` stays on the existing resting-batch path).
- Live audio streaming (`19B10001`) enabled **only after** an explicit custody negotiation state machine succeeds (`CUSTODY_ENABLE` `0x14` → exact 3-byte ACK granting `0x02` → confirmed notification activation), driving <1 s local `HeyLifeShadowDetector` wake feedback and keeping iOS awake in background (`bluetooth-central`).
- SD ring (`INFO` → `READ` → `SourceStore.persist` → `ADVANCE_ID`) remains the **single durable storage truth** (`PageSink.ackableIndex` untouched). New drains trigger automatically on `NOTIFY_LIVE_MARK` (`0x06`, every ~3.6–4 s of speech) and immediately on a wake candidate or Omi `SINGLE_TAP` button press (`23BA7925`).
- Live Omi `SINGLE_TAP` wired into `shortPresses` (phone-clock stamped) and existing press uploader.
- Live `Heartbeat`, `VoiceExercise` enrollment, and `HeyLifeShadowDetector` driven by actual session live state exposed on `CaptureStatus`.

## Observable success

1. On custody Omi (`3.0.24+` / `3.0.26`), after backlog drain and all outstanding `ADVANCE_ID` ACKs settle, `DrainCoordinator` stays `.ready`, sends `CUSTODY_ENABLE(v1, 0x0F)`, verifies the exact 3-byte ACK `[0x01, 0x00, grantedCaps]` with `grantedCaps & 0x02 != 0`, enables `19B10001` + `23BA7925` notifications, and marks `status.isOmiLive = true` only after `19B10001` notification activation is confirmed.
2. If firmware `< 3.0.24`, `INFO` lacks `0x02` or `ringID`, `CUSTODY_ENABLE` is refused/partial/timed out, or notification activation fails, live audio is **never** left subscribed, and the Omi falls back to `.resting`.
3. On link-up / iOS state restoration, any restored live-audio or button notification subscription is immediately disabled (`setNotifyValue(false)`) until custody negotiation succeeds on the current generation.
4. `NOTIFY_LIVE_MARK` (`0x06`), wake candidates, and `SINGLE_TAP` always trigger a guaranteed fresh `INFO` → `READ` → `ADVANCE_ID` drain (coalesced into `catchUpPending` if a drain/query is active, never skipped by Limitless `tailing` / `streamIsCurrent`).
5. Live Opus frames on `19B10001` reassemble (`packet_id u16 LE`, `fragment_index u8`) into monotonically indexed `StoredAudioPage` batches (25 frames = 500 ms, plus a 250 ms idle flush so trailing speech is never stranded), stamped with the **start** time of the batch, and bump `pageIndex` by `+2` across BLE packet gaps so `HeyLifeShadowDetector` resets its Opus/ONNX state only on genuine drops.
6. Wake candidates pass the originating source (`omi-pendant` or `limitless-pendant`) to `SyncStore.wakeTriggered(source:start:end:)`, post `POST /sources/omi-pendant/wakes`, bypass the 15 s background upload gap, and immediately trigger `capture.syncNow()`.
7. `SINGLE_TAP` on `23BA7925` (exact 8 bytes, two little-endian `UInt32`s, first == `1`; malformed short payloads rejected) emits a `ShortPress` on `coordinator.shortPresses`, routes through `SyncStore.pressTriggered`, and triggers immediate ring drain + follow-up.
8. `VoiceExercise.canSpeak` accepts `.ready(peripheral)` when `status.isOmiLive == true` (and `.resting(peripheral)` for legacy resting Omi). `CaptureStore` updates `heyLifeShadow` on both `connection` and `isOmiLive` transitions.
9. Legacy `3.0.20–3.0.23` Omi behavior and Limitless Pendant behavior are unchanged.

## Consequential decisions & invariants (revised after plan review)

1. **Explicit custody negotiation state machine (`OmiCustodyState` on `Session`):**
   - States: `.inactive` → `.awaitingAck(requestID)` → `.subscribing` → `.live` | `.failed`.
   - **Preconditions to enter `.awaitingAck`:**
     - Explicit current-link firmware check `OmiFirmware.supportsCustody(linkRevision)` (`version >= OmiFirmware.custodyFixedIn` = `[3, 0, 24]`; explicitly rejects `3.0.20`–`3.0.23` and unknown revisions).
     - Valid custody `INFO` on this connection with `ringID != nil` and `caps & 0x02 != 0` (`OMI_CAP_LIVE_PERSIST`).
     - Initial backlog drain finished (`drain == nil`) AND `acksInFlight.isEmpty` AND no prior `ADVANCE_ID` timed out on this connection (so `OmiCodec.advancesInFlight` FIFO is guaranteed empty and can never alias `CUSTODY_ENABLE`).
     - `!isHeldForFirmwareUpdate` and `!isOffLinkForFirmwareUpdate`.
   - **ACK timeout recovery:** If an `ADVANCE_ID` times out (`acknowledgeTimedOut`) while `awaitsAcknowledgeReply` is true, the codec FIFO and firmware queue may be out of sync — immediately trigger a clean reconnect (`connection.handle(.stalled(peripheral))` on a persistent-link Omi, or `letGo` on legacy) instead of negotiating custody on a desynchronized FIFO.
   - **ACK validation:** Only an exact 3-byte `NOTIFY_ACK` `[0x01, 0x00, grantedCaps]` with `(grantedCaps & 0x02) != 0` while in `.awaitingAck(id)` advances to `.subscribing`. 2-byte ACKs, non-zero status, missing `0x02`, unsolicited ACKs, or late ACKs after timeout are rejected and transition to `.failed` → `letGo(generation)` (`.resting`).
   - **Confirmed subscription:** In `.subscribing`, coordinator calls `transport.setOmiLiveStreaming(true)` and waits (bounded by `replyTimeout`) for `.omiLiveStreamingChanged(true)` from `didUpdateNotificationState` on `19B10001`. Only then does it transition to `.live` and set `status.isOmiLive = true`. Any error, timeout, reconnect, or firmware hold cancels/unsubscribes and transitions to `.failed` / `.inactive`.
   - **Restored subscriptions:** In `CoreBluetoothTransport.didDiscoverCharacteristics`, if `audioData` (`19B10001`) or `buttonData` (`23BA7925`) is already `isNotifying` (e.g., iOS state restoration), immediately call `setNotifyValue(false, for:)` so live audio can never stream without `CUSTODY_ENABLE` on the new link.
   - **No FIFO ACK aliasing:** `OmiCodec` tracks custody-enable request separately from `advancesInFlight` (and coordinator never sends `CUSTODY_ENABLE` while `acksInFlight` is non-empty, nor `ADVANCE_ID` while `.awaitingAck`).

2. **Keep Limitless `tailing` completely separate from Omi persistent link:**
   - Only `.limitless` sets `session?.tailing = true`. For `.omi`, `tailing` is always `false`.
   - Per-session link retention: `sessionHoldsLink` is `true` for `.limitless`, or for `.omi` when `omiCustodyState` is `.awaitingAck`, `.subscribing`, or `.live` (or while `omiLivePersistCapable` before initial drain finishes so we don't drop the link before negotiating custody). If negotiation fails (`.failed`) or firmware lacks custody, `sessionHoldsLink` is `false` and `letGo(generation)` releases to `.resting`.
   - Coalesced durable catch-up: `LIVE_MARK`, wake, and `SINGLE_TAP` call `triggerOmiCatchUp(generation)`. If a drain, `awaitingInfo`, or `.drain` query is in flight, set `session?.catchUpPending = true`; otherwise call `startCycle(generation)` directly (fresh `INFO` → `READ` → `ADVANCE_ID`). In `finish()` and empty-drain branches, if `sessionHoldsLink` and `catchUpPending == true`, clear `catchUpPending` and call `startCycle(generation)` (never `catchUp` gated on `streamIsCurrent`).
   - If `acksInFlight` is still non-empty when `finish()` completes on a custody Omi, wait for `acksInFlight` to empty (via `letGoIfWaiting` / `onAcksDrained`) before negotiating `CUSTODY_ENABLE` (or before starting a coalesced `startCycle` if needed).

3. **Detector batching & timing (`HeyLifeShadowDetector`):**
   - Maintain per-session `omiLiveBatchIndex: UInt64 = 0`, `omiLiveFrames: [Data] = []`, `omiLiveBatchStartMillis: Int64?`, and an idle-flush task.
   - On each complete 20 ms Opus frame from `OmiLiveAudioReassembler`:
     - If the reassembler reports a `packet_id` discontinuity (dropped BLE fragment), flush any buffered frames first and increment `omiLiveBatchIndex += 1` (creating a deliberate `+2` index jump so `HeyLifeShadowDetector` resets its Opus decoder + ONNX state on real drops).
     - Record `omiLiveBatchStartMillis = Int64(now().timeIntervalSince1970 * 1000)` when the first frame enters `omiLiveFrames`.
     - Flush when `omiLiveFrames.count >= 25` (500 ms) OR after 250 ms of no new frames (idle flush timer, fenced by `generation`).
     - Emit `StoredAudioPage(pageIndex: index, deviceTimeMillis: batchStartMillis, packets: frames, receivedAt: now())` to `onLiveAudioPage`, then increment `omiLiveBatchIndex += 1`.
   - Never write live frames to `SourceStore` and never advance `ackableIndex` from live audio.

4. **Wake hints & button routing:**
   - `SyncStore.wakeTriggered(source: String, start: Date, end: Date)` takes the originating `source` (`CaptureStore.deviceID` / `kind.deviceID`), replacing the hardcoded `DeviceKind.limitless.deviceID`.
   - `LifeApp.swift` passes the active `deviceID` to `sync.wakeTriggered(source:start:end:)` and calls `Task { await capture.syncNow() }` when `capture.pairedKind == .omi` so the Omi's dirty in-RAM batch flushes immediately via `INFO` → `READ`.
   - Button (`23BA7925`, service `23BA7924`): decode exact 8-byte little-endian `UInt32[2]`; reject payloads with `count != 8`; emit `ShortPress` only when word 0 == `1` (`SINGLE_TAP`), stamped with `now()`. No arbitrary 1.5 s debounce (firmware `button.c` already debounces hardware presses at 40 ms and only retries double-taps, not single-taps).

5. **Stall watchdog & bounded storage recovery:**
   - Do **not** update `status.lastContact` on `.omiLiveAudio` packets while `current.queries` is non-empty or `current.drain != nil`, so a stuck storage query or drain still trips `queryTimedOut` (10 s) / `watchForIdleDownload` (5 s) / `watchStall`.
   - **No wedged paused drain:** On `queryTimedOut` for `.resumeDownload`, clear the paused `session?.drain` (rescuing any remaining queued pages via `persistLoop` or `endSession` isn't needed since `queue.count <= queuedPagesLowWater` and un-ACKed pages stay safe on the ring) and transition to `.failed(.noReply)` — or if `sessionHoldsLink`, clear `session?.drain = nil` so the next `LIVE_MARK` / `syncNow` / `resyncWhileActive` starts a fresh `INFO` → `READ` instead of wedging forever while `LIVE_MARK` refreshes `lastContact`.
   - **Bounded durable-progress recovery:** Track `lastDurableProgressAt` (or rely on `queryTimedOut` clearing `.drain` + `watchForIdleDownload` finishing stalled reads) so continuous `LIVE_MARK` / live audio notifications can NEVER mask a stuck `.resumeDownload` or active drain.

6. **Session live state on `CaptureStatus`:**
   - Add `public var isOmiLive: Bool = false` to `CaptureStatus` (included in `forScreen` and `Equatable`).
   - `VoiceExercise.canSpeak`: when `kind == .omi`, accept `.ready(peripheral)` if `status.isOmiLive`, else `.resting(peripheral)`.
   - `CaptureStore.receive`: call `heyLifeShadow.setConnection(new.connection, kind: new.deviceKind, isOmiLive: new.isOmiLive, client: serverClient?())` whenever `new.connection != old.connection || new.isOmiLive != old.isOmiLive`.
   - `HeyLifeShadowDetector.setConnection`: active when `case .ready = connection` AND `(kind == .limitless || (kind == .omi && isOmiLive))`.
   - `Heartbeat.swift`: include Omi in heartbeat when `status.isOmiLive` (omit only when resting/legacy Omi).

## Verified wire formats (Omi CV1 `3.0.24` & `3.0.26`)

| Item | Contract |
|---|---|
| Audio service / data char | `19B10000-E8F2-537E-4F6C-D104768A1214` / `19B10001-E8F2-537E-4F6C-D104768A1214` |
| Audio packet header | `[packet_id u16 LE, fragment_index u8, payload...]` (`packet_id` increments per fragment) |
| Button service / data char | `23BA7924-0000-1000-7450-346EAC492E92` / `23BA7925-0000-1000-7450-346EAC492E92` |
| Button `SINGLE_TAP` | Exact 8 bytes: two little-endian `UInt32`s, first == `1` |
| `CUSTODY_ENABLE` cmd | `[0x14, 0x01, 0x0F]` (version 1, caps mask `0x0F`) |
| `CUSTODY_ENABLE` ACK | Exact 3 bytes: `[0x01, 0x00, grantedCaps]` (`grantedCaps & 0x02 != 0`) |
| `NOTIFY_LIVE_MARK` | Exact 19 bytes: `[0x06, ring_id u64 BE, ring_seq u64 BE, live_index u16 BE]` |

## Checks & proof

- `PendantProtocolTests` (`OmiTests.swift`):
  - `CUSTODY_ENABLE` encode/decode, 3-byte ACK vs 2-byte ACK vs error status, `LIVE_MARK` encode/decode + truncation rejection.
  - `OmiLiveAudioReassembler`: single-fragment, multi-fragment, `0xFFFF -> 0x0000` wrap, packet drop gap reporting.
  - `OmiButtonEvent`: exact 8-byte `SINGLE_TAP = 1`, non-tap codes (press/release/double/long), reject malformed short (<8) and oversized (>8) payloads.
- `CaptureTests` (`OmiDrainTests.swift` + `VoiceExerciseTests` / `HeartbeatTests`):
  1. Custody Omi (`3.0.24+`) drains backlog → waits for `ADVANCE_ID` ACK → sends `CUSTODY_ENABLE` → verifies 3-byte ACK with `0x02` → enables live notifications → confirms notification activation → sets `status.isOmiLive = true` and stays `.ready`.
  2. Custody Omi with `3.0.20` firmware (rejected by `supportsCustody`), rejected ACK, 2-byte ACK, missing `0x02` bit, timeout, late ACK after timeout, `ADVANCE_ID` timeout (triggers reconnect instead of custody enable on stale FIFO), or notification enable failure → **never** enters `.live`, unsubscribes if needed, falls back cleanly.
  3. Firmware update hold during negotiation cancels live enable and never subscribes.
  4. Legacy Omi (`3.0.21`) → never sends `CUSTODY_ENABLE`, never subscribes, rests after drain.
  5. `LIVE_MARK` while idle triggers fresh `INFO` → `READ` → `SourceStore` → `ADVANCE_ID` (never skipped by `tailing`); `LIVE_MARK` during an active drain coalesces into one guaranteed follow-up `INFO` after finish.
  6. Live audio frames batch at 25 frames (500 ms) AND flush on 250 ms idle with monotonic `pageIndex`, start-of-batch `deviceTimeMillis`, and `+2` jump on packet drops — never writing to `SourceStore` or advancing `ackableIndex`.
  7. `SINGLE_TAP` (8 bytes) emits `ShortPress`, triggers immediate ring drain, and passes through `Uploader.notePress` → `postPress` asserting `source == "omi-pendant"`, `press.id`, and `press.at`; malformed short button payload is ignored.
  8. Continuous live audio + `LIVE_MARK` with a stalled `.resumeDownload` query clears the wedged paused drain on `queryTimedOut` and recovers on the next `LIVE_MARK` / cycle.
  9. `VoiceExercise.canSpeak` accepts `.ready` when `status.isOmiLive == true` and `.resting` when `status.isOmiLive == false`.
  10. `SyncStore` wake source routing verified (posts to `omi-pendant` for Omi).
- Full gate: `bun run check`.
- Post-merge physical hardware verification (tracked in thread): locked-screen wake latency, quiet-period recovery, ring continuity, and button delivery on a CV1 running `3.0.26`.

## Milestones

- [x] Verify Omi button GATT service & characteristic UUIDs in firmware · M01
- [x] Pass independent plan review on amended plan · M02
- [x] Implement protocol & transport seam (`Omi.swift`, `Transport`, `CoreBluetoothTransport`, `FakeOmiTransport`, `CaptureStatus`) · M03
- [x] Wire `DrainCoordinator`, `OmiCodec`, `VoiceExercise`, `HeyLifeShadowDetector`, `CaptureStore`, `SyncStore`, `LifeApp`, `Heartbeat` · M04
- [x] Add unit tests, update docs, pass `bun run check` · M05
- [x] Independent PR review & land on main · M06
