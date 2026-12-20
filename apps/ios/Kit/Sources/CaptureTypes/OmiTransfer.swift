/// Local diagnostics for legacy Omi reads. Keep the last interruption through the next attempt.
public struct OmiTransfer: Equatable, Sendable {
    public enum Interruption: Equatable, Sendable {
        case idle, linkLost, unexpectedReply, storage, notSettled
        case device(UInt8)
    }

    public var reads = 0
    public var completed = 0
    public var interrupted = 0
    public var lastInterruption: Interruption?
    public var lastRejection: UInt8?

    public init() {
        // Every count starts at zero and nothing has been rejected yet.
    }

    public mutating func interrupt(_ reason: Interruption) {
        interrupted += 1
        lastInterruption = reason
    }
}
