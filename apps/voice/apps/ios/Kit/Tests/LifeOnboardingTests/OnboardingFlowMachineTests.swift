import Foundation
import Synchronization
import Testing
@testable import LifeOnboarding
import LifeWire

@MainActor struct OnboardingFlowMachineTests {
    @Test("onboarding-transition-tap-retained") func semanticTapRunsExactlyOnceAfterTheStageSettles() async {
        let beats = Mutex<[Duration]>([])
        let timings = Dictionary(
            uniqueKeysWithValues: OnboardingBeat.allCases.enumerated().map {
                ($0.element, Duration.milliseconds($0.offset))
            })
        let flow = OnboardingFlowMachine(timings: timings, sleep: { beat in beats.withLock { $0.append(beat) } })
        var effects = 0
        flow.transition(to: .access(.location), direction: 1)
        flow.whenSettled { effects += 1 }
        flow.whenSettled { effects += 100 }
        #expect(effects == 0)
        await flow.settled()
        #expect(effects == 1)
        #expect(flow.stage == .access(.location))
        #expect(beats.withLock { $0 } == [.milliseconds(1), .milliseconds(2), .milliseconds(3)])
        #expect(!flow.isTransitioning)
    }

    @Test func backOrCloseInvalidatesPendingTapAndDelayedEffects() async {
        let flow = OnboardingFlowMachine(
            timings: Dictionary(uniqueKeysWithValues: OnboardingBeat.allCases.map { ($0, .zero) }), sleep: { _ in })
        var effects = 0
        flow.transition(to: .allSet, direction: 1)
        flow.whenSettled { effects += 1 }
        flow.reset(to: .pair)
        await flow.settled()
        #expect(effects == 0)
        #expect(flow.stage == .pair)
    }
}
