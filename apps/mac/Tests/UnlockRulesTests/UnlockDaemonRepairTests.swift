import Testing
import UnlockRules

@Suite("UnlockDaemonRepair")
struct UnlockDaemonRepairTests {
    /// What the rule says at each look: seconds from the first one, and whether the daemon is stopped.
    private func answers(_ looks: [(Int, Bool)]) -> [Bool] {
        let start: SuspendingClock.Instant = .now
        var repair = UnlockDaemonRepair()
        return looks.map { repair.isDue(isStopped: $0.1, now: start.advanced(by: .seconds($0.0))) }
    }

    @Test("a daemon stopped for 30 seconds is registered again once")
    func onceAfterGrace() {
        #expect(
            answers([(0, true), (29, true), (60, true), (61, true), (120, true), (3_600, true)])
                == [false, false, true, false, false, false])
    }

    @Test("a running daemon is left alone, and each stop has its own 30 seconds")
    func runningResets() {
        #expect(
            answers([(0, false), (60, true), (70, false), (120, true), (180, true)])
                == [false, false, false, false, true])
    }
}
