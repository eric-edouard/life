import CaptureTypes
import Foundation
import PendantProtocol
import Timeline

/// Omi custody live streaming (`CUSTODY_ENABLE` 0x14, `19B10001` live Opus audio, `23BA7925` button, `LIVE_MARK` 0x06).
///
/// The SD ring remains the sole durable storage path (`PageSink.ackableIndex` untouched). Live audio is subscribed to
/// ONLY after `CUSTODY_ENABLE` returns an exact 3-byte ACK granting `OMI_CAP_LIVE_PERSIST` (`0x02`) on the current
/// connection, and drives instant local wake detection (`HeyLifeShadowDetector`) plus iOS background wakes.
extension DrainCoordinator {
    enum OmiCustodyState: Equatable {
        case inactive
        case awaitingAck(requestID: Int64)
        case subscribing
        case live
        case failed
    }

    /// Throttle `status.lastContact` updates during 50 Hz live audio to avoid spamming MainActor status snapshots.
    static let omiLiveContactThrottle: TimeInterval = 5
    /// 25 × 20 ms Opus frames = 500 ms per live wake-detector batch.
    static let omiLiveBatchFrames = 25
    /// Flush partial trailing speech quickly so a short utterance followed by silence is never stranded.
    static let omiLiveIdleFlush: Duration = .milliseconds(250)

    /// Whether this connection retains its BLE link after a drain settles.
    func sessionHoldsLink(_ current: Session) -> Bool {
        if current.kind == .limitless { return true }
        guard current.kind == .omi else { return false }
        if current.omiHadAdvanceTimeout { return false }
        switch current.omiCustodyState {
        case .awaitingAck, .subscribing, .live: return true
        case .failed: return false
        case .inactive: return canNegotiateOmiLive(current)
        }
    }

    /// Whether this connection satisfies the static firmware and `INFO` prerequisites for `CUSTODY_ENABLE`.
    func canNegotiateOmiLive(_ current: Session) -> Bool {
        guard current.kind == .omi, OmiFirmware.supportsCustody(linkRevision),
            let codec = current.codec as? OmiCodec,
            let ring = codec.ring, ring.ringID != nil, ring.custody?.supportsLivePersist == true
        else { return false }
        return true
    }

    /// Sends `CUSTODY_ENABLE` once the initial drain and all outstanding `ADVANCE_ID` ACKs have settled.
    func negotiateOmiLiveIfReady(_ generation: UInt64) async {
        guard !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            var current = session, current.generation == generation,
            current.kind == .omi, current.omiCustodyState == .inactive,
            current.drain == nil, current.acksInFlight.isEmpty, !current.omiHadAdvanceTimeout,
            canNegotiateOmiLive(current),
            var codec = current.codec as? OmiCodec
        else { return }

        let (writes, requestID) = codec.encodeCustodyEnable()
        current.codec = codec
        current.omiCustodyState = .awaitingAck(requestID: requestID)
        session = current

        let timeout = configuration.replyTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.omiCustodyEnableTimedOut(requestID, generation)
        }

        writesInFlight += 1
        defer { writesInFlight -= 1 }
        do {
            for (target, bytes) in writes { try await transport.write(bytes, to: target) }
        } catch .insufficientAuthentication {
            await apply(connection.handle(.pairingRequired(current.peripheral)))
        } catch {
            // Disconnect event ends the session cleanly.
        }
    }

    func handleOmiCustodyAck(
        _ ack: (requestID: Int64, status: UInt8, grantedCaps: UInt8?), _ generation: UInt64
    ) async {
        guard let current = session, current.generation == generation,
            case .awaitingAck(let expectedID) = current.omiCustodyState,
            ack.requestID == expectedID
        else { return }

        guard !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            ack.status == 0, let granted = ack.grantedCaps, (granted & OmiCustody.livePersistCap) != 0
        else {
            await failOmiLive(generation)
            return
        }

        session?.omiCustodyState = .subscribing
        await transport.setOmiLiveStreaming(true)
        let timeout = configuration.replyTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.omiLiveSubscribeTimedOut(generation)
        }
    }

    func omiCustodyEnableTimedOut(_ requestID: Int64, _ generation: UInt64) async {
        guard var current = session, current.generation == generation,
            case .awaitingAck(let expectedID) = current.omiCustodyState, expectedID == requestID
        else { return }
        if var codec = current.codec as? OmiCodec {
            codec.cancelCustodyEnable(requestID)
            current.codec = codec
            session = current
        }
        await failOmiLive(generation)
    }

    func omiLiveSubscribeTimedOut(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, current.omiCustodyState == .subscribing else {
            return
        }
        await transport.setOmiLiveStreaming(false)
        await failOmiLive(generation)
    }

    func handleOmiLiveStreamingChanged(_ enabled: Bool) async {
        guard let current = session, current.kind == .omi else {
            if enabled { await transport.setOmiLiveStreaming(false) }
            return
        }
        if enabled {
            guard current.omiCustodyState == .subscribing, !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate else {
                await transport.setOmiLiveStreaming(false)
                return
            }
            session?.omiCustodyState = .live
            status.isOmiLive = true
            if session?.catchUpPending == true {
                session?.catchUpPending = false
                await startCycle(current.generation)
            }
        } else if current.omiCustodyState == .subscribing || current.omiCustodyState == .live {
            await failOmiLive(current.generation)
        }
    }

    func failOmiLive(_ generation: UInt64) async {
        guard let current = session, current.generation == generation else { return }
        current.omiLiveIdleFlushTask?.cancel()
        session?.omiLiveIdleFlushTask = nil
        session?.omiLiveIdleDeadline = nil
        session?.omiLiveFrames = []
        session?.omiLiveBatchStartMillis = nil
        session?.omiCustodyState = .failed
        status.isOmiLive = false
        if !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate, current.drain == nil {
            await letGo(generation)
        }
    }

    func handleOmiLiveMark(ringID: UInt64, ringSeq: UInt64, _ generation: UInt64) async {
        guard let current = session, current.generation == generation, current.kind == .omi,
            sessionHoldsLink(current)
        else { return }
        await startCycle(generation)
    }

    func handleOmiLiveAudio(_ packet: Data) {
        guard var current = session, current.kind == .omi, current.omiCustodyState == .live else { return }
        // Refresh lastContact at most once every `omiLiveContactThrottle` s and only when no storage query or drain
        // is in flight, so 50 Hz live audio neither floods MainActor nor masks a wedged storage command.
        let at = now()
        if current.queries.isEmpty, current.drain == nil,
            at.timeIntervalSince(status.lastContact ?? .distantPast) >= Self.omiLiveContactThrottle
        {
            status.lastContact = at
        }

        let (frames, droppedGap) = current.omiLiveAudio.accept(packet)
        session = current

        if droppedGap {
            emitOmiLiveBatch(current.generation, includePendingReassemblerFrame: false)
            // Jump by +1 after emitting (so next batch is +2 from previous) to signal a discontinuity to the detector.
            session?.omiLiveBatchIndex += 1
        }
        if !frames.isEmpty {
            if session?.omiLiveBatchStartMillis == nil {
                session?.omiLiveBatchStartMillis = Int64(at.timeIntervalSince1970 * 1000)
            }
            session?.omiLiveFrames.append(contentsOf: frames)
            while (session?.omiLiveFrames.count ?? 0) >= Self.omiLiveBatchFrames {
                emitOmiLiveChunk(current.generation, count: Self.omiLiveBatchFrames)
            }
        }
        armOmiLiveIdleFlush(current.generation, at: at)
    }

    private func armOmiLiveIdleFlush(_ generation: UInt64, at: Date) {
        session?.omiLiveIdleDeadline = at.addingTimeInterval(0.25)
        guard session?.omiLiveIdleFlushTask == nil else { return }
        session?.omiLiveIdleFlushTask = Task {
            while !Task.isCancelled {
                guard let wait = self.nextOmiLiveIdleWait(generation) else { return }
                do { try await clock.sleep(for: wait) } catch { return }
            }
        }
    }

    private func nextOmiLiveIdleWait(_ generation: UInt64) -> Duration? {
        guard let current = session, current.generation == generation, current.omiCustodyState == .live,
            let deadline = current.omiLiveIdleDeadline
        else {
            session?.omiLiveIdleFlushTask = nil
            return nil
        }
        let remaining = deadline.timeIntervalSince(now())
        if remaining > 0.005 {
            return .milliseconds(Int64((remaining * 1000).rounded(.up)))
        }
        session?.omiLiveIdleDeadline = nil
        session?.omiLiveIdleFlushTask = nil
        emitOmiLiveBatch(generation, includePendingReassemblerFrame: true)
        return nil
    }

    private func emitOmiLiveBatch(_ generation: UInt64, includePendingReassemblerFrame: Bool) {
        guard session?.generation == generation else { return }
        if includePendingReassemblerFrame, let tail = session?.omiLiveAudio.flush() {
            if session?.omiLiveBatchStartMillis == nil {
                session?.omiLiveBatchStartMillis = Int64(now().timeIntervalSince1970 * 1000)
            }
            session?.omiLiveFrames.append(tail)
        }
        let count = session?.omiLiveFrames.count ?? 0
        guard count > 0 else { return }
        emitOmiLiveChunk(generation, count: count)
    }

    private func emitOmiLiveChunk(_ generation: UInt64, count: Int) {
        guard var current = session, current.generation == generation, count > 0,
            current.omiLiveFrames.count >= count
        else { return }
        let chunk = Array(current.omiLiveFrames.prefix(count))
        current.omiLiveFrames.removeFirst(count)
        let batchIndex = current.omiLiveBatchIndex
        current.omiLiveBatchIndex += 1
        let nowDate = now()
        let startMillis = current.omiLiveBatchStartMillis ?? Int64(nowDate.timeIntervalSince1970 * 1000)
        if current.omiLiveFrames.isEmpty {
            current.omiLiveBatchStartMillis = nil
        } else {
            current.omiLiveBatchStartMillis = startMillis + Int64(count) * DeviceKind.packetMillis
        }
        session = current

        onLiveAudioPage?(
            StoredAudioPage(
                pageIndex: batchIndex, deviceTimeMillis: startMillis, packets: chunk, receivedAt: nowDate))
    }

    func handleOmiButton(_ payload: Data) async {
        guard let current = session, current.kind == .omi, current.omiCustodyState == .live,
            OmiButtonEvent.isSingleTap(payload)
        else { return }
        let at = now()
        status.lastContact = at
        status.lastButton = Observed(.short, at: at)
        let press = ShortPress(
            id: UUID().uuidString.lowercased(),
            at: CaptureInstant(millis: Int64(at.timeIntervalSince1970 * 1000)),
            isPausedAtPress: false)
        shortPressContinuation.yield(press)
        event("capture.short_press", ["id": press.id, "paused": "0"])
        await startCycle(current.generation)
        schedulePressFollowUp(current.generation)
    }
}
