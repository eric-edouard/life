import Foundation
import PendantProtocol
import SourceStore

/// A drain's own state, apart from the coordinator that runs it.
extension DrainCoordinator {
    enum Settled {
        /// `stored` is set when the page was new (not a verified re-send).
        case kept(UInt64, stored: (audioSeconds: Double, bytes: Int)?)
        case gap(UInt64, GapReason)
        case conflict(UInt64)
        /// Kept on the Pendant until the owner accepts it as a gap (`HeldReason`).
        case held(UInt64, HeldReason)
        /// The Pendant re-used this index with another device time: its flash restarted.
        case otherFlashLife(UInt64)
    }

    struct Drain {
        let id: UInt64
        /// The pendant's kind, which reads its pages and names its slot.
        let kind: DeviceKind
        /// Store index base of the flash life. Every other index here is the Pendant's own.
        var base: UInt64
        var oldest: UInt64
        let newest: UInt64
        var progress: DrainProgress
        var queue: [StorageBuffer] = []
        var isPersisting = false
        var downloadFinished = false
        var finishing = false
        /// End of the unbroken run from `oldest` that this drain itself got back as stored, verified duplicate, or a
        /// gap recorded from the device's own error envelope. Receipts from an earlier flash life can never
        /// authorize more than this, and a conflict or held page ends the run.
        var settledThrough: UInt64?
        /// Settled indices above the run, waiting for the ones below them.
        var settledAhead: Set<UInt64> = []
        var acked: UInt64?
        /// Pages the Pendant pushed on its own after a drain, with the stream left open (`startTail`).
        var pushed = false
        /// The newest sign of the firmware's mode on the pages so far, applied once the drain has seen them all.
        var flashMode: Observed<Bool>?
        var settledSinceAck = 0
        /// Pages below this were durable when the drain began: they come again, but aren't progress.
        var firstUnsaved: UInt64 = 0

        mutating func markSettled(_ index: UInt64) {
            guard index >= oldest else { return }
            settledAhead.insert(index)
            var next = settledThrough.map { $0 + 1 } ?? oldest
            while settledAhead.remove(next) != nil {
                settledThrough = next
                next += 1
            }
        }
    }
}
