import LifeWire
import Foundation
import Observation

/// Where a draft-ready tap lands (spec §9.1): neither kind keeps its chat on disk, so one read resolves it before the
/// page draws. It always ends: the read's answer lands (nil: the draft is gone); Life out of reach (the reach seam says
/// so, or the read's own error does) shows the notice and reads again once when reach returns, or 15 s on when the seam
/// never said so; a read that fails in reach, or 15 s with no answer in reach, ends with the reason.
@MainActor @Observable
public final class DraftLanding<Landing: Sendable> {
    public enum State {
        case resolving
        case landed(Landing)
        /// Answered, withdrawn or replaced: `DraftReadyNotification.handled`.
        case gone
        /// Why Life can't be reached (the reach seam's words): reach's return reads again, once.
        case outOfReach(why: String)
        /// "Couldn't open that draft: <reason>".
        case ended(String)
    }

    public private(set) var state = State.resolving

    @ObservationIgnored private let read: @MainActor () async throws -> Landing?
    @ObservationIgnored private let whyOutOfReach: @MainActor () -> String?
    @ObservationIgnored private let sleep: @Sendable (Duration) async throws -> Void
    @ObservationIgnored private var attempt = 0
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var timer: Task<Void, Never>?

    /// How long one read may take before the landing gives up.
    nonisolated static var timeout: Duration { .seconds(15) }

    /// `whyOutOfReach`: the reach seam (`LifeStore.whyOutOfReach`), nil when Life can be reached.
    public init(
        read: @escaping @MainActor () async throws -> Landing?, whyOutOfReach: @escaping @MainActor () -> String?,
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        (self.read, self.whyOutOfReach, self.sleep) = (read, whyOutOfReach, sleep)
        start()
    }

    /// Reach changed: out of reach and reachable now, it reads again, once.
    public func noteReach() {
        guard case .outOfReach = state, whyOutOfReach() == nil, attempt == 1 else { return }
        state = .resolving
        start()
    }

    private func start() {
        timer?.cancel()
        attempt += 1
        if let why = whyOutOfReach() { state = outOfReach(why); return }
        let mine = attempt
        reading = Task { [read] in
            do { settle(mine, try await read().map(State.landed) ?? .gone) } catch {
                let error = MCPError.of(error)
                let isOutOfReach = ReadOutcome.of(error) == .unreachable
                settle(
                    mine,
                    whyOutOfReach().map(outOfReach)
                        ?? (isOutOfReach ? outOfReach(error.reason) : Self.ended(error.reason)))
            }
        }
        timer = Task { [sleep] in
            guard (try? await sleep(Self.timeout)) != nil else { return }
            // Out of reach by the read's own error alone: no change of the seam will come, so its timer reads again.
            if case .outOfReach = state, mine == attempt { return noteReach() }
            settle(mine, whyOutOfReach().map(outOfReach) ?? Self.ended("Life did not answer in time."))
        }
    }

    private func settle(_ attempt: Int, _ next: State) {
        guard attempt == self.attempt, case .resolving = state else { return }
        reading?.cancel()
        if case .outOfReach = next {} else { timer?.cancel() }
        state = next
    }

    /// Out of reach on the read again ends it: it reads again once only.
    private func outOfReach(_ why: String) -> State { attempt == 1 ? .outOfReach(why: why) : Self.ended(why) }

    private static func ended(_ reason: String) -> State { .ended("Couldn’t open that draft: \(reason)") }
}
