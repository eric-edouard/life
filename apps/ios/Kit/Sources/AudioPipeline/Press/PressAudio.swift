import Foundation
import PendantProtocol
import Synchronization
import Timeline

/// The button's volatile tail. The wake detector keeps its own four seconds.
public final class PressAudio: Sendable {
    private struct State {
        var audio = SpokenAskLiveAudio()
        var quiet: SpokenAskLiveAudio.QuietGuard?
        var generation = 0
        var enabled = false
    }

    private let state = Mutex(State())

    public init() {}

    public func setQuietGuard(_ quiet: SpokenAskLiveAudio.QuietGuard) {
        state.withLock { $0.quiet = quiet }
    }

    public func setEnabled(_ enabled: Bool) {
        state.withLock {
            guard $0.enabled != enabled else { return }
            $0.enabled = enabled
            $0.audio.clearPreRoll()
            $0.generation += 1
        }
    }

    public func observe(
        packets: [Data], deviceTimeMillis: Int64, receivedAt: Date, pageIndex: UInt64?,
        boot: UInt64? = nil, uptimeMillis: Int64? = nil
    ) {
        state.withLock { state in
            guard state.enabled, let quiet = state.quiet,
                case let .packets(timed, stamp, _, fresh, _) = SpokenAskLiveAudio.prepareObserved(
                    packets: packets, deviceTimeMillis: deviceTimeMillis, receivedAt: receivedAt,
                    pageIndex: pageIndex, boot: boot, uptimeMillis: uptimeMillis, guard: quiet)
            else { return }
            state.audio.appendToPreRoll(
                timed, pageStamp: stamp, isFreshForPreRoll: fresh, keeping: 32_000, keepPredecessor: true)
        }
    }

    typealias Packet = SpokenAskLiveAudio.TimedPacket

    /// Take only the uninterrupted run ending at the button. Never stitch across a hole.
    func cut(at: CaptureInstant, previous: CaptureInstant?) -> [Packet] {
        state.withLock { state in
            guard state.enabled, let quiet = state.quiet, !quiet.isActiveDictation(.now) else { return [] }
            let floor = max(at.millis - 30_000, previous?.millis ?? .min)
            let packets = state.audio.preRoll
            let step = DeviceKind.packetMillis
            guard var start = packets.lastIndex(where: { $0.endMs <= at.millis }),
                at.millis - packets[start].endMs < step, packets[start].startMs >= floor
            else { return [] }
            let end = start
            let ranges = quiet.quietRanges(CaptureInstant(millis: floor - step)..<at)
            func isQuiet(_ from: Int64, _ to: Int64) -> Bool {
                ranges.contains { $0.lowerBound.millis < to && $0.upperBound.millis > from }
            }
            if isQuiet(packets[end].startMs, packets[end].endMs) { return [] }
            while packets[start].startMs - floor >= step {
                let right = packets[start]
                // Quiet audio may already have been removed at observation.
                if isQuiet(right.startMs - step, right.startMs) { break }
                guard start > 0 else { return [] }
                let left = packets[start - 1]
                guard let lost = SpokenAskLiveAudio.lostMillis(between: left, and: right) else { return [] }
                let before = left.pageStamp?.pageIndex
                let after = right.pageStamp?.pageIndex
                let consecutive = before.map { $0 &+ 1 } == after && before != nil
                if before != nil, after != nil, before != after, !consecutive { return [] }
                if lost >= step || right.startMs - left.endMs >= step {
                    // Consecutive pages on one boot prove silence rather than a missing page.
                    guard consecutive, left.boot != nil, left.boot == right.boot else { return [] }
                    break
                }
                if left.startMs < floor || isQuiet(left.startMs, left.endMs) { break }
                start -= 1
            }
            return Array(packets[start...end])
        }
    }

    public struct Clip: Sendable {
        public let ogg: Data
        public let from: Date
        public let to: Date
        fileprivate let generation: Int
    }

    public func isCurrent(_ clip: Clip) -> Bool {
        state.withLock { $0.enabled && $0.generation == clip.generation }
    }

    @preconcurrency
    public func clip(
        at: CaptureInstant, previous: CaptureInstant?,
        held: @Sendable (Range<CaptureInstant>) async throws -> Bool
    ) async -> Clip? {
        let generation = state.withLock { $0.generation }
        let deadline = ContinuousClock.now + .seconds(2)
        while state.withLock({ ($0.audio.preRoll.last?.endMs ?? .min) < at.millis }) {
            guard state.withLock({ $0.enabled && $0.generation == generation }),
                ContinuousClock.now < deadline, !Task.isCancelled
            else { return nil }
            do { try await Task.sleep(until: min(deadline, .now + .milliseconds(20)), clock: .continuous) } catch {
                return nil
            }
        }
        let packets = cut(at: at, previous: previous)
        guard let bounds = SpokenAskLiveAudio.bounds(of: packets), bounds.to.timeIntervalSince(bounds.from) <= 32
        else { return nil }
        let span = CaptureInstant(bounds.from)..<CaptureInstant(bounds.to)
        do {
            guard try await !held(span), let ogg = SpokenAskLiveAudio.oggOf(packets.map(\.data)),
                try await !held(span), !Task.isCancelled,
                state.withLock({ $0.generation == generation }),
                cut(at: at, previous: previous).map(\.startMs) == packets.map(\.startMs)
            else { return nil }
            return Clip(ogg: ogg, from: bounds.from, to: bounds.to, generation: generation)
        } catch { return nil }
    }
}
