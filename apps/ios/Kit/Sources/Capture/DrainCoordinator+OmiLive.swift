import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Timeline

/// Omi live streaming for both custody firmware (`INFO` advertises `OMI_CAP_LIVE_PERSIST` `0x02` + `ringID`, e.g.
/// `3.0.23+`) and pre-custody ring firmware (`3.0.20–3.0.22` without `0x02`).
///
/// - **Custody mode:** `CUSTODY_ENABLE` (`0x14`) -> exact 3-byte ACK granting `0x02` -> subscribe `19B10001` + `23BA7925`.
///   The SD ring remains the sole durable storage path (`PageSink.ackableIndex` untouched).
/// - **Phone-persisted mode:** Subscribe `19B10001` + `23BA7925` immediately after `INFO` into a disjoint `omi-live-*`
///   `FlashLife`. Live Opus frames are byte-bounded packed into 444-byte `OmiRecord`s and persisted durably to
///   `SourceStore` *before* feeding `onLiveAudioPage` (no false "Life is listening…"). Live records never trigger SD `ADVANCE`. Any
///   storage or subscribe failure immediately unsubscribes and falls back to `.resting` so the Omi records to SD.
extension DrainCoordinator {
    enum OmiLiveMode: Equatable {
        case custody
        case phonePersisted
    }

    enum OmiCustodyState: Equatable {
        case inactive
        case awaitingAck(requestID: Int64)
        case subscribing(OmiLiveMode)
        case live(OmiLiveMode)
        case failed
    }

    struct OmiLiveRecord: Sendable {
        let seq: UInt64
        let timestampMillis: Int64
        let record: Data
        let frames: [Data]
        let receivedAt: Date
        let precededByGap: Bool
    }

    /// What one connection's Omi live streaming holds. Changed in place on `session` (`session?.omi`): a copy is
    /// never written back across an `await`, or it would undo what arrived meanwhile.
    struct OmiLive {
        /// Where live streaming stands, on custody firmware (`>= 3.0.24`) and on the firmware before it.
        var custodyState: OmiCustodyState = .inactive
        var audio = OmiLiveAudioReassembler()
        var frames: [Data] = []
        var batchStartMillis: Int64?
        var batchIndex: UInt64 = 0
        var idleFlushTask: Task<Void, Never>?
        var idleDeadline: Date?
        var hadAdvanceTimeout = false
        /// Last custody `ring_id` seen on this connection, so a clear while connected starts a new flash life cleanly.
        var ringID: UInt64?
        /// Disjoint flash life for pre-custody Omi (`3.0.20–3.0.22`) phone-persisted live `OmiRecord`s.
        var life: FlashLife?
        var packFrames: [Data] = []
        var packStartMillis: Int64?
        var lastTimestampMillis: Int64?
        var nextSeq: UInt64 = 0
        var persistQueue: [OmiLiveRecord] = []
        var isPersisting = false
        var hasPendingGap = false
        var lastPersistedSeq: UInt64?
        var lastPersistedAt: Date?
        var lastPublishedAt: Date?
        /// True only once the offline SD ring drain on this connection has confirmed caught-up (never after
        /// `.incomplete`).
        var isOfflineDrainCaughtUp = false
    }

    /// Throttle `status.lastContact` updates during 50 Hz live audio to avoid spamming MainActor status snapshots.
    static let omiLiveContactThrottle: TimeInterval = 5
    /// 25 × 20 ms Opus frames = 500 ms per live wake-detector batch.
    static let omiLiveBatchFrames = 25
    /// Flush partial trailing speech quickly so a short utterance followed by silence is never stranded.
    static let omiLiveIdleFlush: Duration = .milliseconds(250)
    /// 5 × 20 ms Opus frames = 100 ms per packed `OmiRecord`, matching native Omi firmware cadence.
    static let omiLivePackFrameCount = 5
    /// Upper bound on queued live records waiting for SQLite persist (~50 s) before failing safe to `.resting`.
    static let omiLivePersistQueueLimit = 512
    /// Minimum interval between steady-state durable frontier publications in phone-persisted live mode.
    static let omiLivePublishThrottle: TimeInterval = 5

    /// Whether this connection retains its BLE link after a drain settles.
    func sessionHoldsLink(_ current: Session) -> Bool {
        if current.kind.pushesPages { return true }
        guard current.kind == .omi else { return false }
        if current.omi.hadAdvanceTimeout { return false }
        switch current.omi.custodyState {
        case .awaitingAck, .subscribing, .live: return true
        case .failed: return false
        case .inactive: return canNegotiateOmiCustody(current) || canStartOmiPhonePersistedLive(current)
        }
    }

    /// Whether `INFO` advertised `OMI_CAP_LIVE_PERSIST` (`0x02`) + `ringID` (custody path: `3.0.23`, `3.0.24`, `3.0.26`+).
    func canNegotiateOmiCustody(_ current: Session) -> Bool {
        guard current.kind == .omi, !OmiFirmware.isTooOld(linkRevision),
            let codec = current.codec as? OmiCodec,
            let ring = codec.ring, ring.ringID != nil, ring.custody?.supportsLivePersist == true
        else { return false }
        return true
    }

    /// Whether this is a supported pre-custody ring Omi (`>= 3.0.20`) whose `INFO` lacks `OMI_CAP_LIVE_PERSIST`.
    func canStartOmiPhonePersistedLive(_ current: Session) -> Bool {
        guard current.kind == .omi, !OmiFirmware.isTooOld(linkRevision),
            let codec = current.codec as? OmiCodec, codec.ring != nil,
            !canNegotiateOmiCustody(current)
        else { return false }
        return true
    }

    /// Starts phone-persisted live streaming immediately after `INFO` (before/alongside offline SD drain) so `3.0.20`/`3.0.21`
    /// do not drop live audio while connected unsubscribed during a backlog drain. The disjoint `omi-live-*` flash life
    /// is allocated lazily on the first live record persisted so quiet/draining-only sessions leave no empty lives.
    func startOmiPhonePersistedLiveIfReady(_ generation: UInt64) async {
        guard !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            let current = session, current.generation == generation,
            current.kind == .omi, current.omi.custodyState == .inactive,
            !current.omi.hadAdvanceTimeout, canStartOmiPhonePersistedLive(current)
        else { return }

        session?.omi.custodyState = .subscribing(.phonePersisted)
        await transport.setOmiLiveStreaming(true)
        let timeout = configuration.replyTimeout
        Task {
            do { try await clock.sleep(for: timeout) } catch { return }
            await self.omiLiveSubscribeTimedOut(generation)
        }
    }

    /// Sends `CUSTODY_ENABLE` once the initial drain and all outstanding `ADVANCE_ID` ACKs have settled.
    func negotiateOmiLiveIfReady(_ generation: UInt64) async {
        guard !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            var current = session, current.generation == generation,
            current.kind == .omi, current.omi.custodyState == .inactive,
            !current.omi.hadAdvanceTimeout
        else { return }

        if canStartOmiPhonePersistedLive(current) {
            await startOmiPhonePersistedLiveIfReady(generation)
            return
        }

        guard current.drain == nil, current.acksInFlight.isEmpty,
            canNegotiateOmiCustody(current),
            var codec = current.codec as? OmiCodec
        else { return }

        let (writes, requestID) = codec.encodeCustodyEnable()
        current.codec = codec
        current.omi.custodyState = .awaitingAck(requestID: requestID)
        session = current

        let timeout = configuration.replyTimeout
        Task {
            do { try await clock.sleep(for: timeout) } catch { return }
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
            case .awaitingAck(let expectedID) = current.omi.custodyState,
            ack.requestID == expectedID
        else { return }

        guard !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            ack.status == 0, let granted = ack.grantedCaps, (granted & OmiCustody.livePersistCap) != 0
        else {
            await failOmiLive(generation)
            return
        }

        session?.omi.custodyState = .subscribing(.custody)
        await transport.setOmiLiveStreaming(true)
        let timeout = configuration.replyTimeout
        Task {
            do { try await clock.sleep(for: timeout) } catch { return }
            await self.omiLiveSubscribeTimedOut(generation)
        }
    }

    func omiCustodyEnableTimedOut(_ requestID: Int64, _ generation: UInt64) async {
        guard var current = session, current.generation == generation,
            case .awaitingAck(let expectedID) = current.omi.custodyState, expectedID == requestID
        else { return }
        if var codec = current.codec as? OmiCodec {
            codec.cancelCustodyEnable(requestID)
            current.codec = codec
            session = current
        }
        await failOmiLive(generation)
    }

    func omiLiveSubscribeTimedOut(_ generation: UInt64) async {
        guard let current = session, current.generation == generation,
            case .subscribing = current.omi.custodyState
        else { return }
        await transport.setOmiLiveStreaming(false)
        await failOmiLive(generation)
    }

    func handleOmiLiveStreamingChanged(_ enabled: Bool) async {
        guard let current = session, current.kind == .omi else {
            if enabled { await transport.setOmiLiveStreaming(false) }
            return
        }
        if enabled {
            guard case .subscribing(let mode) = current.omi.custodyState,
                !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate
            else {
                await transport.setOmiLiveStreaming(false)
                return
            }
            session?.omi.custodyState = .live(mode)
            status.isOmiLive = true
            if mode == .custody, session?.catchUpPending == true {
                session?.catchUpPending = false
                await startCycle(current.generation)
            }
        } else {
            switch current.omi.custodyState {
            case .subscribing, .live: await failOmiLive(current.generation)
            default: break
            }
        }
    }

    func failOmiLive(_ generation: UInt64) async {
        guard let current = session, current.generation == generation else { return }
        rescuePhonePersistedLiveFrames()
        current.omi.idleFlushTask?.cancel()
        session?.omi.idleFlushTask = nil
        session?.omi.idleDeadline = nil
        session?.omi.frames = []
        session?.omi.batchStartMillis = nil
        session?.omi.custodyState = .failed
        status.isOmiLive = false
        if !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            current.drain == nil, !current.awaitingInfo,
            !current.queries.contains(where: { $0.purpose == .drain })
        {
            await letGo(generation)
        }
    }

    func failOmiLiveStorage(_ detail: String, _ generation: UInt64) async {
        guard let current = session, current.generation == generation else { return }
        current.omi.idleFlushTask?.cancel()
        session?.omi.idleFlushTask = nil
        session?.omi.idleDeadline = nil
        session?.omi.frames = []
        session?.omi.batchStartMillis = nil
        session?.omi.packFrames = []
        session?.omi.persistQueue = []
        session?.omi.custodyState = .failed
        status.isOmiLive = false
        status.incidents.insert(.storageWriteFailed(detail))
        status.sync = .failed(.storage(detail))
        await transport.setOmiLiveStreaming(false)
        if !isHeldForFirmwareUpdate, !isOffLinkForFirmwareUpdate,
            current.drain == nil, !current.awaitingInfo,
            !current.queries.contains(where: { $0.purpose == .drain })
        {
            await letGo(generation)
        }
    }

    /// Rescues any complete live frames received in phone-persisted mode into `SourceStore` before tearing down a session.
    func rescuePhonePersistedLiveFrames() {
        guard var current = session, current.kind == .omi else { return }
        if let tail = current.omi.audio.flush() {
            current.omi.packFrames.append(tail)
        }
        if !current.omi.packFrames.isEmpty {
            let at = now()
            let stampMillis = max(
                current.omi.lastTimestampMillis ?? 0,
                current.omi.packStartMillis ?? Int64(at.timeIntervalSince1970 * 1000))
            let (records, _) = OmiRecord.pack(
                timestampSeconds: UInt32(clamping: stampMillis / 1000), frames: current.omi.packFrames)
            for bytes in records {
                let seq = current.omi.nextSeq
                current.omi.nextSeq += 1
                current.omi.persistQueue.append(
                    OmiLiveRecord(
                        seq: seq, timestampMillis: Int64(UInt32(clamping: stampMillis / 1000)) * 1000,
                        record: bytes, frames: current.omi.packFrames, receivedAt: at,
                        precededByGap: current.omi.hasPendingGap))
                current.omi.hasPendingGap = false
            }
            current.omi.packFrames = []
            current.omi.packStartMillis = nil
        }
        let remaining = current.omi.persistQueue
        let existingLiveLife = current.omi.life
        current.omi.persistQueue = []
        session = current
        guard !remaining.isEmpty else { return }
        let slot = deviceIDs(.omi)
        let sink = sink
        let event = event
        let write = current.omi.ringID == nil ? (current.codec as? OmiCodec)?.ring?.write : nil
        let rescue = Task {
            let life: FlashLife
            if let existingLiveLife {
                life = existingLiveLife
            } else {
                do {
                    life = try await sink.startOmiLive(deviceID: slot, ringWrite: write)
                } catch {
                    event("omi.live_rescue_failed", ["stage": "start", "error": String(describing: error)])
                    return
                }
            }
            for item in remaining {
                let raw = RawPage(
                    key: PageKey(deviceID: slot, index: life.base + item.seq),
                    session: 0, deviceTimeMillis: item.timestampMillis,
                    payload: item.record, receivedAt: item.receivedAt)
                do {
                    _ = try await sink.persist(raw)
                } catch {
                    event("omi.live_rescue_failed", ["stage": "persist", "error": String(describing: error)])
                }
            }
        }
        persistTasks = persistTasks.suffix(15) + [rescue]
    }

    func handleOmiLiveMark(ringID: UInt64, ringSeq: UInt64, _ generation: UInt64) async {
        guard let current = session, current.generation == generation, current.kind == .omi,
            sessionHoldsLink(current)
        else { return }
        await startCycle(generation)
    }

    func handleOmiLiveAudio(_ packet: Data) {
        guard var current = session, current.kind == .omi,
            case .live(let mode) = current.omi.custodyState
        else { return }
        // Refresh lastContact at most once every `omiLiveContactThrottle` s and only when no storage query or drain
        // is in flight, so 50 Hz live audio neither floods MainActor nor masks a wedged storage command.
        let at = now()
        if current.queries.isEmpty, current.drain == nil,
            at.timeIntervalSince(status.lastContact ?? .distantPast) >= Self.omiLiveContactThrottle
        {
            status.lastContact = at
        }

        let (frames, droppedGap) = current.omi.audio.accept(packet)
        session = current

        switch mode {
        case .custody:
            if droppedGap {
                emitOmiLiveBatch(current.generation, includePendingReassemblerFrame: false)
                session?.omi.batchIndex += 1
            }
            if !frames.isEmpty {
                enqueueDetectorFrames(frames, at: at, generation: current.generation)
            }
            armOmiLiveIdleFlush(current.generation, at: at)

        case .phonePersisted:
            if droppedGap {
                packPhonePersistedLiveFrames(current.generation, at: at, force: true)
                session?.omi.hasPendingGap = true
            }
            if !frames.isEmpty {
                if session?.omi.packStartMillis == nil {
                    let nowMillis = Int64(at.timeIntervalSince1970 * 1000)
                    let monotonic = max(session?.omi.lastTimestampMillis ?? 0, nowMillis)
                    session?.omi.packStartMillis = monotonic
                }
                session?.omi.packFrames.append(contentsOf: frames)
                if (session?.omi.packFrames.count ?? 0) >= Self.omiLivePackFrameCount {
                    packPhonePersistedLiveFrames(current.generation, at: at, force: false)
                }
            }
            armOmiLiveIdleFlush(current.generation, at: at)
        }
    }

    private func enqueueDetectorFrames(_ frames: [Data], at: Date, generation: UInt64) {
        guard session?.generation == generation, !frames.isEmpty else { return }
        // Both live modes reach here with complete frames. Don't let audio hide an unanswered storage query.
        if session?.queries.isEmpty == true, session?.drain == nil,
            at.timeIntervalSince(status.lastOmiAudioAt ?? .distantPast) >= Self.omiLiveContactThrottle
        {
            status.lastOmiAudioAt = at
        }
        if session?.omi.batchStartMillis == nil {
            session?.omi.batchStartMillis = Int64(at.timeIntervalSince1970 * 1000)
        }
        session?.omi.frames.append(contentsOf: frames)
        while (session?.omi.frames.count ?? 0) >= Self.omiLiveBatchFrames {
            emitOmiLiveChunk(generation, count: Self.omiLiveBatchFrames)
        }
    }

    private func packPhonePersistedLiveFrames(_ generation: UInt64, at: Date, force: Bool) {
        guard var current = session, current.generation == generation,
            case .live(.phonePersisted) = current.omi.custodyState
        else { return }
        if force, let tail = current.omi.audio.flush() {
            if current.omi.packStartMillis == nil {
                let nowMillis = Int64(at.timeIntervalSince1970 * 1000)
                current.omi.packStartMillis = max(current.omi.lastTimestampMillis ?? 0, nowMillis)
            }
            current.omi.packFrames.append(tail)
        }
        guard !current.omi.packFrames.isEmpty else {
            session = current
            return
        }
        let framesToPack = current.omi.packFrames
        let startMillis = current.omi.packStartMillis ?? Int64(at.timeIntervalSince1970 * 1000)
        let monotonicMillis = max(current.omi.lastTimestampMillis ?? 0, startMillis)
        let stampSeconds = UInt32(clamping: monotonicMillis / 1000)
        let (records, _) = OmiRecord.pack(timestampSeconds: stampSeconds, frames: framesToPack)
        current.omi.packFrames = []
        current.omi.packStartMillis = nil
        current.omi.lastTimestampMillis = monotonicMillis

        if current.omi.persistQueue.count + records.count > Self.omiLivePersistQueueLimit {
            session = current
            Task { await self.failOmiLiveStorage("phone-persisted live queue overflow", generation) }
            return
        }
        for (offset, bytes) in records.enumerated() {
            let seq = current.omi.nextSeq
            current.omi.nextSeq += 1
            let decodedFrames: [Data]
            do {
                decodedFrames = try OmiRecord(decoding: bytes).frames
            } catch {
                event("omi.live_decode_failed", ["error": String(describing: error)])
                decodedFrames = []
            }
            current.omi.persistQueue.append(
                OmiLiveRecord(
                    seq: seq, timestampMillis: Int64(stampSeconds) * 1000,
                    record: bytes, frames: decodedFrames, receivedAt: at,
                    precededByGap: offset == 0 ? current.omi.hasPendingGap : false))
            if offset == 0 { current.omi.hasPendingGap = false }
        }
        let shouldStart = !current.omi.isPersisting && !current.omi.persistQueue.isEmpty
        if shouldStart { current.omi.isPersisting = true }
        session = current

        if shouldStart {
            let task = Task { await self.phonePersistedLiveLoop(generation) }
            persistTasks = persistTasks.suffix(15) + [task]
        }
    }

    private func phonePersistedLiveLoop(_ generation: UInt64) async {
        while true {
            guard var current = session, current.generation == generation,
                case .live(.phonePersisted) = current.omi.custodyState
            else {
                if session?.generation == generation { session?.omi.isPersisting = false }
                return
            }
            guard !current.omi.persistQueue.isEmpty else {
                current.omi.isPersisting = false
                let shouldEmitTrailing = current.omi.packFrames.isEmpty && current.omi.idleDeadline == nil
                session = current
                if shouldEmitTrailing {
                    emitOmiLiveBatch(generation, includePendingReassemblerFrame: false)
                }
                return
            }
            var liveLife = current.omi.life
            if liveLife == nil {
                do {
                    let write = current.omi.ringID == nil ? (current.codec as? OmiCodec)?.ring?.write : nil
                    let created = try await sink.startOmiLive(deviceID: deviceIDs(.omi), ringWrite: write)
                    guard session?.generation == generation,
                        case .live(.phonePersisted) = session?.omi.custodyState
                    else { return }
                    session?.omi.life = created
                    liveLife = created
                } catch {
                    if session?.generation == generation { session?.omi.isPersisting = false }
                    await failOmiLiveStorage(String(describing: error), generation)
                    return
                }
            }
            guard var currentAfterLife = session, currentAfterLife.generation == generation,
                case .live(.phonePersisted) = currentAfterLife.omi.custodyState,
                let liveLife
            else { return }
            guard !currentAfterLife.omi.persistQueue.isEmpty else {
                currentAfterLife.omi.isPersisting = false
                session = currentAfterLife
                return
            }
            let item = currentAfterLife.omi.persistQueue.removeFirst()
            session = currentAfterLife

            let raw = RawPage(
                key: PageKey(deviceID: deviceIDs(.omi), index: liveLife.base + item.seq),
                session: 0, deviceTimeMillis: item.timestampMillis,
                payload: item.record, receivedAt: item.receivedAt)
            let outcome: PersistOutcome
            do {
                outcome = try await sink.persist(raw)
            } catch {
                if session?.generation == generation { session?.omi.isPersisting = false }
                await failOmiLiveStorage(String(describing: error), generation)
                return
            }
            guard session?.generation == generation,
                case .live(.phonePersisted) = session?.omi.custodyState
            else { return }

            switch outcome {
            case .stored:
                let audioSeconds = Double(Int64(item.frames.count) * DeviceKind.packetMillis) / 1000
                measuredAudio = (measuredAudio.seconds + audioSeconds, measuredAudio.pages + 1)
                status.saved.bytes += item.record.count
                status.saved.pushed += 1
                let prevAt = session?.omi.lastPersistedAt ?? .distantPast
                session?.omi.lastPersistedSeq = item.seq
                session?.omi.lastPersistedAt = max(prevAt, item.receivedAt)
                if item.precededByGap {
                    emitOmiLiveBatch(generation, includePendingReassemblerFrame: false)
                    session?.omi.batchIndex += 1
                }
                // Gate phone-persisted wake-detector delivery strictly on successful persistence so failed writes never fire
                // a false "Life is listening…" notification.
                enqueueDetectorFrames(item.frames, at: item.receivedAt, generation: generation)
                if session?.omi.persistQueue.isEmpty == true,
                    now().timeIntervalSince(session?.omi.lastPublishedAt ?? .distantPast)
                        >= Self.omiLivePublishThrottle
                {
                    publishPhonePersistedLiveFrontier(generation)
                }
            case .duplicate:
                let prevSeq = session?.omi.lastPersistedSeq ?? 0
                let prevAt = session?.omi.lastPersistedAt ?? .distantPast
                session?.omi.lastPersistedSeq = max(prevSeq, item.seq)
                session?.omi.lastPersistedAt = max(prevAt, item.receivedAt)
            case .conflict, .indexReused:
                session?.omi.isPersisting = false
                await failOmiLiveStorage("phone-persisted live conflict at \(item.seq)", generation)
                return
            }
        }
    }

    /// Publishes the actual durable contiguous frontier to `CaptureStatus` (preserving real `StorageState` telemetry
    /// from the last `INFO`, and ONLY when offline drain is confirmed caught-up and no live records remain queued).
    func publishPhonePersistedLiveFrontier(_ generation: UInt64) {
        guard let current = session, current.generation == generation,
            case .live(.phonePersisted) = current.omi.custodyState,
            current.drain == nil, current.omi.isOfflineDrainCaughtUp,
            current.omi.persistQueue.isEmpty, current.omi.packFrames.isEmpty,
            let liveLife = current.omi.life,
            let lastSeq = current.omi.lastPersistedSeq,
            let lastAt = current.omi.lastPersistedAt,
            let existingStorage = status.storage?.value
        else { return }
        let at = lastAt
        status.storage = Observed(existingStorage, at: at)
        status.backlog = Observed(
            Backlog(pages: 0, estimatedDuration: .zero, savedPage: liveLife.base + lastSeq), at: at)
        status.sync = .caughtUp(at: at)
        session?.omi.lastPublishedAt = at
    }

    /// Flushes any pending live frames in phone-persisted mode, waits for durable persistence, and publishes the frontier.
    func flushPhonePersistedLive(_ generation: UInt64) async {
        guard let current = session, current.generation == generation,
            case .live(.phonePersisted) = current.omi.custodyState
        else { return }
        packPhonePersistedLiveFrames(generation, at: now(), force: true)
        await waitForPersistence()
        guard session?.generation == generation,
            case .live(.phonePersisted) = session?.omi.custodyState
        else { return }
        emitOmiLiveBatch(generation, includePendingReassemblerFrame: false)
        publishPhonePersistedLiveFrontier(generation)
    }

    private func armOmiLiveIdleFlush(_ generation: UInt64, at: Date) {
        session?.omi.idleDeadline = at.addingTimeInterval(0.25)
        guard session?.omi.idleFlushTask == nil else { return }
        session?.omi.idleFlushTask = Task {
            while !Task.isCancelled {
                guard let wait = self.nextOmiLiveIdleWait(generation) else { return }
                do { try await clock.sleep(for: wait) } catch { return }
            }
        }
    }

    private func nextOmiLiveIdleWait(_ generation: UInt64) -> Duration? {
        guard let current = session, current.generation == generation,
            case .live(let mode) = current.omi.custodyState,
            let deadline = current.omi.idleDeadline
        else {
            session?.omi.idleFlushTask = nil
            return nil
        }
        let remaining = deadline.timeIntervalSince(now())
        if remaining > 0.005 {
            return .milliseconds(Int64((remaining * 1000).rounded(.up)))
        }
        session?.omi.idleDeadline = nil
        session?.omi.idleFlushTask = nil
        switch mode {
        case .custody:
            emitOmiLiveBatch(generation, includePendingReassemblerFrame: true)
        case .phonePersisted:
            packPhonePersistedLiveFrames(generation, at: now(), force: true)
            emitOmiLiveBatch(generation, includePendingReassemblerFrame: false)
        }
        return nil
    }

    private func emitOmiLiveBatch(_ generation: UInt64, includePendingReassemblerFrame: Bool) {
        guard session?.generation == generation else { return }
        if includePendingReassemblerFrame, let tail = session?.omi.audio.flush() {
            if session?.omi.batchStartMillis == nil {
                session?.omi.batchStartMillis = Int64(now().timeIntervalSince1970 * 1000)
            }
            session?.omi.frames.append(tail)
        }
        let count = session?.omi.frames.count ?? 0
        guard count > 0 else { return }
        emitOmiLiveChunk(generation, count: count)
    }

    private func emitOmiLiveChunk(_ generation: UInt64, count: Int) {
        guard var current = session, current.generation == generation, count > 0,
            current.omi.frames.count >= count
        else { return }
        let chunk = Array(current.omi.frames.prefix(count))
        current.omi.frames.removeFirst(count)
        let batchIndex = current.omi.batchIndex
        current.omi.batchIndex += 1
        let nowDate = now()
        let startMillis = current.omi.batchStartMillis ?? Int64(nowDate.timeIntervalSince1970 * 1000)
        if current.omi.frames.isEmpty {
            current.omi.batchStartMillis = nil
        } else {
            current.omi.batchStartMillis = startMillis + Int64(count) * DeviceKind.packetMillis
        }
        session = current

        onLiveAudioPage?(
            StoredAudioPage(
                pageIndex: batchIndex, deviceTimeMillis: startMillis, packets: chunk, receivedAt: nowDate))
    }

    func handleOmiButton(_ payload: Data) async {
        guard let current = session, current.kind == .omi,
            case .live(let mode) = current.omi.custodyState,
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
        switch mode {
        case .custody:
            await startCycle(current.generation)
        case .phonePersisted:
            await flushPhonePersistedLive(current.generation)
        }
        schedulePressFollowUp(current.generation)
    }
}
