import Foundation

/// Which pendant a source holds. A source id names its kind, so its pages are read the right way long after capture.
public enum DeviceKind: String, Sendable, Codable, CaseIterable {
    case limitless
    case omi

    /// One Opus packet (a Limitless chunk's, an Omi record's frame) plays this long: 16 kHz mono, 320 samples.
    public static let packetMillis: Int64 = 20
    /// Epoch milliseconds per whole-second Omi stamp.
    private static let millisPerClockSecond: UInt64 = 1_000

    /// The store's slot and the server's source id. The server needs nothing per kind: any id is a Pendant's.
    public var deviceID: String { traits.deviceID }

    /// Per-pendant source id for a paired Bluetooth peripheral (`<kind>-<uuid>`), or the legacy `deviceID` when nil.
    public func deviceID(for peripheral: UUID?) -> String { traits.deviceID(for: peripheral) }

    /// The kind whose slot `deviceID` is, by exact legacy match or `<kind>-<lowercase-uuid>`; `nil` for an id this
    /// build doesn't know. Its pages are kept as stored, never read as another kind's.
    public init?(deviceID: String) {
        if let kind = Self.allCases.first(where: { $0.deviceID == deviceID }) {
            self = kind
            return
        }
        for kind in Self.allCases {
            let prefix = "\(kind.deviceID)-"
            guard deviceID.hasPrefix(prefix) else { continue }
            let suffix = String(deviceID.dropFirst(prefix.count))
            if suffix == suffix.lowercased(), UUID(uuidString: suffix) != nil {
                self = kind
                return
            }
        }
        return nil
    }

    /// The service a scan finds it by: an Omi advertises its audio service.
    public var advertisedService: String { traits.advertisedService }

    /// How coarse a page's stamp is: to the millisecond (nil) on a Limitless, a whole second on an Omi.
    public var clockStepMillis: Int64? { traits.clockStepMillis }

    /// The one reading of a page's bytes as stored: a Limitless `StorageBufferMsg`, or an Omi ring record. Capture
    /// settles pages with it and the audio pipeline plays them with it.
    public func decodePage(_ payload: Data) throws(ProtocolError) -> DecodedPage {
        switch self {
        case .limitless:
            let buffer = try StorageBuffer(decoding: payload)
            let page = try FlashPage(decoding: buffer.flashPage ?? Data())
            // Each packet plays at its chunk's offset, a packet after the one before it in the same chunk.
            let packets = page.chunks.flatMap { chunk in
                (chunk.audio?.opusPackets ?? []).enumerated().map {
                    (
                        offsetMillis: (chunk.timeOffsetMillis ?? 0) + Int64($0.offset) * Self.packetMillis,
                        data: $0.element
                    )
                }
            }
            var didStopSession = false
            for chunk in page.chunks {
                if chunk.audio?.opusPackets.isEmpty == false || chunk.storage?.didStartSession == true {
                    didStopSession = false
                }
                if chunk.storage?.didStopSession == true {
                    didStopSession = true
                }
            }
            return DecodedPage(
                timestampMillis: page.timestampMillis, boot: buffer.run, uptimeMillis: page.bootUptimeMillis,
                packets: packets, encrypted: page.isEncrypted, clockStepMillis: clockStepMillis,
                didStopSession: didStopSession)
        case .omi:
            let record = try OmiRecord(decoding: payload)
            // Frames back to back from the record's stamp, a whole second. An uptime stamp is the Omi's clock while
            // unset: far below any plausible time, so it stores like any record and the timeline gives it no instant.
            return DecodedPage(
                timestampMillis: UInt64(record.clockSeconds) * Self.millisPerClockSecond, boot: 0, uptimeMillis: nil,
                packets: record.frames.enumerated().map {
                    (offsetMillis: Int64($0.offset) * Self.packetMillis, data: $0.element)
                },
                encrypted: false, clockStepMillis: clockStepMillis)
        }
    }
}

/// A page's bytes as the drain and the timeline need them.
public struct DecodedPage: Sendable {
    /// The device's clock when the page opened (Limitless) or was written (Omi); `nil` when it carries none.
    public var timestampMillis: UInt64?
    /// `StorageBufferMsg.run`: which boot wrote the page. 0 for an Omi.
    public var boot: UInt64
    public var uptimeMillis: UInt64?
    /// Opus packets in page order, each at its offset from `timestampMillis`.
    public var packets: [(offsetMillis: Int64, data: Data)]
    /// Audio another host encrypted.
    public var encrypted: Bool
    /// How coarse `timestampMillis` is; `nil`: to the millisecond.
    public var clockStepMillis: Int64?
    /// True when the page ends with the pendant's storage-session stop marker (`StorageStatus.didStopSession`).
    public var didStopSession: Bool = false
}
