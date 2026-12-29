import Foundation
import PendantProtocol
import Synchronization
import Timeline

/// The button's volatile tail. The wake detector keeps its own four seconds.
public final class PressAudio: Sendable {
    /// Proof from a numbered status asked at the press that the pendant is `NOT_RECORDING`
    /// and currently writing `writingPage` (in the same flash-life coordinate space as observed pages).
    public struct SilenceProof: Sendable, Equatable {
        public let writingPage: UInt64
        public init(writingPage: UInt64) { self.writingPage = writingPage }
    }

    private struct State {
        var audio = SpokenAskLiveAudio()
        var quiet: SpokenAskLiveAudio.QuietGuard?
        var generation = 0
        var enabled = false
        var newestPage: (index: UInt64, didStopSession: Bool, hasAudio: Bool)?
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
            $0.newestPage = nil
            $0.generation += 1
        }
    }

    public func observe(
        packets: [Data], deviceTimeMillis: Int64, receivedAt: Date, pageIndex: UInt64?,
        boot: UInt64? = nil, uptimeMillis: Int64? = nil, didStopSession: Bool = false
    ) {
        state.withLock { state in
            guard state.enabled, let quiet = state.quiet else { return }
            if let pageIndex, deviceTimeMillis > ClockModel.earliestPlausibleMillis,
                receivedAt.timeIntervalSince(Date(timeIntervalSince1970: Double(deviceTimeMillis) / 1000.0)) <= 60,
                state.newestPage.map({ pageIndex >= $0.index }) ?? true
            {
                state.newestPage = (index: pageIndex, didStopSession: didStopSession, hasAudio: !packets.isEmpty)
            }
            guard
                case let .packets(timed, stamp, _, fresh, _) = SpokenAskLiveAudio.prepareObserved(
                    packets: packets, deviceTimeMillis: deviceTimeMillis, receivedAt: receivedAt,
                    pageIndex: pageIndex, boot: boot, uptimeMillis: uptimeMillis, guard: quiet)
            else { return }
            state.audio.appendToPreRoll(
                timed, pageStamp: stamp, isFreshForPreRoll: fresh, keeping: 32_000, keepPredecessor: true)
        }
    }

    typealias Packet = SpokenAskLiveAudio.TimedPacket

    /// Take only the uninterrupted run ending at the button, or ending at the last sound when
    /// `silenceProof` proves the pendant stopped storing on the newest received page and is writing the next.
    /// Never stitch across a hole.
    func cut(at: CaptureInstant, previous: CaptureInstant?, silenceProof: SilenceProof? = nil) -> [Packet] {
        state.withLock { state in
            guard state.enabled, let quiet = state.quiet, !quiet.isActiveDictation(.now) else { return [] }
            let floor = max(at.millis - 30_000, previous?.millis ?? .min)
            let packets = state.audio.preRoll
            let step = DeviceKind.packetMillis
            guard var start = packets.lastIndex(where: { $0.endMs <= at.millis }),
                packets[start].startMs >= floor
            else { return [] }
            if at.millis - packets[start].endMs >= step {
                guard let proof = silenceProof, let newest = state.newestPage, newest.didStopSession,
                    proof.writingPage == newest.index &+ 1
                else { return [] }
                let packetPage = packets[start].pageStamp?.pageIndex
                let matchesNewest =
                    newest.hasAudio
                    ? packetPage == newest.index
                    : (packetPage == newest.index || (newest.index > 0 && packetPage == newest.index - 1))
                guard matchesNewest else { return [] }
            }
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
        silenceProof: (@Sendable () async -> SilenceProof?)? = nil,
        held: @Sendable (Range<CaptureInstant>) async throws -> Bool
    ) async -> Clip? {
        let generation = state.withLock { $0.generation }
        let deadline = ContinuousClock.now + .seconds(2)
        let proofState = Mutex<SilenceProof?>(nil)
        var proofTask: Task<Void, Never>?
        defer { proofTask?.cancel() }
        if state.withLock({ ($0.audio.preRoll.last?.endMs ?? .min) < at.millis }), let silenceProof {
            proofTask = Task {
                let proof = await silenceProof()
                proofState.withLock { $0 = proof }
            }
        }
        while state.withLock({ ($0.audio.preRoll.last?.endMs ?? .min) < at.millis }) {
            if let proof = proofState.withLock({ $0 }), !cut(at: at, previous: previous, silenceProof: proof).isEmpty {
                break
            }
            guard state.withLock({ $0.enabled && $0.generation == generation }),
                ContinuousClock.now < deadline, !Task.isCancelled
            else { break }
            do { try await Task.sleep(until: min(deadline, .now + .milliseconds(20)), clock: .continuous) } catch {
                return nil
            }
        }
        guard state.withLock({ $0.enabled && $0.generation == generation }), !Task.isCancelled else { return nil }
        let direct = cut(at: at, previous: previous)
        let usedProof: SilenceProof?
        let packets: [Packet]
        if !direct.isEmpty {
            (packets, usedProof) = (direct, nil)
        } else if let proof = proofState.withLock({ $0 }) {
            let proven = cut(at: at, previous: previous, silenceProof: proof)
            (packets, usedProof) = (proven, proof)
        } else {
            return nil
        }
        guard let bounds = SpokenAskLiveAudio.bounds(of: packets), bounds.to.timeIntervalSince(bounds.from) <= 32
        else { return nil }
        let span = CaptureInstant(bounds.from)..<CaptureInstant(bounds.to)
        do {
            guard try await !held(span), let ogg = SpokenAskLiveAudio.oggOf(packets.map(\.data)),
                try await !held(span), !Task.isCancelled,
                state.withLock({ $0.generation == generation }),
                cut(at: at, previous: previous, silenceProof: usedProof).map(\.startMs) == packets.map(\.startMs)
            else { return nil }
            return Clip(ogg: ogg, from: bounds.from, to: bounds.to, generation: generation)
        } catch { return nil }
    }
}
