import CaptureTypes
// Debug only, like `FakePendantTransport`: compiled out of Release builds.
#if DEBUG
    import Foundation
    import PendantProtocol

    /// A simulated Omi that speaks the ring protocol of firmware 3.0.21 or, with `custody`, 3.0.24 (`storage.c`):
    /// records split across notifications, a ring that overwrites its oldest records when full, links that drop
    /// mid-read, a clear that restarts the numbers, and either custody rule: free on delivery (3.0.21) or only on
    /// ADVANCE. Custody firmware also names its ring in INFO, a clear gives it a new id, and ADVANCE_ID checks it.
    public actor FakeOmiTransport: PendantTransport {
        nonisolated public let events: AsyncStream<TransportEvent>
        nonisolated public let id = UUID()
        private let continuation: AsyncStream<TransportEvent>.Continuation

        /// Records `read..<write`, by ring number.
        public private(set) var ring: [UInt64: Data] = [:]
        public private(set) var read: UInt64 = 0
        public private(set) var write: UInt64 = 0
        public private(set) var dropped: UInt64 = 0
        private let capacity: UInt64
        /// 3.0.21: a record the phone received is freed at once, stored or not.
        private let freesOnDelivery: Bool
        /// Firmware 3.0.24: only ADVANCE frees, INFO carries the ring's id.
        private let custody: Bool
        /// What the firmware revision read answers; `nil` never answers.
        private var firmwareRevision: String?
        private let notificationInterval: Duration
        private var modelNumber: String? = OmiFirmwareUpdate.cv1Model
        private var battery: Int?
        /// Its battery never answers (`withholdBattery`).
        private var withholdsBattery = false
        /// Its charging flag (`19B10013`), `nil` when absent/unreadable.
        private var charging: Bool?
        public private(set) var ringID = UInt64.random(in: 1...UInt64.max)
        /// Notification payload size, below a record's: records arrive split across notifications anywhere.
        private let chunk = 180

        private var connected = false
        private var isInRange = true
        /// When the last recorded record was written, seconds since 1970.
        private var recordedUntil: Double = 0
        private var streaming: Task<Void, Never>?
        private var dropLinkAfterRecords: Int?
        /// Custody firmware runs ring commands from a queue: when held, ADVANCE_ID waits until `releaseAdvances()`,
        /// and a disconnect before then drops it.
        private var holdsAdvances = false
        private var heldAdvances: [CheckedContinuation<Void, Never>] = []
        public var waitingAdvances: Int { heldAdvances.count }
        private var clearsBeforeNextAdvance = false
        private var holdReadAfterRecords: Int?
        private var storageReady = true
        /// Simulated `CUSTODY_ENABLE` behavior for tests: `nil` uses default (`0x0F` when `custody == true`).
        public enum CustodyEnableBehavior: Sendable {
            case grant(UInt8)
            case twoByteAck(status: UInt8)
            case reject(status: UInt8)
            case dropReply
        }
        private var custodyEnableBehavior: CustodyEnableBehavior?
        private var failLiveStreamingSubscribe = false
        public private(set) var liveStreamingEnabled = false
        public private(set) var liveStreamingSubscriptions = 0
        private var livePacketID: UInt16 = 0

        func setStorageReady(_ ready: Bool) {
            storageReady = ready
            if ready { reportStorage() }
        }

        private func reportStorage() {
            notify(
                .info(
                    OmiRingInfo(
                        read: read, write: write, capacity: UInt32(capacity), dropped: dropped,
                        custody: custody ? OmiCustody(caps: 0x0F, version: 1, ringID: ringID) : nil)))
        }

        private var readWaiter: CheckedContinuation<Void, Never>?

        /// Every ring command the phone wrote.
        public private(set) var commands: [OmiCommand] = []
        public private(set) var clockSets = 0
        /// Every dim ratio the phone wrote.
        public private(set) var lightLevels: [UInt8] = []
        public private(set) var connectionCount = 0
        /// Firmware before 3.0.9 has no dim ratio.
        public private(set) var hasLight = true
        public func setHasLight(_ has: Bool) { hasLight = has }

        public init(
            capacity: UInt64 = 10_000, freesOnDelivery: Bool = true, custody: Bool = false,
            notificationInterval: Duration = .zero, failLiveStreamingSubscribe: Bool = false
        ) {
            self.notificationInterval = notificationInterval
            self.capacity = capacity
            self.freesOnDelivery = freesOnDelivery && !custody
            self.custody = custody
            self.failLiveStreamingSubscribe = failLiveStreamingSubscribe
            firmwareRevision = custody ? "3.0.24" : "3.0.21"
            (events, continuation) = AsyncStream.makeStream()
        }

        // MARK: Scenario controls

        /// Records `count` records of five 20 ms frames each, 100 ms apart, stamped like the firmware: the second each
        /// was written. They end now, or follow the last ones if those would end later, so a record never shares its
        /// time with an older one. A full ring overwrites its oldest records and counts them dropped.
        public func record(_ count: Int, uptimeStamped: Bool = false) {
            let start = max(recordedUntil, Date().timeIntervalSince1970 - Double(count) * 0.1)
            recordedUntil = start + Double(count) * 0.1
            for offset in 0..<count {
                let stamp = UInt32(start + Double(offset + 1) * 0.1)
                let frames = (0..<5).map { _ in
                    Data([0xB8] + [UInt8](repeating: UInt8(truncatingIfNeeded: write &+ dropped), count: 79))
                }
                // Custody firmware with its clock unset since a reboot stamps seconds since boot, bit 31 set.
                let stamped = uptimeStamped ? 0x8000_0000 | UInt32(write + 1) : stamp
                ring[write] = OmiRecord.encode(timestampSeconds: stamped, frames: frames)
                write += 1
                if write - read > capacity {
                    ring[read] = nil
                    read += 1
                    dropped += 1
                }
            }
        }

        /// The revision and model the next connection reports, `nil` for none: an older firmware, or an update.
        public func reportFirmware(_ revision: String?, model: String? = OmiFirmwareUpdate.cv1Model) {
            firmwareRevision = revision
            modelNumber = model
        }

        /// Its battery, sent on each link from now on (`nil`: none).
        public func setBattery(_ percent: Int?) { battery = percent }

        /// Its charger flag (`19B10013`), sent on each link and battery read (`nil`: absent/unreadable; while connected
        /// changing to `nil` yields `.chargingStatus(nil)` like a failed or malformed refresh).
        public func setCharging(_ isCharging: Bool?) {
            let changed = isCharging != charging
            charging = isCharging
            if connected, changed { continuation.yield(.chargingStatus(isCharging)) }
        }

        /// Its battery level never answers a read, nor comes with a link.
        public func withholdBattery(_ withholds: Bool) { withholdsBattery = withholds }

        /// Out of reach: it is neither found nor connected until back.
        public func setInRange(_ inRange: Bool) { isInRange = inRange }

        /// It restarts, as after a firmware update: the link drops, and a pending connect finds it again.
        public func restart() { if connected { linkLost("restarted") } }

        /// Another app (the Omi app) read everything so far: on 3.0.21 that frees it.
        public func drainedByAnotherApp() { free(below: write) }

        /// Another app cleared the ring: its numbers restart at 0.
        public func clear() {
            ring = [:]
            (read, write, dropped) = (0, 0, 0)
            ringID = UInt64.random(in: 1...UInt64.max)
        }

        public func dropLink(afterSendingRecords count: Int?) { dropLinkAfterRecords = count }

        /// Stops notification delivery at a deterministic backpressure boundary until STOP ends this read.
        public func holdRead(afterRecords count: Int) { holdReadAfterRecords = count }

        public func holdAdvances() { holdsAdvances = true }

        public func releaseAdvances() {
            holdsAdvances = false
            let waiters: [CheckedContinuation<Void, Never>] = heldAdvances
            heldAdvances = []
            for waiter in waiters { waiter.resume() }
        }

        /// Another app clears the ring just before the next ADVANCE_ID runs, so it names a ring that is gone.
        public func clearBeforeNextAdvance() { clearsBeforeNextAdvance = true }

        public func setCustodyEnableBehavior(_ behavior: CustodyEnableBehavior?) { custodyEnableBehavior = behavior }

        public func setFailLiveStreamingSubscribe(_ fail: Bool) { failLiveStreamingSubscribe = fail }

        public func sendLiveMark(ringID: UInt64? = nil, ringSeq: UInt64? = nil, liveIndex: UInt16 = 0) {
            notify(.liveMark(ringID: ringID ?? self.ringID, ringSeq: ringSeq ?? write, liveIndex: liveIndex))
        }

        public func sendLiveAudioPacket(_ packet: Data) {
            guard connected, liveStreamingEnabled else { return }
            continuation.yield(.omiLiveAudio(packet))
        }

        public func sendLiveAudioFrame(_ opusFrame: Data) {
            guard connected, liveStreamingEnabled else { return }
            let id = livePacketID
            livePacketID &+= 1
            var packet = Data([UInt8(id & 0xFF), UInt8(id >> 8), 0])
            packet.append(opusFrame)
            continuation.yield(.omiLiveAudio(packet))
        }

        public func sendButton(_ payload: Data) {
            guard connected, liveStreamingEnabled else { return }
            continuation.yield(.omiButton(payload))
        }

        public func sendSingleTap() {
            var data = Data(count: 8)
            data[0] = 1
            sendButton(data)
        }

        public func sendRawNotification(_ notification: OmiNotification) { notify(notification) }

        /// Scans asked of it so far.
        public private(set) var scans = 0

        // MARK: PendantTransport

        public func start() { continuation.yield(.availability(.poweredOn)) }

        public func scan(for kind: DeviceKind?) {
            scans += 1
            if !connected, isInRange, kind != .limitless {
                continuation.yield(.discovered([DiscoveredPendant(id: id, name: "Omi")]))
            }
        }

        public func stopScan() { /* no-op */  }

        public func connect(_ peripheral: UUID) {
            guard peripheral == id, !connected, isInRange else { return }
            linkUp()
        }

        public func disconnect() {
            guard connected else { return }
            endRead()
            connected = false
            liveStreamingEnabled = false
            continuation.yield(.disconnected(id, .cancelled))
        }

        public func setOmiLiveStreaming(_ enabled: Bool) {
            guard connected else {
                liveStreamingEnabled = false
                if enabled { continuation.yield(.omiLiveStreamingChanged(false)) }
                return
            }
            if enabled {
                liveStreamingSubscriptions += 1
                if failLiveStreamingSubscribe {
                    liveStreamingEnabled = false
                    continuation.yield(.omiLiveStreamingChanged(false))
                } else {
                    liveStreamingEnabled = true
                    continuation.yield(.omiLiveStreamingChanged(true))
                }
            } else {
                liveStreamingEnabled = false
                continuation.yield(.omiLiveStreamingChanged(false))
            }
        }

        public func readBattery() {
            if connected, !withholdsBattery { continuation.yield(.batteryLevel(battery ?? 64)) }
            if connected, let charging { continuation.yield(.chargingStatus(charging)) }
        }

        public func write(_ bytes: Data, to target: WriteTarget) async throws(TransportError) {
            guard connected else { throw .notReady }
            if target == .clock {
                guard bytes.count == 4 else { throw .writeFailed("clock") }
                clockSets += 1
                return
            }
            if target == .light {
                guard hasLight else { throw .notReady }
                guard bytes.count == 1 else { throw .writeFailed("dim ratio") }
                lightLevels.append(bytes[0])
                return
            }
            guard let command = try? OmiCommand(decoding: bytes) else { throw .writeFailed("undecodable command") }
            commands.append(command)
            switch command {
            case .info:
                if storageReady { reportStorage() }
            case .read(let start, let count):
                guard start >= read, start <= write else { notify(.ack(status: 10)); return }
                streaming?.cancel()
                streaming = Task { await stream(from: start, count: count) }
            case .advance(let to):
                guard to >= read, to <= write else { notify(.ack(status: 10)); return }
                free(below: to)
                notify(.ack(status: 0))
            case .advanceID(let id, let to):
                guard custody else { notify(.ack(status: 6)); return }
                let connection = connectionCount
                guard holdsAdvances else { advance(ringID: id, to: to, on: connection); return }
                Task {
                    await withCheckedContinuation { heldAdvances.append($0) }
                    advance(ringID: id, to: to, on: connection)
                }
            case .custodyEnable(let version, let caps):
                guard custody, version == OmiCustody.contractVersion else { notify(.ack(status: 6)); return }
                switch custodyEnableBehavior {
                case nil:
                    notify(.ack(status: 0, grantedCaps: caps & OmiCustody.supportedMask))
                case .grant(let granted):
                    notify(.ack(status: 0, grantedCaps: granted))
                case .twoByteAck(let status):
                    notify(.ack(status: status, grantedCaps: nil))
                case .reject(let status):
                    notify(.ack(status: status, grantedCaps: nil))
                case .dropReply:
                    break
                }
            case .stop:
                endRead()
            }
        }

        // MARK: Firmware

        private func stream(from start: UInt64, count: UInt32?) async {
            let end = count.map { min(write, start + UInt64($0)) } ?? write
            notify(.readBegin(start: start, count: UInt32(end - start)))
            var bytes = Data()
            for seq in start..<end { bytes.append(ring[seq] ?? Data(count: OmiRecord.size)) }
            var sent = 0
            while sent < bytes.count {
                guard !Task.isCancelled, connected else { return }
                let next = min(sent + chunk, bytes.count)
                notify(.data(Data(bytes[sent..<next])))
                sent = next
                let delivered = start + UInt64(sent / OmiRecord.size)
                if freesOnDelivery { free(below: delivered) }
                if let limit = dropLinkAfterRecords, delivered - start >= limit {
                    dropLinkAfterRecords = nil
                    linkLost("dropped mid-read")
                    return
                }
                if let limit = holdReadAfterRecords, delivered - start >= limit {
                    await withCheckedContinuation { readWaiter = $0 }
                    guard !Task.isCancelled else { return }
                }
                if notificationInterval > .zero { try? await Task.sleep(for: notificationInterval) }
                await Task.yield()
            }
            notify(.done(status: 0, next: end))
        }

        /// A queued ADVANCE_ID runs only on the connection that sent it.
        private func advance(ringID id: UInt64, to: UInt64, on connection: Int) {
            guard connected, connection == connectionCount else { return }
            if clearsBeforeNextAdvance {
                clearsBeforeNextAdvance = false
                clear()
            }
            guard id == ringID else { notify(.ack(status: 11)); return }
            // Idempotent (caps 0x04): a sequence already freed is a success that frees nothing.
            guard to <= write else { notify(.ack(status: 10)); return }
            free(below: to)
            notify(.ack(status: 0))
        }

        private func free(below seq: UInt64) {
            guard seq > read else { return }
            for freed in read..<seq { ring[freed] = nil }
            read = seq
        }

        private func endRead() {
            streaming?.cancel()
            streaming = nil
            holdReadAfterRecords = nil
            readWaiter?.resume()
            readWaiter = nil
            let waiters: [CheckedContinuation<Void, Never>] = heldAdvances
            heldAdvances = []
            for waiter in waiters { waiter.resume() }
        }

        private func notify(_ notification: OmiNotification) {
            if connected { continuation.yield(.notification(notification.encoded)) }
        }

        private func linkUp() {
            connected = true
            connectionCount += 1
            continuation.yield(.linkUp(id))
            if let firmwareRevision { continuation.yield(.firmwareRevision(firmwareRevision)) }
            if let modelNumber { continuation.yield(.modelNumber(modelNumber)) }
            if let battery, !withholdsBattery { continuation.yield(.batteryLevel(battery)) }
            if let charging { continuation.yield(.chargingStatus(charging)) }
            continuation.yield(.ready(id, .omi))
        }

        private func linkLost(_ reason: String) {
            endRead()
            connected = false
            liveStreamingEnabled = false
            continuation.yield(.disconnected(id, .linkLost(reason)))
        }
    }
#endif
