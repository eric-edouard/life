import Foundation

/// The Omi pendant's offline ring (firmware 3.0.20 and later, BasedHardware/omi `storage.c`, `ring_protocol.dart`).
/// See `docs/research/omi.md`. Codec only: no I/O.
public enum OmiGATT {
    /// Advertised: how a scan finds an Omi. Its live audio is subscribed to only on custody firmware (`>= 3.0.24`)
    /// after `CUSTODY_ENABLE` ACK grants `OMI_CAP_LIVE_PERSIST` (`0x02`).
    public static let audioService = "19B10000-E8F2-537E-4F6C-D104768A1214"
    public static let audioData = "19B10001-E8F2-537E-4F6C-D104768A1214"
    public static let buttonService = "23BA7924-0000-1000-7450-346EAC492E92"
    public static let buttonData = "23BA7925-0000-1000-7450-346EAC492E92"
    public static let storageService = "30295780-4301-EABD-2904-2849ADFEAE43"
    /// Ring commands are written here, and every ring notification (ACK, INFO, DATA, DONE, READ_BEGIN) comes on it.
    public static let storageControl = "30295781-4301-EABD-2904-2849ADFEAE43"
    public static let timeService = "19B10030-E8F2-537E-4F6C-D104768A1214"
    /// Write epoch seconds, a little-endian UInt32. The ring writes nothing until the clock is set.
    public static let timeWrite = "19B10031-E8F2-537E-4F6C-D104768A1214"
    /// The light's dim ratio (`transport.c` `settings_dim_ratio_*`, since 3.0.9): one byte, 0 to 100 (more is taken as
    /// 100), kept on the device; 0 leaves the recording light dark (`led.c`). Checked at `Omi_CV1_v3.0.26`.
    public static let settingsService = "19B10010-E8F2-537E-4F6C-D104768A1214"
    public static let dimRatio = "19B10011-E8F2-537E-4F6C-D104768A1214"
    /// Charging status (`transport.c` `settings_charging_status_*`): read/notify, one byte (1 = charging, 0 = not
    /// charging). Checked at `Omi_CV1_v3.0.21` and `Omi_CV1_v3.0.26`.
    public static let chargingStatus = "19B10013-E8F2-537E-4F6C-D104768A1214"
    public static let deviceInfoService = "180A"
    public static let firmwareRevision = "2A26"
    /// Device Information's model number: which Omi hardware it is (`OmiFirmwareUpdate`).
    public static let modelNumber = "2A24"

    /// Decodes `chargingStatus` (19B10013): `true` for 1, `false` for 0, `nil` for empty, multi-byte or unknown values.
    public static func parseChargingStatus(_ data: Data) -> Bool? {
        guard data.count == 1, let byte = data.first else { return nil }
        switch byte {
        case 0: return false
        case 1: return true
        default: return nil
        }
    }
}

/// Ring commands, written with response to `OmiGATT.storageControl`. CLEAR (0x13) is deliberately not representable.
public enum OmiCommand: Equatable, Sendable {
    case info
    /// Streams up to `count` records. Omitting it requests everything through the write number.
    case read(from: UInt64, count: UInt32? = nil)
    /// Frees every record below `seq`. Destructive.
    case advance(to: UInt64)
    /// Frees every record below `seq` only if the ring is still `ringID`; else ACK status 11 and nothing is freed
    /// (custody firmware, 3.0.24).
    case advanceID(ringID: UInt64, to: UInt64)
    /// Enables custody live-persist (`0x14`): `[0x14, version, caps]`. Must be ACKed with `0x02` granted before
    /// subscribing to `OmiGATT.audioData`.
    case custodyEnable(version: UInt8 = OmiCustody.contractVersion, caps: UInt8 = OmiCustody.supportedMask)
    case stop

    public var bytes: Data {
        switch self {
        case .info: Data([0x10])
        case .read(let seq, let count):
            Data([0x11]) + Self.bigEndian(seq)
                + (count.map { n in withUnsafeBytes(of: n.bigEndian) { Data($0) } } ?? Data())
        case .advance(let seq): Data([0x12]) + Self.bigEndian(seq)
        case .advanceID(let ringID, let seq): Data([0x15]) + Self.bigEndian(ringID) + Self.bigEndian(seq)
        case .custodyEnable(let version, let caps): Data([0x14, version, caps])
        case .stop: Data([0x03])
        }
    }

    /// The clock write: epoch seconds, little-endian, to `OmiGATT.timeWrite`.
    public static func clock(unixMillis: UInt64) -> Data {
        withUnsafeBytes(of: UInt32(clamping: unixMillis / 1000).littleEndian) { Data($0) }
    }

    /// Decodes a written command. Used by the simulated Omi.
    public init(decoding data: Data) throws(ProtocolError) {
        let bytes = [UInt8](data)
        switch (bytes.first, bytes.count) {
        case (0x10, 1): self = .info
        case (0x11, 9): self = .read(from: Self.uint64(bytes, at: 1))
        case (0x11, 13):
            self = .read(from: Self.uint64(bytes, at: 1), count: bytes[9...12].reduce(0) { $0 << 8 | UInt32($1) })
        case (0x12, 9): self = .advance(to: Self.uint64(bytes, at: 1))
        case (0x14, 3): self = .custodyEnable(version: bytes[1], caps: bytes[2])
        case (0x15, 17): self = .advanceID(ringID: Self.uint64(bytes, at: 1), to: Self.uint64(bytes, at: 9))
        case (0x03, 1): self = .stop
        default: throw .unknownCommand
        }
    }

    static func bigEndian(_ value: UInt64) -> Data { withUnsafeBytes(of: value.bigEndian) { Data($0) } }

    static func uint64(_ bytes: [UInt8], at offset: Int) -> UInt64 {
        bytes[offset..<offset + 8].reduce(0) { $0 << 8 | UInt64($1) }
    }
}

/// The ring's numbers: records `read..<write` are held, the oldest first.
public struct OmiRingInfo: Equatable, Sendable {
    public var read: UInt64
    public var write: UInt64
    public var capacity: UInt32
    /// Records the ring overwrote when full, since it was last cleared.
    public var dropped: UInt64
    /// What custody firmware (3.0.24) adds to INFO; `nil` on older firmware, whose INFO is 31 bytes.
    public var custody: OmiCustody?

    public init(read: UInt64, write: UInt64, capacity: UInt32, dropped: UInt64 = 0, custody: OmiCustody? = nil) {
        self.read = read
        self.write = write
        self.capacity = capacity
        self.dropped = dropped
        self.custody = custody
    }

    /// The ring's id when the firmware vouches for it: ADVANCE_ID checks it, and a new one is a new flash life.
    public var ringID: UInt64? {
        guard let custody, custody.caps & OmiCustody.ringIDCap != 0 else { return nil }
        return custody.ringID
    }
}

/// INFO's custody tail (`custody.h`): capability bits, the contract version, and a random id the ring takes anew
/// whenever it is cleared.
public struct OmiCustody: Equatable, Sendable {
    /// `OMI_CAP_LIVE_PERSIST`: live audio is also written to the offline ring while streaming.
    public static let livePersistCap: UInt8 = 0x02
    /// `OMI_CAP_RING_ID`: `ringID` is real and ADVANCE_ID checks it.
    public static let ringIDCap: UInt8 = 0x08
    /// `OMI_CAP_SUPPORTED_MASK` for contract version 1.
    public static let supportedMask: UInt8 = 0x0F
    public static let contractVersion: UInt8 = 1
    public var caps: UInt8
    public var version: UInt8
    public var ringID: UInt64

    public init(caps: UInt8, version: UInt8, ringID: UInt64) {
        self.caps = caps
        self.version = version
        self.ringID = ringID
    }

    public var supportsLivePersist: Bool { caps & Self.livePersistCap != 0 }
}

/// One notification on `OmiGATT.storageControl`: an opcode byte, then its payload, numbers big-endian.
/// Legacy INFO and custody extension byte layout from docs/research/omi.md.
private enum OmiInfoLayout {
    static let capacity = 17..<21
    static let custodySize = 41
}

public enum OmiNotification: Equatable, Sendable {
    /// `grantedCaps` is present only on an exact 3-byte `CUSTODY_ENABLE` ACK (`[0x01, status, grantedCaps]`).
    case ack(status: UInt8, grantedCaps: UInt8? = nil)
    case info(OmiRingInfo)
    /// Record bytes, not aligned to records.
    case data(Data)
    case done(status: UInt8, next: UInt64)
    /// A read begins at `start`: the next data byte is that record's first.
    case readBegin(start: UInt64, count: UInt32)
    /// Live batch committed to the SD ring (`0x06`, 19 bytes: `ring_id`, `ring_seq`, `live_index`).
    case liveMark(ringID: UInt64, ringSeq: UInt64, liveIndex: UInt16)

    public init(decoding data: Data) throws(ProtocolError) {
        let bytes = [UInt8](data)
        switch (bytes.first ?? 0, bytes.count) {
        case (0x01, 2...): self = .ack(status: bytes[1], grantedCaps: bytes.count == 3 ? bytes[2] : nil)
        case (0x02, 31...):
            self = .info(
                OmiRingInfo(
                    read: OmiCommand.uint64(bytes, at: 1), write: OmiCommand.uint64(bytes, at: 9),
                    capacity: bytes[OmiInfoLayout.capacity].reduce(0) { $0 << 8 | UInt32($1) },
                    dropped: OmiCommand.uint64(bytes, at: 21),
                    custody: bytes.count >= OmiInfoLayout.custodySize
                        ? OmiCustody(caps: bytes[31], version: bytes[32], ringID: OmiCommand.uint64(bytes, at: 33))
                        : nil))
        case (0x03, _): self = .data(Data(bytes.dropFirst()))
        case (0x04, 10...): self = .done(status: bytes[1], next: OmiCommand.uint64(bytes, at: 2))
        case (0x05, 13...):
            self = .readBegin(
                start: OmiCommand.uint64(bytes, at: 1), count: bytes[9..<13].reduce(0) { $0 << 8 | UInt32($1) })
        case (0x06, 19):
            let liveIndex = (UInt16(bytes[17]) << 8) | UInt16(bytes[18])
            self = .liveMark(
                ringID: OmiCommand.uint64(bytes, at: 1), ringSeq: OmiCommand.uint64(bytes, at: 9), liveIndex: liveIndex)
        case (0...0x06, _): throw .truncated
        default: throw .unknownCommand
        }
    }

    public var encoded: Data {
        switch self {
        case .ack(let status, let grantedCaps):
            grantedCaps.map { Data([0x01, status, $0]) } ?? Data([0x01, status])
        case .info(let info):
            Data([0x02]) + OmiCommand.bigEndian(info.read) + OmiCommand.bigEndian(info.write)
                + withUnsafeBytes(of: info.capacity.bigEndian) { Data($0) } + OmiCommand.bigEndian(info.dropped)
                + withUnsafeBytes(of: UInt16(OmiRecord.size).bigEndian) { Data($0) }
                + (info.custody.map { Data([$0.caps, $0.version]) + OmiCommand.bigEndian($0.ringID) } ?? Data())
        case .data(let bytes): Data([0x03]) + bytes
        case .done(let status, let next): Data([0x04, status]) + OmiCommand.bigEndian(next)
        case .readBegin(let start, let count):
            Data([0x05]) + OmiCommand.bigEndian(start) + withUnsafeBytes(of: count.bigEndian) { Data($0) }
        case .liveMark(let ringID, let ringSeq, let liveIndex):
            Data([0x06]) + OmiCommand.bigEndian(ringID) + OmiCommand.bigEndian(ringSeq)
                + withUnsafeBytes(of: liveIndex.bigEndian) { Data($0) }
        }
    }
}

/// One ring record: a 4-byte big-endian UTC second, then 440 bytes of Opus frames packed as `[length][frame]…`.
/// The stamp is when the firmware wrote the record, after its frames: about 100 ms of audio at 32 kbps.
public struct OmiRecord: Equatable, Sendable {
    public static let size = stampSize + payloadSize
    /// The big-endian UTC second the record opens with.
    static let stampSize = 4
    static let payloadSize = 440
    /// A frame's length is one byte.
    static let maxFrameSize = 255
    /// Bit 31 marks seconds since boot, not UTC (draft custody firmware, with the clock unset).
    static let uptimeFlag: UInt32 = 0x8000_0000

    /// Epoch seconds; `nil` when the record carries uptime, not UTC.
    public var timestampSeconds: UInt32?
    /// The stamp without its flag: epoch seconds, or seconds since boot when the clock was unset (3.0.24 after a
    /// reboot). A valid record either way.
    public var clockSeconds: UInt32
    /// 20 ms Opus frames, in order.
    public var frames: [Data]

    public init(decoding data: Data) throws(ProtocolError) {
        guard data.count == Self.size else { throw .truncated }
        let bytes = [UInt8](data)
        let stamp = bytes[0..<Self.stampSize].reduce(0) { $0 << 8 | UInt32($1) }
        timestampSeconds = stamp & Self.uptimeFlag == 0 ? stamp : nil
        clockSeconds = stamp & ~Self.uptimeFlag
        // A zero byte is padding. The firmware may end a record with a length whose frame went to the next record;
        // whatever follows it is stale (`ring_protocol.dart` `parseAudioPayload`).
        var frames: [Data] = []
        var offset = Self.stampSize
        while offset < bytes.count - 1 {
            let length = Int(bytes[offset])
            if length == 0 {
                offset += 1
                continue
            }
            guard offset + 1 + length < bytes.count else { break }
            frames.append(Data(bytes[offset + 1...offset + length]))
            offset += length + 1
        }
        self.frames = frames
    }

    /// Packs `frames` the firmware's way. Used by the simulated Omi; frames that don't fit are dropped.
    public static func encode(timestampSeconds: UInt32, frames: [Data]) -> Data {
        var payload = Data()
        for frame in frames where frame.count <= maxFrameSize && payload.count + frame.count + 1 < payloadSize {
            payload.append(UInt8(frame.count))
            payload.append(frame)
        }
        payload.append(Data(count: payloadSize - payload.count))
        return withUnsafeBytes(of: timestampSeconds.bigEndian) { Data($0) } + payload
    }

    /// Losslessly packs `frames` into one or more 444-byte records by exact byte budget (`1 + frame.count`, preserving
    /// the trailing zero terminator at `payloadSize - 1`). Empty or oversized (`> maxFrameSize`) frames are rejected
    /// explicitly rather than silently dropped.
    public static func pack(timestampSeconds: UInt32, frames: [Data]) -> (records: [Data], rejected: Int) {
        let limit = payloadSize - 1
        var records: [Data] = []
        var payload = Data()
        var rejected = 0
        func emit() {
            guard !payload.isEmpty else { return }
            payload.append(Data(count: payloadSize - payload.count))
            records.append(withUnsafeBytes(of: timestampSeconds.bigEndian) { Data($0) } + payload)
            payload = Data()
        }
        for frame in frames {
            guard !frame.isEmpty, frame.count <= maxFrameSize, 1 + frame.count <= limit else {
                rejected += 1
                continue
            }
            if payload.count + 1 + frame.count > limit { emit() }
            payload.append(UInt8(frame.count))
            payload.append(frame)
        }
        emit()
        return (records, rejected)
    }
}

/// Rebuilds whole records from data notifications that split them anywhere. One per read: `begin` at its start.
public struct OmiRecordStream: Sendable {
    private var buffer = Data()
    /// The ring number of the record the buffer starts with; `nil` before a read began.
    private var next: UInt64?

    public init() { /* defaults */  }

    public mutating func begin(at start: UInt64) {
        buffer = Data()
        next = start
    }

    /// The records `bytes` completes, each with its ring number. Bytes before a read began are dropped.
    public mutating func append(_ bytes: Data) -> [(seq: UInt64, record: Data)] {
        guard var seq = next else { return [] }
        buffer.append(bytes)
        var records: [(seq: UInt64, record: Data)] = []
        while buffer.count >= OmiRecord.size {
            records.append((seq, Data(buffer.prefix(OmiRecord.size))))
            buffer = Data(buffer.dropFirst(OmiRecord.size))
            seq += 1
        }
        next = seq
        return records
    }
}

/// What the Omi's firmware does with a record the phone received, by its version (Device Information, 0x2A26).
public enum OmiFirmware {
    /// The first release where only the app's ADVANCE frees ring records ("ring custody", BasedHardware/omi#20450,
    /// released as `Omi_CV1_v3.0.24` on 9 Nov 2026; 3.0.21 frees on delivery). Older firmware gets the
    /// frees-on-delivery warning, and Life's own update where it is offered (`docs/voice/research/omi.md`).
    public static let custodyFixedIn = [3, 0, 24]
    /// The first release that frees a record as soon as Bluetooth delivers it (`sync_checkpoint_advance`, new between
    /// `Omi_CV1_v3.0.20` and 3.0.21): 3.0.20 frees only on ADVANCE.
    public static let freesOnDeliveryFrom = [3, 0, 21]
    /// Life's floor: the oldest firmware with the ring protocol (INFO 0x10, READ 0x11, ADVANCE 0x12; `storage.c` at
    /// `Omi_CV1_v3.0.20`). An older Omi (3.0.19 on a pilot's, 19 Dec 2026) connects and never answers, so Life never
    /// drains it (`DrainCoordinator`'s firmware gate).
    public static let oldestSpoken = [3, 0, 20]

    /// Whether Life must not drain an Omi on `revision`: older than `oldestSpoken`, or unknown (fails closed).
    public static func isTooOld(_ revision: String?) -> Bool {
        guard let version = revision.flatMap(version) else { return true }
        return precedes(version, oldestSpoken)
    }

    /// Whether `revision` is custody firmware (`>= 3.0.24`), supporting `CUSTODY_ENABLE` and `LIVE_MARK`.
    public static func supportsCustody(_ revision: String?) -> Bool {
        guard let version = revision.flatMap(version) else { return false }
        return !precedes(version, custodyFixedIn)
    }

    /// Whether `revision` frees a record as soon as Bluetooth delivers it, before the phone has stored it: 3.0.21 to
    /// 3.0.23. An unknown revision is assumed to.
    public static func freesOnDelivery(_ revision: String?) -> Bool {
        guard let version = revision.flatMap(version) else { return true }
        return !precedes(version, freesOnDeliveryFrom) && precedes(version, custodyFixedIn)
    }

    public static func is3021Firmware(_ revision: String?) -> Bool {
        revision.flatMap(version) == [3, 0, 21]
    }

    /// Whether `version` is older than `other`; 3.1 is 3.1.0, both padded to one length before comparing.
    static func precedes(_ version: [Int], _ other: [Int]) -> Bool {
        let length = max(version.count, other.count)
        func padded(_ parts: [Int]) -> [Int] { parts + Array(repeating: 0, count: length - parts.count) }
        return padded(version).lexicographicallyPrecedes(padded(other))
    }

    /// "3.0.21", "v3.0.21" or "3.0.21-beta" as [3, 0, 21].
    static func version(_ revision: String) -> [Int]? {
        let parts = revision.drop { !$0.isNumber }.prefix { $0.isNumber || $0 == "." }.split(separator: ".")
        let numbers = parts.compactMap { Int($0) }
        return numbers.isEmpty || numbers.count != parts.count ? nil : numbers
    }
}

/// Reassembles live Opus frames from `OmiGATT.audioData` (`transport.c`: `[packet_id u16 LE, frag_idx u8, payload...]`).
public struct OmiLiveAudioReassembler: Sendable {
    private var expectedPacketID: UInt16?
    private var expectedFragmentIndex: UInt8 = 0
    private var currentFrame = Data()

    public init() { /* defaults */  }

    public mutating func accept(_ packet: Data) -> (frames: [Data], droppedGap: Bool) {
        guard packet.count > 3 else { return ([], false) }
        let bytes = [UInt8](packet)
        let packetID = UInt16(bytes[0]) | (UInt16(bytes[1]) << 8)
        let fragmentIndex = bytes[2]
        let payload = Data(bytes[3...])

        var frames: [Data] = []
        var droppedGap = false

        if let expected = expectedPacketID, packetID != expected {
            droppedGap = true
            currentFrame = Data()
            expectedFragmentIndex = 0
        }
        expectedPacketID = packetID &+ 1

        if fragmentIndex == 0 {
            if !currentFrame.isEmpty { frames.append(currentFrame) }
            currentFrame = payload
            expectedFragmentIndex = 1
        } else if fragmentIndex == expectedFragmentIndex, !currentFrame.isEmpty {
            currentFrame.append(payload)
            expectedFragmentIndex &+= 1
        } else {
            droppedGap = true
            currentFrame = Data()
            expectedFragmentIndex = 0
        }
        return (frames, droppedGap)
    }

    public mutating func flush() -> Data? {
        guard !currentFrame.isEmpty else { return nil }
        let frame = currentFrame
        currentFrame = Data()
        expectedFragmentIndex = 0
        return frame
    }
}

/// Omi button notification (`23BA7925`, `button.c`: two little-endian `UInt32`s, first == 1 for `SINGLE_TAP`).
public enum OmiButtonEvent: Sendable {
    public static let singleTapCode: UInt32 = 1

    public static func isSingleTap(_ data: Data) -> Bool {
        guard data.count == 8 else { return false }
        let bytes = [UInt8](data)
        let code = UInt32(bytes[0]) | (UInt32(bytes[1]) << 8) | (UInt32(bytes[2]) << 16) | (UInt32(bytes[3]) << 24)
        return code == singleTapCode
    }
}
