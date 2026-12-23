import Foundation
import LifeWire
import Observation

/// Replayable transition ownership. The single task and its generation fence every delayed stage effect.
@MainActor @Observable
public final class OnboardingFlowMachine {
    public private(set) var stage = OnboardingStage.pair
    public var isVisible = false
    public private(set) var direction = 1
    public private(set) var isTransitioning = false
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var pendingTap: (@MainActor () -> Void)?
    private var generation: UInt64 = 0
    private let timings: [OnboardingBeat: Duration]
    private let sleep: @Sendable (Duration) async throws -> Void

    public init(
        timings: [OnboardingBeat: Duration],
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) {
        precondition(OnboardingBeat.allCases.allSatisfy { timings[$0] != nil })
        self.timings = timings
        self.sleep = sleep
    }

    private func wait(_ beat: OnboardingBeat) async throws {
        guard let duration = timings[beat] else { preconditionFailure("Missing onboarding timing") }
        try await sleep(duration)
    }

    public func pause(_ beat: OnboardingBeat) async -> Bool {
        let began = generation
        do { try await wait(beat) } catch { return false }
        return began == generation && !Task.isCancelled
    }

    public func reset(to stage: OnboardingStage) {
        cancel()
        self.stage = stage
    }

    public func cancel() {
        generation &+= 1
        task?.cancel()
        task = nil
        pendingTap = nil
        isTransitioning = false
    }

    /// The first semantic tap wins; repeated taps coalesce until this stage can act on it once.
    public func whenSettled(_ action: @escaping @MainActor () -> Void) {
        if isTransitioning {
            if pendingTap == nil { pendingTap = action }
        } else {
            action()
        }
    }

    public func transition(to next: OnboardingStage, direction: Int, beforeEnter: (@MainActor () -> Void)? = nil) {
        cancel()
        let began = generation
        self.direction = direction
        isTransitioning = true
        isVisible = false
        task = Task {
            do {
                try await wait(.stageExit)
                guard began == generation, !Task.isCancelled else { return }
                beforeEnter?()
                stage = next
                try await wait(.stageHidden)
                guard began == generation, !Task.isCancelled else { return }
                isVisible = true
                try await wait(.stageSettle)
                guard began == generation, !Task.isCancelled else { return }
                isTransitioning = false
                let tap = pendingTap
                pendingTap = nil
                tap?()
            } catch {}
        }
    }

    func settled() async { await task?.value }
}
