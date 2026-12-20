import CaptureTypes
import Foundation
import PendantProtocol

/// One pendant family's wire format on one connection: the drain's commands become writes, notifications become the
/// drain's messages. So one `DrainCoordinator` drains both: the Limitless Pendant speaks protobuf fragments, an Omi
/// its ring commands (`docs/research/omi.md`).
protocol DeviceCodec: Sendable {
    /// The writes for `command` and the request id its reply will carry; `nil` when the device has no such command.
    mutating func encode(_ command: PendantCommand) -> (writes: [(WriteTarget, Data)], requestID: Int64)?
    /// The messages one notification completes; none while a message is still partial. Throws on a malformed one.
    mutating func decode(_ notification: Data) throws -> [PendantMessage]
    /// Whether the last `.acknowledge` frees only once the device answers it: a reply carrying its request id says
    /// whether it did, and the link must stay up until then.
    var awaitsAcknowledgeReply: Bool { get }
}

extension DeviceKind {
    func makeCodec() -> any DeviceCodec {
        switch self {
        case .limitless: LimitlessCodec()
        case .omi: OmiCodec()
        }
    }

    /// The Limitless Pendant records while a phone holds its link and pushes pages as they seal. An Omi before 3.0.24
    /// drops its audio while a phone is connected without streaming it live (3.0.21, `transport.c` `pusher`); 3.0.24
    /// keeps it (`transport.c`, live persist), but its records still come only by a drain, so the phone lets go once
    /// a drain settles and connects again for the next one.
    var holdsLink: Bool { traits.listening == .push }

    /// A Limitless page carries the Pendant's uptime, so a clock set anchors the pages after it (`ClockModel`). An Omi
    /// record carries a UTC second only: a set anchors nothing, so it isn't recorded.
    var anchorsClock: Bool { traits.anchorsClock }

    /// An Omi on firmware older than 3.0.24 has freed what it sent: when a record clashes at a re-used ring number (a
    /// cleared ring), the drain may carry on into a new flash life instead of dropping its queue and reading again, if
    /// its firmware frees on delivery (`DrainCoordinator.carriesDrainIntoNewLife`). Custody firmware and the Limitless
    /// Pendant keep every page until ACKed, so they start over.
    var carriesDrainIntoNewLife: Bool { traits.carriesDrainIntoNewLife }

    /// An Omi's ring restarts its numbers at 0 when cleared and never lowers them otherwise, so a write number at or
    /// below what the phone holds is a new ring. The Limitless Pendant's newest page is the one being written, so the
    /// same test could misfire; it relies on a clash instead.
    var restartsNumbersWhenCleared: Bool { traits.restartsNumbersWhenCleared }
}

struct LimitlessCodec: DeviceCodec {
    private var encoder = CommandEncoder()
    private var reassembler = Reassembler()
    let awaitsAcknowledgeReply = false

    mutating func encode(_ command: PendantCommand) -> (writes: [(WriteTarget, Data)], requestID: Int64)? {
        let (bytes, requestID) = encoder.encode(command)
        return ([(.control, bytes)], requestID)
    }

    mutating func decode(_ notification: Data) throws -> [PendantMessage] {
        guard let payload = try reassembler.accept(Fragment(decoding: notification)) else { return [] }
        return [try PendantMessage(decoding: payload)]
    }
}

/// The Omi's ring as the drain's vocabulary: INFO answers both the identity and the status query, READ is download
/// mode, ADVANCE (ADVANCE_ID on custody firmware) is the ACK, and each record rebuilt from the data notifications is a page at its ring number.
struct OmiCodec: DeviceCodec {
    private var nextRequestID: Int64 = 1
    /// The newest INFO request not answered yet. The firmware answers requests that come close together once, so an
    /// INFO answers the newest; an older one times out.
    private var asked: (requestID: Int64, identity: Bool)?
    private(set) var ring: OmiRingInfo?
    /// The ring id of the read under way: its records are the ones an ACK frees, whatever a later INFO says.
    private var readRingID: UInt64?
    /// ADVANCE_IDs not answered yet, oldest first: the firmware runs ring commands in order and ACKs each.
    private var advancesInFlight: [Int64] = []
    /// Outstanding `CUSTODY_ENABLE` request id; never overlaps with `advancesInFlight`.
    private var custodyEnableRequestID: Int64?
    private var records = OmiRecordStream()
    var omi3021ReadWindows = false
    private var infoWithoutRing = false
    private(set) var window: OmiWindow?
    private(set) var rejection: UInt8?
    private(set) var lastCustodyAck: (requestID: Int64, status: UInt8, grantedCaps: UInt8?)?
    private(set) var lastLiveMark: (ringID: UInt64, ringSeq: UInt64, liveIndex: UInt16)?

    /// Custody firmware (3.0.24) queues ADVANCE_ID and drops it on disconnect: only its ACK says it freed.
    var awaitsAcknowledgeReply: Bool { readRingID != nil }

    mutating func encodeCustodyEnable() -> (writes: [(WriteTarget, Data)], requestID: Int64) {
        let requestID = nextRequestID
        nextRequestID += 1
        custodyEnableRequestID = requestID
        return ([(.control, OmiCommand.custodyEnable().bytes)], requestID)
    }

    mutating func cancelCustodyEnable(_ requestID: Int64) {
        if custodyEnableRequestID == requestID { custodyEnableRequestID = nil }
    }

    /// Clears any in-flight 3.0.21 read window and half-assembled record bytes once a drain ends.
    mutating func resetWindow() {
        window = nil
        records = OmiRecordStream()
    }

    mutating func encode(_ command: PendantCommand) -> (writes: [(WriteTarget, Data)], requestID: Int64)? {
        let requestID = nextRequestID
        let write: (WriteTarget, Data)
        switch command {
        case .setCurrentTime(let millis): write = (.clock, OmiCommand.clock(unixMillis: millis))
        case .getDeviceInfo, .getDeviceStatus:
            asked = (requestID, command == .getDeviceInfo)
            write = (.control, OmiCommand.info.bytes)
        // From the ring's oldest record, by the last INFO: the drain asked for it just before.
        case .setDownloadMode(.download):
            readRingID = ring?.ringID
            if window != nil && !infoWithoutRing { return nil }
            if omi3021ReadWindows, infoWithoutRing, let ring {
                let start = window?.end ?? ring.read
                let limit = window?.limit ?? ring.write
                guard start < limit else { return nil }
                let next = OmiWindow(start: start, limit: limit)
                window = next
                write = (.control, OmiCommand.read(from: start, count: next.count).bytes)
            } else {
                write = (.control, OmiCommand.read(from: ring?.read ?? 0).bytes)
            }
        case .setDownloadMode: write = (.control, OmiCommand.stop.bytes)
        // Custody firmware frees only if the ring is still the one INFO named; a cleared ring refuses (status 11).
        case .acknowledge(let index):
            if readRingID != nil { advancesInFlight.append(requestID) }
            let advance = readRingID.map { OmiCommand.advanceID(ringID: $0, to: index + 1) } ?? .advance(to: index + 1)
            write = (.control, advance.bytes)
        case .setLEDBrightness(let level): write = (.light, Data([UInt8(min(level, 100))]))
        case .startRecording, .stopRecording: return nil
        }
        nextRequestID += 1
        return ([write], requestID)
    }

    mutating func decode(_ notification: Data) throws -> [PendantMessage] {
        let event = try OmiNotification(decoding: notification)
        rejection = nil
        lastCustodyAck = nil
        lastLiveMark = nil
        if case .ack(let status, _) = event, status != 0 { rejection = status }
        if window != nil, window?.accept(event) != true { return [] }
        switch event {
        case .info(let info):
            infoWithoutRing = notification.count == 31
            ring = info
            let ask = asked
            asked = nil
            let response = ask.map { CommandResponse(requestID: $0.requestID) }
            // Custody firmware names its ring: a new id is a new flash life. 3.0.21 says nothing stable about which
            // ring this is: the current flash life stands, and the drain starts a new one when the numbers don't match
            // what the phone holds.
            if ask?.identity == true {
                return [PendantMessage(response: response, content: .deviceInfo(DeviceInfo(omiRingID: info.ringID)))]
            }
            let storage = StorageState(
                oldestPage: info.read, newestPage: Int64(info.write) - 1, session: 0,
                freePages: UInt64(info.capacity) - min(info.write - info.read, UInt64(info.capacity)),
                totalPages: UInt64(info.capacity))
            return [PendantMessage(response: response, content: .deviceStatus(DeviceStatus(storage: storage)))]
        case .readBegin(let start, _):
            records.begin(at: start)
            return []
        case .data(let bytes):
            return records.append(bytes).map {
                PendantMessage(content: .storageBuffer(StorageBuffer(index: $0.seq, raw: $0.record)))
            }
        case .ack(let status, let grantedCaps):
            if let id = custodyEnableRequestID {
                custodyEnableRequestID = nil
                lastCustodyAck = (id, status, grantedCaps)
                return []
            }
            guard !advancesInFlight.isEmpty else { return [] }
            let failure = status == 0 ? nil : CommandResponse.Failure.otherCategory(UInt64(status), message: "ring ACK")
            let response = CommandResponse(requestID: advancesInFlight.removeFirst(), failure: failure)
            return [PendantMessage(response: response, content: .other)]
        case .liveMark(let ringID, let ringSeq, let liveIndex):
            lastLiveMark = (ringID, ringSeq, liveIndex)
            return []
        // The coordinator consumes the window outcome after decoding.
        case .done: return []
        }
    }
}
