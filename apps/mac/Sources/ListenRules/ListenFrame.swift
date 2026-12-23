import Foundation

/// What `life-listen` writes for Life's server (`host/processes/call-sound.ts`): a length (4 bytes, big-endian, of what
/// follows), a kind, its content.
public enum ListenFrame {
    public enum State: String, CaseIterable, Sendable {
        case listening
        /// A call, but no microphone opens: the computer's side at most is heard.
        case noMicrophone = "no-microphone"
        case notAllowed = "not-allowed"
        case waiting
    }

    private static let pageKind: UInt8 = 1
    private static let stateKind: UInt8 = 2

    /// A page: when it plays (8 bytes, big-endian, epoch ms), then its packets, each after its length (2 bytes, big-endian).
    public static func page(startMs: Int64, packets: [Data]) -> Data {
        frame(pageKind, bytes(UInt64(startMs)) + packets.reduce(Data()) { $0 + bytes(UInt16($1.count)) + $1 })
    }

    public static func state(_ state: State) -> Data { frame(stateKind, Data(state.rawValue.utf8)) }

    private static func frame(_ kind: UInt8, _ content: Data) -> Data {
        bytes(UInt32(content.count + 1)) + Data([kind]) + content
    }

    private static func bytes(_ value: some FixedWidthInteger) -> Data {
        withUnsafeBytes(of: value.bigEndian) { Data($0) }
    }
}

/// One capture's packets as pages of a second, each placed from the capture's start by the packets before it.
public struct CallPages: Sendable {
    public static let packetsPerPage = 50
    private static let packetMs: Int64 = 20

    private var startMs: Int64
    private var packets: [Data] = []

    public init(startMs: Int64) { self.startMs = startMs }

    /// Adds one packet; the page's frame once it is full.
    public mutating func add(_ packet: Data) -> Data? {
        packets.append(packet)
        return packets.count == Self.packetsPerPage ? finish() : nil
    }

    /// The frame of what is left, nil when nothing is.
    public mutating func finish() -> Data? {
        guard !packets.isEmpty else { return nil }
        let frame = ListenFrame.page(startMs: startMs, packets: packets)
        startMs += Int64(packets.count) * Self.packetMs
        packets = []
        return frame
    }
}
