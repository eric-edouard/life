import CaptureTypes
import PendantProtocol

/// CV1 3.0.21 frees Bluetooth deliveries even before the phone saves them. Use Omi's first legacy window size,
/// below the queue's high water mark. Never reclaim, infer a missing sequence, or use a refreshed INFO as a cursor.
struct OmiWindow: Sendable {
    let start: UInt64
    let limit: UInt64
    var count: UInt32 { UInt32(min(36, limit - start)) }
    var end: UInt64 { start + UInt64(count) }
    private var receivedBytes: Int?
    private var receivedShortBegin = false
    enum Outcome: Equatable { case complete, failed(OmiTransfer.Interruption) }
    private(set) var outcome: Outcome?

    init(start: UInt64, limit: UInt64) {
        self.start = start
        self.limit = limit
    }

    mutating func accept(_ event: OmiNotification) -> Bool {
        switch event {
        case .info, .ack: return true
        case .readBegin(let seq, let length)
        where outcome == nil && receivedBytes == nil && seq == start && length > 0 && length <= count:
            // Keep a short read's bytes too. A short BEGIN can never authorize the next window.
            receivedShortBegin = length != count
            receivedBytes = 0
            return true
        case .data(let data):
            if let bytes = receivedBytes, outcome == nil, bytes + data.count <= Int(count) * OmiRecord.size {
                receivedBytes = bytes + data.count
                return true
            }
        case .done(let status, let next):
            if status != 0 { outcome = .failed(.device(status)); return false }
            if !receivedShortBegin, outcome == nil, next == end, receivedBytes == Int(count) * OmiRecord.size {
                outcome = .complete
                return true
            }
        default: break
        }
        outcome = .failed(.unexpectedReply)
        return false
    }
}

extension DrainCoordinator {
    var omiWindow: OmiWindow? { (session?.codec as? OmiCodec)?.window }

    /// Called by whichever arrives last, DONE or the last durable write. Claim the window before awaiting.
    func settleWindow(_ generation: UInt64, _ id: UInt64) async {
        guard let window = omiWindow, let outcome = window.outcome,
            let drain = updateDrain(generation, id, { $0 }), !drain.isPersisting, !drain.downloadFinished,
            !drain.finishing
        else { return }
        session?.drain?.downloadFinished = true
        guard outcome == .complete, drain.settledThrough == window.end - 1 else {
            if case .failed(let reason) = outcome {
                status.omiTransfer.interrupt(reason)
            } else {
                status.omiTransfer.interrupt(.notSettled)
            }
            session?.drain?.windowFailed = true
            await finish(generation, id)
            return
        }
        status.omiTransfer.completed += 1
        guard window.end < window.limit else { await finish(generation, id); return }
        await acknowledge(generation, id)
        guard updateDrain(generation, id, { $0.downloadFinished = false }) != nil else { return }
        status.sync = .downloading(drain.progress)
        await send(.setDownloadMode(.download), generation)
    }
}
